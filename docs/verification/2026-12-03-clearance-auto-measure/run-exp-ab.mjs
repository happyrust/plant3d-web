#!/usr/bin/env node
/**
 * Experiments A & B:
 *   A. Candidate recall (drawn #1 vs exhaustive exact #1 across zone 24381_144870 BRANs + 24384_22726),
 *      simulation of 3 candidate-selection strategies, and cold vs warm surface-clearance latency (p50/p95/max).
 *   B. Estimation bias (estimate - exact) grouped by source leaf noun and target noun,
 *      plus evaluation of 2 lower-bound fixes (per-member OD vs source-member-AABB -> target-AABB).
 *
 * Read-only against http://127.0.0.1:8022, concurrency <= 3.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAW_DIR = path.join(__dirname, 'raw', 'exp-ab');

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const BASE_URL = getArg('--base-url', 'http://127.0.0.1:8022').replace(/\/+$/, '');
const PROJECT = getArg('--project', 'AvevaMarineSample');
const ZONE_REFNO = getArg('--zone', '24381_144870').replace(/\//g, '_');
const EXTRA_BRANS = getArg('--extra-brans', '24384_22726')
  .split(',')
  .map((s) => s.trim().replace(/\//g, '_'))
  .filter(Boolean);
const RADIUS_MM = Number(getArg('--radius', '5000'));
const CONCURRENCY = Math.min(3, Math.max(1, Number(getArg('--concurrency', '3'))));
const TARGET_NOUNS = 'WALL,PANE,GWALL,STWALL,FLOOR,COLU,SCTN,GENSEC';
const EXCLUDE_NOUNS = 'WELD,ATTA';
const VERTICAL_NOUNS = 'FLOOR';

function normRefno(refno) {
  return String(refno || '').trim().replace(/\//g, '_');
}

async function apiGet(apiPath, params = {}) {
  const url = new URL(`${BASE_URL}${apiPath}`);
  url.searchParams.set('output_project', PROJECT);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const t0 = performance.now();
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
  const body = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, elapsedMs, body };
}

async function apiPost(apiPath, payload) {
  const url = new URL(`${BASE_URL}${apiPath}`);
  url.searchParams.set('output_project', PROJECT);
  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
  const body = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, elapsedMs, body };
}

async function mapConcurrent(items, limit, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  async function runner() {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runner()));
  return out;
}

async function listZoneBrans(zoneRefno) {
  const childrenRes = await apiGet('/api/v1/tree/children', { refno: zoneRefno });
  if (!childrenRes.ok) {
    throw new Error(`Failed to fetch zone children (${zoneRefno}): HTTP ${childrenRes.status}`);
  }
  const items = childrenRes.body?.nodes ?? childrenRes.body?.items ?? childrenRes.body?.children ?? [];
  const brans = [];
  for (const item of items) {
    const noun = String(item.noun || '').toUpperCase();
    const refno = normRefno(item.refno);
    if (noun === 'BRAN') {
      brans.push(refno);
    } else if (noun === 'PIPE') {
      const sub = await apiGet('/api/v1/tree/children', { refno });
      for (const child of sub.body?.nodes ?? sub.body?.items ?? sub.body?.children ?? []) {
        if (String(child.noun || '').toUpperCase() === 'BRAN') {
          brans.push(normRefno(child.refno));
        }
      }
    }
  }
  return [...new Set([...brans, ...EXTRA_BRANS])];
}

function aabbMinDistance(aMin, aMax, bMin, bMax) {
  let sq = 0;
  for (let i = 0; i < 3; i++) {
    const vMinA = aMin[i];
    const vMaxA = aMax[i];
    const vMinB = bMin[i];
    const vMaxB = bMax[i];
    if (vMaxA < vMinB) {
      const d = vMinB - vMaxA;
      sq += d * d;
    } else if (vMaxB < vMinA) {
      const d = vMinA - vMaxB;
      sq += d * d;
    }
  }
  return Math.sqrt(sq);
}

function pointToSegmentDistSq(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dy * dy + dz * dz;
  const t = lenSq > 0
    ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / lenSq))
    : 0;
  const cx = a.x + dx * t - p.x;
  const cy = a.y + dy * t - p.y;
  const cz = a.z + dz * t - p.z;
  return cx * cx + cy * cy + cz * cz;
}

function segmentToAabbDistance(segStart, segEnd, aabbMin, aabbMax) {
  // Sample along segment and refine via golden-section / dense sampling? Better: exact 1D convex minimization via ternary search (convex function on [0,1]).
  const distSqAt = (t) => {
    const px = segStart.x + (segEnd.x - segStart.x) * t;
    const py = segStart.y + (segEnd.y - segStart.y) * t;
    const pz = segStart.z + (segEnd.z - segStart.z) * t;
    let sq = 0;
    const coords = [px, py, pz];
    for (let i = 0; i < 3; i++) {
      if (coords[i] < aabbMin[i]) sq += (aabbMin[i] - coords[i]) ** 2;
      else if (coords[i] > aabbMax[i]) sq += (coords[i] - aabbMax[i]) ** 2;
    }
    return sq;
  };
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 50; iter++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (distSqAt(m1) < distSqAt(m2)) hi = m2;
    else lo = m1;
  }
  return Math.sqrt(distSqAt((lo + hi) / 2));
}

function computePerMemberOdEstimate(segments, targetAabb, fallbackOdMm) {
  if (!segments || segments.length === 0 || !targetAabb) return null;
  const bMin = [targetAabb.min.x, targetAabb.min.y, targetAabb.min.z];
  const bMax = [targetAabb.max.x, targetAabb.max.y, targetAabb.max.z];
  let best = Infinity;
  for (const seg of segments) {
    const dCenter = segmentToAabbDistance(seg.start, seg.end, bMin, bMax);
    const od = Number.isFinite(seg.outside_diameter_mm) && seg.outside_diameter_mm > 0
      ? seg.outside_diameter_mm
      : (fallbackOdMm ?? 0);
    const dSurf = Math.max(0, dCenter - od / 2);
    if (dSurf < best) best = dSurf;
  }
  return Number.isFinite(best) ? best : null;
}

function computeSourceMemberAabbLowerBound(memberAabbs, targetAabb) {
  if (!memberAabbs || memberAabbs.length === 0 || !targetAabb) return null;
  const bMin = [targetAabb.min.x, targetAabb.min.y, targetAabb.min.z];
  const bMax = [targetAabb.max.x, targetAabb.max.y, targetAabb.max.z];
  let best = Infinity;
  for (const box of memberAabbs) {
    const d = aabbMinDistance(box.mins, box.maxs, bMin, bMax);
    if (d < best) best = d;
  }
  return Number.isFinite(best) ? best : null;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function round2(v) {
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
}

function statsFor(values) {
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return { count: 0, min: null, p50: null, p95: null, max: null, mean: null };
  const sum = valid.reduce((a, b) => a + b, 0);
  return {
    count: valid.length,
    min: round2(valid[0]),
    p50: round2(percentile(valid, 0.5)),
    p95: round2(percentile(valid, 0.95)),
    max: round2(valid[valid.length - 1]),
    mean: round2(sum / valid.length),
  };
}

async function fetchAllModelRecords(branRefno) {
  const items = [];
  let cursor = 0;
  while (true) {
    const res = await apiPost('/api/v1/model/records', { generation_root: branRefno, limit: 1000, cursor });
    if (!res.ok || !res.body) break;
    const batch = res.body.items ?? [];
    items.push(...batch);
    if (!res.body.next_cursor) break;
    cursor = res.body.next_cursor;
  }
  return items;
}

async function main() {
  await fs.mkdir(RAW_DIR, { recursive: true });
  const brans = await listZoneBrans(ZONE_REFNO);
  console.log(`Enumerated ${brans.length} BRANs (zone ${ZONE_REFNO} + ${EXTRA_BRANS.join(',')})`);

  const branResults = [];
  const allPairs = [];
  const coldLatencies = [];
  const warmSubset = [];

  for (const bran of brans) {
    const [ncDefault, ncFull, centerlineRes, recordsItems] = await Promise.all([
      apiGet('/api/v1/spatial/nearest-clearance', {
        source_refno: bran,
        source_mode: 'bran_centerline',
        group_by: 'noun',
        target_nouns: TARGET_NOUNS,
        vertical_nouns: VERTICAL_NOUNS,
        exclude_nouns: EXCLUDE_NOUNS,
        radius: RADIUS_MM,
        max_per_group: 3,
        scope: 'all_loaded',
        surface: 1,
      }),
      apiGet('/api/v1/spatial/nearest-clearance', {
        source_refno: bran,
        source_mode: 'bran_centerline',
        group_by: 'noun',
        target_nouns: TARGET_NOUNS,
        vertical_nouns: VERTICAL_NOUNS,
        exclude_nouns: EXCLUDE_NOUNS,
        radius: RADIUS_MM,
        max_per_group: 100,
        scope: 'all_loaded',
        surface: 1,
      }),
      apiGet('/api/v1/spatial/centerline', { refno: bran }),
      fetchAllModelRecords(bran),
    ]);

    const rawBranFile = path.join(RAW_DIR, `${bran}.json`);
    const memberAabbs = recordsItems
      .filter((it) => it.world_aabb && Array.isArray(it.world_aabb.mins) && Array.isArray(it.world_aabb.maxs))
      .map((it) => ({ refno: normRefno(it.refno), generic: it.generic || null, mins: it.world_aabb.mins, maxs: it.world_aabb.maxs }));

    const memberGenericByRefno = {};
    for (const it of recordsItems) {
      if (it.refno) memberGenericByRefno[normRefno(it.refno)] = it.generic || 'UNKNOWN';
    }

    const fullGroups = Array.isArray(ncFull.body?.nearest_by_group) ? ncFull.body.nearest_by_group : [];
    const defaultGroups = Array.isArray(ncDefault.body?.nearest_by_group) ? ncDefault.body.nearest_by_group : [];
    const nounCounts = ncFull.body?.noun_counts ?? {};
    const overflows = Object.entries(nounCounts)
      .filter(([, count]) => count > 100)
      .map(([noun, count]) => ({ noun, count }));

    // Collect unique candidates across all groups in ncFull
    const candidates = [];
    const seen = new Set();
    for (const g of fullGroups) {
      for (let idx = 0; idx < (g.candidates ?? []).length; idx++) {
        const c = g.candidates[idx];
        const tRefno = normRefno(c.refno);
        if (seen.has(tRefno)) continue;
        seen.add(tRefno);
        candidates.push({ group: g.group, rankInFull: idx, candidate: c });
      }
    }

    const segments = centerlineRes.body?.segments ?? [];
    const fallbackOd = ncFull.body?.source?.outside_diameter_mm ?? null;

    const exactResults = await mapConcurrent(candidates, CONCURRENCY, async ({ group, rankInFull, candidate }) => {
      const tRefno = normRefno(candidate.refno);
      const scRes = await apiGet('/api/v1/spatial/surface-clearance', {
        source_refno: bran,
        target_refno: tRefno,
        target_kind: 'any',
        perpendicular: 'false',
        max_distance_mm: 50000,
      });
      coldLatencies.push(scRes.elapsedMs);
      const hit = scRes.body?.result ?? null;
      const exactMm = hit && typeof hit.distance_mm === 'number' ? hit.distance_mm : null;
      const sourceLeafRefno = hit?.source_leaf_refno ? normRefno(hit.source_leaf_refno) : null;
      const sourceLeafNoun = hit?.source_leaf_noun || (sourceLeafRefno ? memberGenericByRefno[sourceLeafRefno] : null) || 'UNKNOWN';
      const estimateMm = candidate.distance_mm;
      const perMemberOdEstMm = computePerMemberOdEstimate(segments, candidate.aabb, fallbackOd);
      const memberAabbLbMm = computeSourceMemberAabbLowerBound(memberAabbs, candidate.aabb);
      const row = {
        sourceBran: bran,
        group,
        rankInFull,
        targetRefno: tRefno,
        targetNoun: candidate.noun,
        estimateMm: round2(estimateMm),
        exactMm: round2(exactMm),
        diffEstMinusExactMm: exactMm !== null ? round2(estimateMm - exactMm) : null,
        perMemberOdEstMm: round2(perMemberOdEstMm),
        diffPerMemberOdMinusExactMm: (perMemberOdEstMm !== null && exactMm !== null) ? round2(perMemberOdEstMm - exactMm) : null,
        memberAabbLbMm: round2(memberAabbLbMm),
        diffMemberAabbLbMinusExactMm: (memberAabbLbMm !== null && exactMm !== null) ? round2(memberAabbLbMm - exactMm) : null,
        exceedsQueryRadius: exactMm !== null ? exactMm > RADIUS_MM : null,
        sourceLeafRefno,
        sourceLeafNoun,
        targetLeafRefno: hit?.target_leaf_refno ? normRefno(hit.target_leaf_refno) : null,
        targetLeafNoun: hit?.target_leaf_noun ?? null,
        intersectsExact: hit?.intersects ?? null,
        intersectsEstimate: candidate.intersects ?? null,
        surfaceLatencyMs: scRes.elapsedMs,
        surfaceStatus: scRes.status,
        surfaceWarnings: scRes.body?.warnings ?? [],
        surfaceError: !scRes.ok ? (scRes.body?.message || `HTTP ${scRes.status}`) : null,
      };
      allPairs.push(row);
      return { row, rawSc: scRes.body };
    });

    if (warmSubset.length < 25) {
      for (const r of exactResults) {
        if (warmSubset.length < 25) warmSubset.push({ bran, target: r.row.targetRefno });
      }
    }

    await fs.writeFile(
      rawBranFile,
      JSON.stringify(
        {
          bran,
          nearest_clearance_default: ncDefault.body,
          nearest_clearance_max100: ncFull.body,
          centerline_segment_count: segments.length,
          model_records_count: recordsItems.length,
          overflows,
          pairs: exactResults.map((x) => ({ ...x.row, raw_surface_clearance: x.rawSc })),
        },
        null,
        2,
      ),
      'utf8',
    );

    branResults.push({
      bran,
      defaultGroupCount: defaultGroups.length,
      fullGroupCount: fullGroups.length,
      candidateCount: candidates.length,
      overflows,
      defaultGroups,
      fullGroups,
      pairs: exactResults.map((x) => x.row),
      memberAabbsCount: memberAabbs.length,
      nearestLatencyDefaultMs: ncDefault.elapsedMs,
      nearestLatencyFullMs: ncFull.elapsedMs,
      resolvedFilters: ncDefault.body?.resolved_filters ?? null,
    });
  }

  // Warm repeat pass on fixed subset (benchmark-checklist: separate cold vs warm)
  const warmLatencies = [];
  await mapConcurrent(warmSubset, CONCURRENCY, async ({ bran, target }) => {
    const scRes = await apiGet('/api/v1/spatial/surface-clearance', {
      source_refno: bran,
      target_refno: target,
      target_kind: 'any',
      perpendicular: 'false',
      max_distance_mm: 50000,
    });
    warmLatencies.push(scRes.elapsedMs);
  });

  // Experiment A analysis
  const pairLookup = new Map();
  for (const p of allPairs) {
    pairLookup.set(`${p.sourceBran}|${p.group}|${p.targetRefno}`, p);
  }

  let totalGroups = 0;
  let wrongCurrentDrawn = 0;
  let wrongTop3Cut = 0;
  let wrongTop10Cut = 0;
  const perGroupErrors = [];
  const strategySim = {
    currentDefaultTop3_drawFirst: { totalGroups: 0, wrongGroups: 0, exactRequests: 0, estLatencyMs: 0 },
    top10_refineAll10: { totalGroups: 0, wrongGroups: 0, exactRequests: 0, estLatencyMs: 0 },
    lowerBoundBranchAndBound: { totalGroups: 0, wrongGroups: 0, exactRequests: 0, estLatencyMs: 0 },
    refineAllCandidates: { totalGroups: 0, wrongGroups: 0, exactRequests: 0, estLatencyMs: 0 },
  };

  for (const b of branResults) {
    for (const fg of b.fullGroups) {
      const cands = fg.candidates ?? [];
      if (cands.length === 0) continue;
      const scored = cands
        .map((c, idx) => {
          const p = pairLookup.get(`${b.bran}|${fg.group}|${normRefno(c.refno)}`);
          return {
            rankInEst: idx,
            refno: normRefno(c.refno),
            estimateMm: p?.estimateMm ?? c.distance_mm,
            exactMm: p?.exactMm ?? null,
            memberAabbLbMm: p?.memberAabbLbMm ?? null,
            latencyMs: p?.surfaceLatencyMs ?? 0,
          };
        })
        .filter((x) => x.exactMm !== null);
      if (scored.length === 0) continue;
      totalGroups++;

      const trueMin = Math.min(...scored.map((x) => x.exactMm));
      const trueNearest = scored.find((x) => x.exactMm === trueMin);
      const drawnFirst = scored[0];

      // 1. Current: draw rankInEst === 0 (default drawn)
      strategySim.currentDefaultTop3_drawFirst.totalGroups++;
      strategySim.currentDefaultTop3_drawFirst.exactRequests += 0;
      if (drawnFirst.exactMm - trueMin > 0.05) {
        wrongCurrentDrawn++;
        strategySim.currentDefaultTop3_drawFirst.wrongGroups++;
        perGroupErrors.push({
          bran: b.bran,
          group: fg.group,
          candidateCount: scored.length,
          drawnRefno: drawnFirst.refno,
          drawnEstimateMm: drawnFirst.estimateMm,
          drawnExactMm: drawnFirst.exactMm,
          trueNearestRefno: trueNearest.refno,
          trueNearestRankInEst: trueNearest.rankInEst,
          trueNearestEstimateMm: trueNearest.estimateMm,
          trueNearestExactMm: trueNearest.exactMm,
          deltaMm: round2(drawnFirst.exactMm - trueMin),
        });
      }

      // Check top-3 recall (if user refined all 3 shown in default panel)
      const top3Best = Math.min(...scored.slice(0, 3).map((x) => x.exactMm));
      if (top3Best - trueMin > 0.05) wrongTop3Cut++;

      // 2. Increase max_per_group to 10 & refine top 10
      const top10 = scored.slice(0, 10);
      const top10Best = Math.min(...top10.map((x) => x.exactMm));
      strategySim.top10_refineAll10.totalGroups++;
      strategySim.top10_refineAll10.exactRequests += top10.length;
      strategySim.top10_refineAll10.estLatencyMs += top10.reduce((s, x) => s + x.latencyMs, 0);
      if (top10Best - trueMin > 0.05) {
        wrongTop10Cut++;
        strategySim.top10_refineAll10.wrongGroups++;
      }

      // 3. Lower-bound branch-and-bound (sort by memberAabbLbMm asc, refine until best_exact <= next_lb)
      const byLb = [...scored].sort((a, b2) => (a.memberAabbLbMm ?? Infinity) - (b2.memberAabbLbMm ?? Infinity));
      let bestBnB = Infinity;
      let bnbReqs = 0;
      let bnbLat = 0;
      for (const cand of byLb) {
        if (cand.memberAabbLbMm !== null && bestBnB <= cand.memberAabbLbMm) break;
        bnbReqs++;
        bnbLat += cand.latencyMs;
        if (cand.exactMm < bestBnB) bestBnB = cand.exactMm;
      }
      strategySim.lowerBoundBranchAndBound.totalGroups++;
      strategySim.lowerBoundBranchAndBound.exactRequests += bnbReqs;
      strategySim.lowerBoundBranchAndBound.estLatencyMs += bnbLat;
      if (bestBnB - trueMin > 0.05) strategySim.lowerBoundBranchAndBound.wrongGroups++;

      // 4. Refine all candidates
      strategySim.refineAllCandidates.totalGroups++;
      strategySim.refineAllCandidates.exactRequests += scored.length;
      strategySim.refineAllCandidates.estLatencyMs += scored.reduce((s, x) => s + x.latencyMs, 0);
    }
  }

  for (const k of Object.keys(strategySim)) {
    strategySim[k].estLatencyMs = round2(strategySim[k].estLatencyMs);
    strategySim[k].wrongRatePct = strategySim[k].totalGroups > 0
      ? round2((strategySim[k].wrongGroups / strategySim[k].totalGroups) * 100)
      : 0;
  }

  // Experiment B analysis
  const validBiasPairs = allPairs.filter((p) => p.diffEstMinusExactMm !== null);
  const overestimated = validBiasPairs.filter((p) => p.diffEstMinusExactMm > 0.05);
  const perMemberOdOver = validBiasPairs.filter((p) => p.diffPerMemberOdMinusExactMm !== null && p.diffPerMemberOdMinusExactMm > 0.05);
  const memberAabbLbOver = validBiasPairs.filter((p) => p.diffMemberAabbLbMinusExactMm !== null && p.diffMemberAabbLbMinusExactMm > 0.05);

  const bySourceLeafNoun = {};
  for (const p of validBiasPairs) {
    const key = p.sourceLeafNoun || 'UNKNOWN';
    if (!bySourceLeafNoun[key]) bySourceLeafNoun[key] = [];
    bySourceLeafNoun[key].push(p);
  }
  const sourceLeafBiasSummary = Object.fromEntries(
    Object.entries(bySourceLeafNoun).map(([noun, rows]) => {
      const diffs = rows.map((r) => r.diffEstMinusExactMm);
      const over = rows.filter((r) => r.diffEstMinusExactMm > 0.05);
      return [
        noun,
        {
          total: rows.length,
          overestimatedCount: over.length,
          overestimatedPct: round2((over.length / rows.length) * 100),
          diffStats: statsFor(diffs),
          perMemberOdOverCount: rows.filter((r) => (r.diffPerMemberOdMinusExactMm ?? 0) > 0.05).length,
          memberAabbLbOverCount: rows.filter((r) => (r.diffMemberAabbLbMinusExactMm ?? 0) > 0.05).length,
        },
      ];
    }),
  );

  const byTargetNoun = {};
  for (const p of validBiasPairs) {
    const key = p.targetNoun || 'UNKNOWN';
    if (!byTargetNoun[key]) byTargetNoun[key] = [];
    byTargetNoun[key].push(p);
  }
  const targetNounBiasSummary = Object.fromEntries(
    Object.entries(byTargetNoun).map(([noun, rows]) => {
      const over = rows.filter((r) => r.diffEstMinusExactMm > 0.05);
      return [
        noun,
        {
          total: rows.length,
          overestimatedCount: over.length,
          overestimatedPct: round2((over.length / rows.length) * 100),
          diffStats: statsFor(rows.map((r) => r.diffEstMinusExactMm)),
        },
      ];
    }),
  );

  const summary = {
    capturedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    project: PROJECT,
    zone: ZONE_REFNO,
    extraBrans: EXTRA_BRANS,
    radiusMm: RADIUS_MM,
    concurrency: CONCURRENCY,
    branCount: brans.length,
    totalUniquePairs: allPairs.length,
    pairsWithExactResult: validBiasPairs.length,
    pairsExceedingRadius: allPairs.filter((p) => p.exceedsQueryRadius === true).length,
    resolvedFiltersSample: branResults[0]?.resolvedFilters ?? null,
    verticalNounsEchoed: branResults.some((b) => Array.isArray(b.resolvedFilters?.vertical_nouns)),
    experimentA: {
      totalGroupsEvaluated: totalGroups,
      wrongDrawnFirstGroups: wrongCurrentDrawn,
      wrongTop3CutGroups: wrongTop3Cut,
      wrongTop10CutGroups: wrongTop10Cut,
      wrongDrawnRatePct: totalGroups > 0 ? round2((wrongCurrentDrawn / totalGroups) * 100) : 0,
      strategyComparison: strategySim,
      perGroupErrors,
      coldSurfaceLatencyMs: statsFor(coldLatencies),
      warmSurfaceLatencyMs: statsFor(warmLatencies),
    },
    experimentB: {
      totalPairs: validBiasPairs.length,
      overestimatedCount: overestimated.length,
      overestimatedPct: validBiasPairs.length > 0 ? round2((overestimated.length / validBiasPairs.length) * 100) : 0,
      currentEstimateMinusExactMm: statsFor(validBiasPairs.map((p) => p.diffEstMinusExactMm)),
      perMemberOdFix: {
        overestimatedCount: perMemberOdOver.length,
        overestimatedPct: validBiasPairs.length > 0 ? round2((perMemberOdOver.length / validBiasPairs.length) * 100) : 0,
        diffStats: statsFor(validBiasPairs.map((p) => p.diffPerMemberOdMinusExactMm)),
      },
      sourceMemberAabbLowerBoundFix: {
        overestimatedCount: memberAabbLbOver.length,
        overestimatedPct: validBiasPairs.length > 0 ? round2((memberAabbLbOver.length / validBiasPairs.length) * 100) : 0,
        diffStats: statsFor(validBiasPairs.map((p) => p.diffMemberAabbLbMinusExactMm)),
        violations: memberAabbLbOver.slice(0, 10),
      },
      bySourceLeafNoun: sourceLeafBiasSummary,
      byTargetNoun: targetNounBiasSummary,
      topOverestimatedExamples: [...overestimated]
        .sort((a, b) => b.diffEstMinusExactMm - a.diffEstMinusExactMm)
        .slice(0, 15),
    },
  };

  await fs.writeFile(path.join(__dirname, 'exp-ab-summary.json'), JSON.stringify(summary, null, 2), 'utf8');

  const md = [
    '# Experiments A & B Summary',
    '',
    `- **Backend:** \`${BASE_URL}\` (\`${PROJECT}\`)`,
    `- **BRANs tested:** ${summary.branCount} (zone \`${ZONE_REFNO}\` + \`${EXTRA_BRANS.join(', ')}\`), radius = ${RADIUS_MM} mm, concurrency = ${CONCURRENCY}`,
    `- **Total (BRAN, target) pairs:** ${summary.totalUniquePairs} (${summary.pairsWithExactResult} with exact hit, ${summary.pairsExceedingRadius} exceeding ${RADIUS_MM} mm radius)`,
    `- **vertical_nouns echoed in resolved_filters:** ${summary.verticalNounsEchoed}`,
    '',
    '## Experiment A: Recall, Strategy Comparison, & Surface-Clearance Latency',
    '',
    `- **Drawn #1 wrong nearest:** ${wrongCurrentDrawn} / ${totalGroups} groups (${summary.experimentA.wrongDrawnRatePct}%)`,
    `- **Top-3 still misses true nearest:** ${wrongTop3Cut} / ${totalGroups} groups`,
    `- **Top-10 still misses true nearest:** ${wrongTop10Cut} / ${totalGroups} groups`,
    `- **Cold surface-clearance latency (ms):** p50 = ${summary.experimentA.coldSurfaceLatencyMs.p50}, p95 = ${summary.experimentA.coldSurfaceLatencyMs.p95}, max = ${summary.experimentA.coldSurfaceLatencyMs.max} (n=${summary.experimentA.coldSurfaceLatencyMs.count})`,
    `- **Warm surface-clearance latency (ms):** p50 = ${summary.experimentA.warmSurfaceLatencyMs.p50}, p95 = ${summary.experimentA.warmSurfaceLatencyMs.p95}, max = ${summary.experimentA.warmSurfaceLatencyMs.max} (n=${summary.experimentA.warmSurfaceLatencyMs.count})`,
    '',
    '| Strategy | Groups | Wrong Groups | Wrong Rate | Surface Requests | Total Est Latency (ms) |',
    '|---|---:|---:|---:|---:|---:|',
    ...Object.entries(strategySim).map(
      ([name, s]) => `| \`${name}\` | ${s.totalGroups} | ${s.wrongGroups} | ${s.wrongRatePct}% | ${s.exactRequests} | ${s.estLatencyMs} |`,
    ),
    '',
    '## Experiment B: Estimation Bias (`estimate - exact`)',
    '',
    `- **Current estimation overestimates (\`est - exact > 0.05 mm\`):** ${summary.experimentB.overestimatedCount} / ${summary.experimentB.totalPairs} (${summary.experimentB.overestimatedPct}%), max = +${summary.experimentB.currentEstimateMinusExactMm.max} mm, p95 = +${summary.experimentB.currentEstimateMinusExactMm.p95} mm`,
    `- **Fix B1 (per-member OD along centerline) overestimates:** ${summary.experimentB.perMemberOdFix.overestimatedCount} / ${summary.experimentB.totalPairs} (${summary.experimentB.perMemberOdFix.overestimatedPct}%), max = +${summary.experimentB.perMemberOdFix.diffStats.max} mm`,
    `- **Fix B2 (\`source_member_aabb -> target_aabb\` lower bound) overestimates:** ${summary.experimentB.sourceMemberAabbLowerBoundFix.overestimatedCount} / ${summary.experimentB.totalPairs} (${summary.experimentB.sourceMemberAabbLowerBoundFix.overestimatedPct}%), max = ${summary.experimentB.sourceMemberAabbLowerBoundFix.diffStats.max} mm`,
    '',
    '### By Source Leaf Noun',
    '',
    '| Source Leaf Noun | Pairs | Overestimated | Rate | Max `est - exact` (mm) | Per-Member OD Over | Member-AABB LB Over |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(sourceLeafBiasSummary).map(
      ([noun, s]) =>
        `| ${noun} | ${s.total} | ${s.overestimatedCount} | ${s.overestimatedPct}% | ${s.diffStats.max} | ${s.perMemberOdOverCount} | ${s.memberAabbLbOverCount} |`,
    ),
    '',
  ].join('\n');

  await fs.writeFile(path.join(__dirname, 'exp-ab-report.md'), md, 'utf8');
  console.log(md);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
