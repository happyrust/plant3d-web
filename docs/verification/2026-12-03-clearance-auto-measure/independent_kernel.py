#!/usr/bin/env python3
"""
Independent non-parry3d triangle-mesh minimum surface distance kernel (NumPy/SciPy).

Computes exact minimum Euclidean distance between two sets of 3D triangle meshes:
- Leaf-pair AABB pruning (lower bound >= current best -> skip)
- Per-leaf triangle-pair AABB pruning using vectorized NumPy bounding boxes
- Exact triangle-triangle distance:
  1. 6 segment-vs-triangle intersection checks -> distance 0.0 if intersecting
  2. 6 point-vs-triangle closest distance checks
  3. 9 segment-vs-segment closest distance checks

Also parses rkyv `.mesh` files (`ArchivedPlantMesh`) and compares live `/api/v1/meshes/{hash}.mesh`
meshes (transformed by `model/records`) against `GET /api/v1/spatial/surface-clearance`.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np


@dataclass
class LeafMesh:
    refno: str
    key: str
    noun: str
    vertices: np.ndarray  # (V, 3) float64
    indices: np.ndarray   # (T, 3) int32
    tri_mins: np.ndarray  # (T, 3) float64
    tri_maxs: np.ndarray  # (T, 3) float64
    aabb_min: np.ndarray  # (3,) float64
    aabb_max: np.ndarray  # (3,) float64


def make_leaf_mesh(refno: str, key: str, noun: str, vertices: np.ndarray, indices: np.ndarray) -> LeafMesh:
    v = np.asarray(vertices, dtype=np.float64)
    idx = np.asarray(indices, dtype=np.int32).reshape(-1, 3)
    tris = v[idx]  # (T, 3, 3)
    tri_mins = tris.min(axis=1)
    tri_maxs = tris.max(axis=1)
    return LeafMesh(
        refno=refno,
        key=key,
        noun=noun,
        vertices=v,
        indices=idx,
        tri_mins=tri_mins,
        tri_maxs=tri_maxs,
        aabb_min=tri_mins.min(axis=0),
        aabb_max=tri_maxs.max(axis=0),
    )


def aabb_min_distance(amin: np.ndarray, amax: np.ndarray, bmin: np.ndarray, bmax: np.ndarray) -> float:
    d = np.maximum(0.0, np.maximum(amin - bmax, bmin - amax))
    return float(np.linalg.norm(d))


def batch_aabb_dist_sq(amin: np.ndarray, amax: np.ndarray, bmin: np.ndarray, bmax: np.ndarray) -> np.ndarray:
    d = np.maximum(0.0, np.maximum(amin - bmax, bmin - amax))
    return np.sum(d * d, axis=-1)


def batch_point_triangle_dist_sq(p: np.ndarray, a: np.ndarray, b: np.ndarray, c: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized Ericson ClosestPtPointTriangle. Returns (dist_sq, closest_pts) for N pairs."""
    ab = b - a
    ac = c - a
    ap = p - a

    d1 = np.sum(ab * ap, axis=-1)
    d2 = np.sum(ac * ap, axis=-1)
    bp = p - b
    d3 = np.sum(ab * bp, axis=-1)
    d4 = np.sum(ac * bp, axis=-1)
    cp = p - c
    d5 = np.sum(ab * cp, axis=-1)
    d6 = np.sum(ac * cp, axis=-1)

    closest = np.empty_like(p)
    assigned = np.zeros(p.shape[0], dtype=bool)

    # Region A
    m = (d1 <= 0.0) & (d2 <= 0.0)
    closest[m] = a[m]
    assigned |= m

    # Region B
    m = (~assigned) & (d3 >= 0.0) & (d4 <= d3)
    closest[m] = b[m]
    assigned |= m

    # Region AB
    vc = d1 * d4 - d3 * d2
    m = (~assigned) & (vc <= 0.0) & (d1 >= 0.0) & (d3 <= 0.0)
    denom_ab = d1[m] - d3[m]
    v_ab = np.where(np.abs(denom_ab) > 1e-18, d1[m] / np.where(np.abs(denom_ab) > 1e-18, denom_ab, 1.0), 0.0)
    closest[m] = a[m] + v_ab[:, None] * ab[m]
    assigned |= m

    # Region C
    m = (~assigned) & (d6 >= 0.0) & (d5 <= d6)
    closest[m] = c[m]
    assigned |= m

    # Region AC
    vb = d5 * d2 - d1 * d6
    m = (~assigned) & (vb <= 0.0) & (d2 >= 0.0) & (d6 <= 0.0)
    denom_ac = d2[m] - d6[m]
    w_ac = np.where(np.abs(denom_ac) > 1e-18, d2[m] / np.where(np.abs(denom_ac) > 1e-18, denom_ac, 1.0), 0.0)
    closest[m] = a[m] + w_ac[:, None] * ac[m]
    assigned |= m

    # Region BC
    va = d3 * d6 - d5 * d4
    m = (~assigned) & (va <= 0.0) & ((d4 - d3) >= 0.0) & ((d5 - d6) >= 0.0)
    d43 = d4[m] - d3[m]
    d56 = d5[m] - d6[m]
    denom_bc = d43 + d56
    w_bc = np.where(np.abs(denom_bc) > 1e-18, d43 / np.where(np.abs(denom_bc) > 1e-18, denom_bc, 1.0), 0.0)
    closest[m] = b[m] + w_bc[:, None] * (c[m] - b[m])
    assigned |= m

    # Face interior
    m = ~assigned
    denom = va[m] + vb[m] + vc[m]
    safe_denom = np.where(np.abs(denom) > 1e-18, denom, 1.0)
    v_f = vb[m] / safe_denom
    w_f = vc[m] / safe_denom
    closest[m] = a[m] + v_f[:, None] * ab[m] + w_f[:, None] * ac[m]

    diff = p - closest
    return np.sum(diff * diff, axis=-1), closest


