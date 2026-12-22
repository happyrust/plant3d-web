"""Compare independent replay exports in database order. No project writes."""
import argparse
import json
import math
import statistics
from collections import Counter
from pathlib import Path


def read(file):
    return json.loads(file.read_text(encoding="utf-8"))


def geometry(path):
    obj = read(path)
    rows = []
    for kind in ("instances", "tubes"):
        for row in obj[kind]:
            row.pop("snapshot_key", None)
            direct = row.get("direct_model")
            if isinstance(direct, dict):
                direct.pop("sesno", None)
            rows.append((kind, json.dumps(row, ensure_ascii=False, sort_keys=True)))
    return sorted(rows)


def check(left, right, partial=False, direct=False):
    version_table = read(left / "versions.json")
    scope = (version_table["refno"].replace("/", "_"), version_table["dbnum"])
    sessions = [row["sesno"] for row in version_table["versions"]]
    if not sessions or sessions != [r["sesno"] for r in read(right / "versions.json")["versions"]]:
        raise ValueError("Different or empty version sequences")
    if len(sessions) != len(set(sessions)):
        raise ValueError("Duplicate sessions")
    summary = {"sessions": 0, "members": 0, "changes": 0, "differences": [], "expected": len(sessions)}
    totals = [Counter(), Counter()]
    duration = [[], []]
    checked = set()
    revisions = [None, None]
    for at in sessions:
        if partial and not all((d / f"stats-{at}.json").is_file() for d in (left, right)):
            break
        entries = []
        for index, folder in enumerate((left, right)):
            stats = read(folder / f"stats-{at}.json")
            manifest = read(folder / f"manifest-{at}.json")
            tree = read(folder / f"tree-{at}.json")
            objects = read(folder / f"objects-{at}.json")
            if revisions[index] is None:
                revisions[index] = manifest["revision"]
            if (not revisions[index] or revisions[index] != manifest["revision"]
                    or manifest["refno"] != tree["refno"] or manifest["dbnum"] != tree["dbnum"]):
                raise ValueError(f"Source or scope changed at {folder.name} {at}")
            units = {u["unit_refno"]: (u["owner"], u["noun"], u.get("source_dbnum")) for u in manifest["units"]}
            nodes = [(n["refno"], n["parent"], n["unit"], n["noun"], n["name"]) for n in tree["nodes"]]
            if (stats["errors"] or not manifest["complete"] or manifest["next_offset"] is not None
                    or not (at == tree["sesno"] == stats["sesno"] == manifest["sesno"])
                    or not (len(units) == stats["units"] == len(manifest["units"]) == manifest["total"])
                    or set(units) != set(objects) or len({n[0] for n in nodes}) != len(nodes)
                    or manifest["revision"] != tree["revision"]):
                raise ValueError(f"Incomplete capture at {folder.name} {at}")
            if index == 0 and direct and (stats["queries"] != len(units) or manifest["base_sesno"] is not None):
                raise ValueError(f"Direct capture reused data at {at}")
            totals[index].update(queries=stats["queries"], units=len(units))
            duration[index].append(stats["ms"])
            entries.append((manifest["revision"], units, nodes, tree["previous"], tree["changes"],
                            manifest["refno"], manifest["dbnum"], manifest["exists"], manifest.get("sources", {}),
                            tree.get("sources", {}), tree.get("previous_sources", {}), objects))
        a, b = entries
        if a[:-1] != b[:-1] or a[5:7] != scope:
            summary["differences"].append([at, "source, membership, ownership, tree or changes"])
        for ref, key in a[-1].items():
            if Path(key).name != key or not key.startswith(ref + "-g_"):
                raise ValueError(f"Unexpected geometry key for {ref} at {at}")
            other = b[-1].get(ref)
            if other != key:
                summary["differences"].append([at, ref, key, other])
            elif key not in checked:
                if geometry(left / key) != geometry(right / key):
                    summary["differences"].append([at, ref, "payload/transform"])
                checked.add(key)
        summary["members"] += len(a[1])
        summary["changes"] += len(a[4])
        summary["sessions"] += 1
    summary["unique_geometry"] = len(checked)
    for idx, d in enumerate((left, right)):
        ms = sorted(duration[idx])
        summary[d.name] = dict(totals[idx], median=statistics.median(ms) if ms else None,
                               p95=ms[math.ceil(.95 * len(ms)) - 1] if ms else None)
    summary["complete"] = summary["sessions"] == len(sessions)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--partial", action="store_true")
    parser.add_argument("--direct", action="store_true")
    args = parser.parse_args()
    result = check(args.reference, args.candidate, args.partial, args.direct)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    raise SystemExit(bool(result["differences"]) or not (result["complete"] or args.partial))