def batch_segment_segment_dist_sq(
    p1: np.ndarray, q1: np.ndarray, p2: np.ndarray, q2: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized Ericson ClosestPtSegmentSegment for N segment pairs."""
    d1 = q1 - p1
    d2 = q2 - p2
    r = p1 - p2
    a = np.sum(d1 * d1, axis=-1)
    e = np.sum(d2 * d2, axis=-1)
    f = np.sum(d2 * r, axis=-1)

    eps = 1e-15
    s = np.zeros(p1.shape[0], dtype=np.float64)
    t = np.zeros(p1.shape[0], dtype=np.float64)

    both_deg = (a <= eps) & (e <= eps)
    a_deg = (~both_deg) & (a <= eps)
    e_deg = (~both_deg) & (~a_deg) & (e <= eps)
    general = (~both_deg) & (~a_deg) & (~e_deg)

    t[a_deg] = np.clip(f[a_deg] / e[a_deg], 0.0, 1.0)

    c_ed = np.sum(d1[e_deg] * r[e_deg], axis=-1)
    s[e_deg] = np.clip(-c_ed / a[e_deg], 0.0, 1.0)

    if np.any(general):
        c_g = np.sum(d1[general] * r[general], axis=-1)
        b_g = np.sum(d1[general] * d2[general], axis=-1)
        denom = a[general] * e[general] - b_g * b_g
        sg = np.where(np.abs(denom) > 1e-15, np.clip((b_g * f[general] - c_g * e[general]) / np.where(np.abs(denom) > 1e-15, denom, 1.0), 0.0, 1.0), 0.0)
        tg = (b_g * sg + f[general]) / e[general]

        t_lt0 = tg < 0.0
        t_gt1 = tg > 1.0
        tg = np.clip(tg, 0.0, 1.0)
        sg = np.where(t_lt0, np.clip(-c_g / a[general], 0.0, 1.0), np.where(t_gt1, np.clip((b_g - c_g) / a[general], 0.0, 1.0), sg))
        s[general] = sg
        t[general] = tg

    c1 = p1 + s[:, None] * d1
    c2 = p2 + t[:, None] * d2
    diff = c1 - c2
    return np.sum(diff * diff, axis=-1), c1, c2


def batch_segment_triangle_intersect(
    p: np.ndarray, q: np.ndarray, a: np.ndarray, b: np.ndarray, c: np.ndarray
) -> np.ndarray:
    """Moller-Trumbore segment-triangle intersection for N pairs."""
    dir_v = q - p
    e1 = b - a
    e2 = c - a
    h = np.cross(dir_v, e2)
    det = np.sum(e1 * h, axis=-1)
    valid = np.abs(det) > 1e-12
    inv_det = np.where(valid, 1.0 / np.where(valid, det, 1.0), 0.0)
    s = p - a
    u = inv_det * np.sum(s * h, axis=-1)
    valid &= (u >= -1e-7) & (u <= 1.0 + 1e-7)
    q_v = np.cross(s, e1)
    v = inv_det * np.sum(dir_v * q_v, axis=-1)
    valid &= (v >= -1e-7) & (u + v <= 1.0 + 1e-7)
    t = inv_det * np.sum(e2 * q_v, axis=-1)
    valid &= (t >= -1e-7) & (t <= 1.0 + 1e-7)
    return valid


def exact_tri_pair_min_dist(t1: np.ndarray, t2: np.ndarray) -> tuple[float, np.ndarray, np.ndarray]:
    """
    t1, t2: (K, 3, 3) arrays of K triangle pairs.
    Returns (min_distance, best_p1, best_p2) across all K pairs.
    """
    a0, a1, a2 = t1[:, 0], t1[:, 1], t1[:, 2]
    b0, b1, b2 = t2[:, 0], t2[:, 1], t2[:, 2]

    # 1. Intersection checks (6 edges vs opposite triangle)
    edges_1 = [(a0, a1), (a1, a2), (a2, a0)]
    edges_2 = [(b0, b1), (b1, b2), (b2, b0)]
    for p, q in edges_1:
        hit = batch_segment_triangle_intersect(p, q, b0, b1, b2)
        if np.any(hit):
            idx = int(np.argmax(hit))
            pt = p[idx]
            return 0.0, pt, pt
    for p, q in edges_2:
        hit = batch_segment_triangle_intersect(p, q, a0, a1, a2)
        if np.any(hit):
            idx = int(np.argmax(hit))
            pt = p[idx]
            return 0.0, pt, pt

    best_sq = np.inf
    best_p1 = np.zeros(3)
    best_p2 = np.zeros(3)

    # 2. 6 vertex-triangle checks
    for vx in (a0, a1, a2):
        dsq, cpt = batch_point_triangle_dist_sq(vx, b0, b1, b2)
        i = int(np.argmin(dsq))
        if dsq[i] < best_sq:
            best_sq = float(dsq[i])
            best_p1 = vx[i]
            best_p2 = cpt[i]
    for vx in (b0, b1, b2):
        dsq, cpt = batch_point_triangle_dist_sq(vx, a0, a1, a2)
        i = int(np.argmin(dsq))
        if dsq[i] < best_sq:
            best_sq = float(dsq[i])
            best_p1 = cpt[i]
            best_p2 = vx[i]

    # 3. 9 edge-edge checks
    for p1, q1 in edges_1:
        for p2, q2 in edges_2:
            dsq, c1, c2 = batch_segment_segment_dist_sq(p1, q1, p2, q2)
            i = int(np.argmin(dsq))
            if dsq[i] < best_sq:
                best_sq = float(dsq[i])
                best_p1 = c1[i]
                best_p2 = c2[i]

    return math.sqrt(max(0.0, best_sq)), best_p1, best_p2


def leaf_pair_distance(leaf_a: LeafMesh, leaf_b: LeafMesh, cutoff: float) -> tuple[float, np.ndarray, np.ndarray] | None:
    """Exact distance between two LeafMeshes with hierarchical grid/AABB pruning."""
    lb = aabb_min_distance(leaf_a.aabb_min, leaf_a.aabb_max, leaf_b.aabb_min, leaf_b.aabb_max)
    if lb > cutoff:
        return None

    ta = leaf_a.vertices[leaf_a.indices]  # (Na, 3, 3)
    tb = leaf_b.vertices[leaf_b.indices]  # (Nb, 3, 3)
    na, nb = ta.shape[0], tb.shape[0]
    if na == 0 or nb == 0:
        return None

    # Compute candidate triangle pairs sorted by AABB distance
    # Block over A to stay memory bounded on large meshes
    block_a = max(1, min(na, 256))
    pairs_list = []
    cutoff_sq = cutoff * cutoff + 1e-9
    for start_a in range(0, na, block_a):
        end_a = min(na, start_a + block_a)
        amin = leaf_a.tri_mins[start_a:end_a, None, :]
        amax = leaf_a.tri_maxs[start_a:end_a, None, :]
        bmin = leaf_b.tri_mins[None, :, :]
        bmax = leaf_b.tri_maxs[None, :, :]
        dsq = batch_aabb_dist_sq(amin, amax, bmin, bmax)
        ia, ib = np.where(dsq <= cutoff_sq)
        if len(ia) > 0:
            pairs_list.append((ia + start_a, ib, dsq[ia, ib]))

    if not pairs_list:
        return None

    all_ia = np.concatenate([x[0] for x in pairs_list])
    all_ib = np.concatenate([x[1] for x in pairs_list])
    all_dsq = np.concatenate([x[2] for x in pairs_list])
    order = np.argsort(all_dsq)
    all_ia = all_ia[order]
    all_ib = all_ib[order]
    all_dsq = all_dsq[order]

    best_d = cutoff
    best_p1 = np.zeros(3)
    best_p2 = np.zeros(3)
    found = False

    batch_size = 4096
    for pos in range(0, len(all_ia), batch_size):
        if found and math.sqrt(float(all_dsq[pos])) >= best_d:
            break
        sl_end = min(len(all_ia), pos + batch_size)
        # Filter remaining in slice below current best_d^2
        if found:
            keep = all_dsq[pos:sl_end] < (best_d * best_d + 1e-12)
            if not np.any(keep):
                break
            ia_s = all_ia[pos:sl_end][keep]
            ib_s = all_ib[pos:sl_end][keep]
        else:
            ia_s = all_ia[pos:sl_end]
            ib_s = all_ib[pos:sl_end]
        d, p1, p2 = exact_tri_pair_min_dist(ta[ia_s], tb[ib_s])
        if not found or d < best_d:
            best_d = d
            best_p1 = p1
            best_p2 = p2
            found = True
        if best_d == 0.0:
            break

    return (best_d, best_p1, best_p2) if found else None


def surface_clearance_independent(
    source_leaves: list[LeafMesh],
    target_leaves: list[LeafMesh],
    max_distance: float = 50000.0,
) -> dict[str, Any] | None:
    pairs = []
    for si, sa in enumerate(source_leaves):
        for ti, tb in enumerate(target_leaves):
            lb = aabb_min_distance(sa.aabb_min, sa.aabb_max, tb.aabb_min, tb.aabb_max)
            if lb <= max_distance:
                pairs.append((lb, si, ti))
    pairs.sort(key=lambda x: (x[0], x[1], x[2]))

    best: dict[str, Any] | None = None
    for lb, si, ti in pairs:
        if best is not None and lb >= best["distance_mm"]:
            break
        cutoff = best["distance_mm"] if best is not None else max_distance
        res = leaf_pair_distance(source_leaves[si], target_leaves[ti], cutoff)
        if res is None:
            continue
        dist, p1, p2 = res
        if dist <= max_distance and (best is None or dist < best["distance_mm"]):
            best = {
                "distance_mm": dist,
                "source_point": p1.tolist(),
                "target_point": p2.tolist(),
                "source_leaf_refno": source_leaves[si].refno,
                "target_leaf_refno": target_leaves[ti].refno,
            }
        if best is not None and best["distance_mm"] == 0.0:
            break
    return best


# ---------------- Analytical suite (pipe_clearance_probe.rs + extensions) ----------------

def make_cylinder(id_str: str, center: list[float], direction: list[float], length: float, radius: float, sides: int = 128) -> LeafMesh:
    c = np.array(center, dtype=np.float64)
    axis = np.array(direction, dtype=np.float64)
    axis /= np.linalg.norm(axis)
    ref = np.array([0.0, 0.0, 1.0]) if abs(axis[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    u = np.cross(axis, ref)
    u /= np.linalg.norm(u)
    v = np.cross(axis, u)
    pts = [c - axis * (length / 2.0), c + axis * (length / 2.0)]
    for end in (-1.0, 1.0):
        for i in range(sides):
            theta = 2.0 * math.pi * i / sides
            pts.append(c + axis * (end * length / 2.0) + (u * math.cos(theta) + v * math.sin(theta)) * radius)
    tris = []
    for i in range(sides):
        a = 2 + i
        b = 2 + (i + 1) % sides
        cc = a + sides
        dd = b + sides
        tris.extend([[0, b, a], [1, cc, dd], [a, b, dd], [a, dd, cc]])
    return make_leaf_mesh(id_str, id_str, "TUBI", np.array(pts), np.array(tris))


def make_box(id_str: str, mins: list[float], maxs: list[float], noun: str = "BOX") -> LeafMesh:
    x0, y0, z0 = mins
    x1, y1, z1 = maxs
    pts = np.array([
        [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ], dtype=np.float64)
    tris = np.array([
        [0, 2, 1], [0, 3, 2],
        [4, 5, 6], [4, 6, 7],
        [0, 1, 5], [0, 5, 4],
        [1, 2, 6], [1, 6, 5],
        [2, 3, 7], [2, 7, 6],
        [3, 0, 4], [3, 4, 7],
    ], dtype=np.int32)
    return make_leaf_mesh(id_str, id_str, noun, pts, tris)


def make_plane_quad(id_str: str, center: list[float], normal: list[float], half_u: float, half_v: float) -> LeafMesh:
    c = np.array(center, dtype=np.float64)
    n = np.array(normal, dtype=np.float64)
    n /= np.linalg.norm(n)
    ref = np.array([0.0, 0.0, 1.0]) if abs(n[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    u = np.cross(n, ref)
    u /= np.linalg.norm(u)
    v = np.cross(n, u)
    pts = np.array([
        c - u * half_u - v * half_v,
        c + u * half_u - v * half_v,
        c + u * half_u + v * half_v,
        c - u * half_u + v * half_v,
    ], dtype=np.float64)
    tris = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int32)
    return make_leaf_mesh(id_str, id_str, "PANE", pts, tris)


def transform_leaf(leaf: LeafMesh, rot_mat: np.ndarray, trans: np.ndarray) -> LeafMesh:
    v = (leaf.vertices @ rot_mat.T) + trans[None, :]
    return make_leaf_mesh(leaf.refno, leaf.key, leaf.noun, v, leaf.indices)


def run_analytical_suite() -> dict[str, Any]:
    x = [1.0, 0.0, 0.0]
    y = [0.0, 1.0, 0.0]
    cases = [
        ("parallel", make_cylinder("a", [0, 0, 0], x, 1000, 25), make_cylinder("b", [0, 100, 0], x, 1000, 25), 50.0),
        ("crossing", make_cylinder("a", [0, 0, 0], x, 1000, 25), make_cylinder("b", [0, 0, 100], y, 1000, 25), 50.0),
        ("skew", make_cylinder("a", [0, 0, 0], x, 1000, 25), make_cylinder("b", [0, 0, 100], [1, 1, 0], 1000, 25), 50.0),
        ("flat_end_gap", make_cylinder("a", [0, 0, 0], x, 100, 25), make_cylinder("b", [130, 0, 0], x, 100, 25), 30.0),
        ("touching", make_cylinder("a", [0, 0, 0], x, 1000, 25), make_cylinder("b", [0, 50, 0], x, 1000, 25), 0.0),
        ("crossing_intersection", make_cylinder("a", [0, 0, 0], x, 1000, 25), make_cylinder("b", [0, 0, 10], y, 1000, 25), 0.0),
        ("world_scale_skew", make_cylinder("a", [100000, 200000, 300000], x, 1000, 25), make_cylinder("b", [100000, 200000, 300100], [1, 1, 0], 1000, 25), 50.0),
        # New analytical cases: tilted pipe vs plane, pipe vs box, pipe vs genuinely skew column
        ("pipe_vs_plane_parallel", make_cylinder("a", [0, 0, 100], x, 1000, 25), make_plane_quad("p", [0, 0, 0], [0, 0, 1], 2000, 2000), 75.0),
        (
            "pipe_vs_plane_tilted_30deg",
            make_cylinder("a", [0, 0, 300], [math.cos(math.radians(30)), 0, math.sin(math.radians(30))], 400, 20),
            make_plane_quad("p", [0, 0, 0], [0, 0, 1], 2000, 2000),
            300.0 - 200.0 * math.sin(math.radians(30)) - 20.0 * math.cos(math.radians(30)),
        ),
        ("pipe_vs_box", make_cylinder("a", [0, 0, 0], x, 1000, 25), make_box("bx", [-200, 80, -100], [200, 300, 100]), 55.0),
        # Skew column: axis in YZ plane tilted 45 deg from Z; pipe along X at z=0, y=0;
        # closest point between X-axis (y=0,z=0) and line through (0, 200, 0) dir (0, 1/sqrt2, 1/sqrt2)
        # has distance 200 * sin(45) = 100*sqrt2; minus radii (25 + 30)
        (
            "pipe_vs_skew_column_45deg",
            make_cylinder("a", [0, 0, 0], x, 1000, 25),
            make_cylinder("col", [0, 200, 0], [0, 1, 1], 2000, 30),
            200.0 / math.sqrt(2.0) - 25.0 - 30.0,
        ),
    ]

    # Rigid SE(3) rotation + translation
    ang1, ang2 = 0.73, -0.41
    rz = np.array([[math.cos(ang1), -math.sin(ang1), 0], [math.sin(ang1), math.cos(ang1), 0], [0, 0, 1]])
    rx = np.array([[1, 0, 0], [0, math.cos(ang2), -math.sin(ang2)], [0, math.sin(ang2), math.cos(ang2)]])
    rot = rz @ rx
    shift = np.array([12345.6, -45678.9, 9876.5])

    results = []
    all_ok = True
    for name, a, b, expected in cases:
        fwd = surface_clearance_independent([a], [b], 50000.0)
        rev = surface_clearance_independent([b], [a], 50000.0)
        ta = transform_leaf(a, rot, shift)
        tb = transform_leaf(b, rot, shift)
        se3 = surface_clearance_independent([ta], [tb], 50000.0)
        assert fwd is not None and rev is not None and se3 is not None
        err = abs(fwd["distance_mm"] - expected)
        swap_diff = abs(fwd["distance_mm"] - rev["distance_mm"])
        se3_diff = abs(fwd["distance_mm"] - se3["distance_mm"])
        ok = (err <= 0.1) and (swap_diff <= 0.05) and (se3_diff <= 0.05)
        if not ok:
            all_ok = False
        results.append({
            "case": name,
            "expected_mm": expected,
            "actual_mm": round(fwd["distance_mm"], 4),
            "error_mm": round(err, 4),
            "swap_diff_mm": round(swap_diff, 4),
            "se3_diff_mm": round(se3_diff, 4),
            "passed": ok,
        })
    return {"all_passed": all_ok, "cases": results}


# ---------------- rkyv .mesh parser & matrix transform ----------------

def parse_rkyv_mesh(data: bytes) -> tuple[np.ndarray, np.ndarray]:
    total = len(data)
    root = total - 60
    if root < 0 or root % 4 != 0:
        raise ValueError(f"Invalid .mesh size: {total}")

    def read_vec(offset: int) -> tuple[int, int]:
        pos = root + offset
        rel = struct.unpack_from("<i", data, pos)[0]
        length = struct.unpack_from("<I", data, pos + 4)[0]
        return pos + rel, length

    idx_at, idx_len = read_vec(28)
    vtx_at, vtx_len = read_vec(36)
    indices = np.frombuffer(data, dtype="<u4", count=idx_len, offset=idx_at).astype(np.int32).reshape(-1, 3)
    vertices = np.frombuffer(data, dtype="<f4", count=vtx_len * 3, offset=vtx_at).astype(np.float64).reshape(-1, 3)
    return vertices, indices


def quat_to_mat3(q_xyzw: list[float]) -> np.ndarray:
    x, y, z, w = q_xyzw
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if n < 1e-12:
        return np.eye(3)
    x, y, z, w = x / n, y / n, z / n, w / n
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def mat4_from_trans(t: dict[str, Any] | None) -> np.ndarray:
    if not t:
        return np.eye(4, dtype=np.float64)
    tr = t.get("translation") or [0.0, 0.0, 0.0]
    ro = t.get("rotation") or [0.0, 0.0, 0.0, 1.0]
    sc = t.get("scale") or [1.0, 1.0, 1.0]
    r3 = quat_to_mat3(ro)
    m = np.eye(4, dtype=np.float64)
    m[:3, :3] = r3 * np.array(sc, dtype=np.float64)[None, :]
    m[:3, 3] = np.array(tr, dtype=np.float64)
    return m


def fetch_json(url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    if payload is None:
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
    else:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", "Accept": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_bytes(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url), timeout=20) as resp:
        return resp.read()


def load_leaves_from_server(base_url: str, project: str, refno: str, mesh_cache: dict[str, tuple[np.ndarray, np.ndarray]]) -> list[LeafMesh]:
    rec_url = f"{base_url}/api/v1/model/records?output_project={urllib.parse.quote(project)}"
    items: list[dict[str, Any]] = []
    cursor = 0
    while True:
        body = {"generation_root": refno, "limit": 1000, "cursor": cursor}
        res = fetch_json(rec_url, body)
        items.extend(res.get("items") or [])
        if not res.get("next_cursor"):
            break
        cursor = res["next_cursor"]

    leaves: list[LeafMesh] = []
    for idx_it, it in enumerate(items):
        w_mat = mat4_from_trans(it.get("world_trans"))
        all_v: list[np.ndarray] = []
        all_i: list[np.ndarray] = []
        v_offset = 0
        for inst in it.get("insts") or []:
            gh = inst.get("geo_hash")
            if not gh:
                continue
            if gh not in mesh_cache:
                raw_mesh = fetch_bytes(f"{base_url}/api/v1/meshes/{gh}.mesh")
                mesh_cache[gh] = parse_rkyv_mesh(raw_mesh)
            lv, li = mesh_cache[gh]
            l_mat = mat4_from_trans(inst.get("transform"))
            full_mat = w_mat @ l_mat
            ones = np.ones((lv.shape[0], 1), dtype=np.float64)
            v_hom = np.hstack([lv, ones])
            wv = (v_hom @ full_mat.T)[:, :3]
            all_v.append(wv)
            all_i.append(li + v_offset)
            v_offset += lv.shape[0]
        if all_v:
            v_cat = np.vstack(all_v)
            i_cat = np.vstack(all_i)
            key = f"{it.get('refno', refno)}#{idx_it}"
            leaves.append(make_leaf_mesh(str(it.get("refno", refno)), key, str(it.get("generic", "")), v_cat, i_cat))
    return leaves


def compare_pairs(base_url: str, project: str, pairs: list[tuple[str, str, str]], out_json: Path | None) -> dict[str, Any]:
    mesh_cache: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    leaf_cache: dict[str, list[LeafMesh]] = {}
    rows = []
    all_within_bound = True
    for label, src, tgt in pairs:
        if src not in leaf_cache:
            leaf_cache[src] = load_leaves_from_server(base_url, project, src, mesh_cache)
        if tgt not in leaf_cache:
            leaf_cache[tgt] = load_leaves_from_server(base_url, project, tgt, mesh_cache)
        sc_url = (
            f"{base_url}/api/v1/spatial/surface-clearance?"
            f"source_refno={urllib.parse.quote(src)}&target_refno={urllib.parse.quote(tgt)}"
            f"&target_kind=any&perpendicular=false&max_distance_mm=50000&output_project={urllib.parse.quote(project)}"
        )
        sc_resp = fetch_json(sc_url)
        sc_hit = sc_resp.get("result")
        sc_dist = float(sc_hit["distance_mm"]) if sc_hit else None
        error_bound = float(sc_resp.get("error_bound_mm", 0.5))
        ind_hit = surface_clearance_independent(leaf_cache[src], leaf_cache[tgt], 50000.0)
        ind_dist = float(ind_hit["distance_mm"]) if ind_hit else None
        diff = abs(sc_dist - ind_dist) if (sc_dist is not None and ind_dist is not None) else None
        within = (diff is not None and diff <= error_bound)
        if not within:
            all_within_bound = False
        rows.append({
            "label": label,
            "source_refno": src,
            "target_refno": tgt,
            "source_leaves": len(leaf_cache[src]),
            "target_leaves": len(leaf_cache[tgt]),
            "surface_clearance_mm": round(sc_dist, 4) if sc_dist is not None else None,
            "independent_kernel_mm": round(ind_dist, 4) if ind_dist is not None else None,
            "diff_mm": round(diff, 4) if diff is not None else None,
            "error_bound_mm": error_bound,
            "within_error_bound": within,
            "sc_source_leaf": sc_hit.get("source_leaf_refno") if sc_hit else None,
            "sc_target_leaf": sc_hit.get("target_leaf_refno") if sc_hit else None,
            "ind_source_leaf": ind_hit.get("source_leaf_refno") if ind_hit else None,
            "ind_target_leaf": ind_hit.get("target_leaf_refno") if ind_hit else None,
        })
    out = {"all_within_error_bound": all_within_bound, "unique_meshes_fetched": len(mesh_cache), "pairs": rows}
    if out_json:
        out_json.parent.mkdir(parents=True, exist_ok=True)
        out_json.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--analytical", action="store_true")
    parser.add_argument("--base-url", default="http://127.0.0.1:8022")
    parser.add_argument("--project", default="AvevaMarineSample")
    parser.add_argument("--pair", action="append", default=[], help="label:source:target")
    parser.add_argument("--out", default="")
    args = parser.parse_args()

    out_data: dict[str, Any] = {}
    if args.analytical or not args.pair:
        out_data["analytical"] = run_analytical_suite()
    if args.pair:
        parsed = []
        for item in args.pair:
            label, src, tgt = item.split(":")
            parsed.append((label, src, tgt))
        out_data["mesh_comparison"] = compare_pairs(
            args.base_url.rstrip("/"),
            args.project,
            parsed,
            Path(args.out) if args.out else None,
        )
    print(json.dumps(out_data, indent=2, ensure_ascii=False))
    if args.analytical and not out_data["analytical"]["all_passed"]:
        raise SystemExit(1)
    if "mesh_comparison" in out_data and not out_data["mesh_comparison"]["all_within_error_bound"]:
        raise SystemExit(2)


if __name__ == "__main__":
    main()
