# Experiments A & B Summary

- **Backend:** `http://127.0.0.1:8022` (`AvevaMarineSample`)
- **BRANs tested:** 166 (zone `24381_144870` + `24384_22726`), radius = 5000 mm, concurrency = 3
- **Total (BRAN, target) pairs:** 15297 (15297 with exact hit, 4105 exceeding 5000 mm radius)
- **vertical_nouns echoed in resolved_filters:** false

## Experiment A: Recall, Strategy Comparison, & Surface-Clearance Latency

- **Drawn #1 wrong nearest:** 294 / 798 groups (36.84%)
- **Top-3 still misses true nearest:** 135 / 798 groups
- **Top-10 still misses true nearest:** 10 / 798 groups
- **Cold surface-clearance latency (ms):** p50 = 7.65, p95 = 38.62, max = 363.46 (n=15297)
- **Warm surface-clearance latency (ms):** p50 = 15.99, p95 = 153.31, max = 181.64 (n=25)

| Strategy | Groups | Wrong Groups | Wrong Rate | Surface Requests | Total Est Latency (ms) |
|---|---:|---:|---:|---:|---:|
| `currentDefaultTop3_drawFirst` | 798 | 294 | 36.84% | 0 | 0 |
| `top10_refineAll10` | 798 | 10 | 1.25% | 6179 | 96477.93 |
| `lowerBoundBranchAndBound` | 798 | 2 | 0.25% | 2270 | 47353.21 |
| `refineAllCandidates` | 798 | 0 | 0% | 15297 | 199951.6 |

## Experiment B: Estimation Bias (`estimate - exact`)

- **Current estimation overestimates (`est - exact > 0.05 mm`):** 3714 / 15297 (24.28%), max = +2062.1 mm, p95 = +146.9 mm
- **Fix B1 (per-member OD along centerline) overestimates:** 3662 / 15297 (23.94%), max = +2062.1 mm
- **Fix B2 (`source_member_aabb -> target_aabb` lower bound) overestimates:** 770 / 15297 (5.03%), max = 199.09 mm

### By Source Leaf Noun

| Source Leaf Noun | Pairs | Overestimated | Rate | Max `est - exact` (mm) | Per-Member OD Over | Member-AABB LB Over |
|---|---:|---:|---:|---:|---:|---:|
| TUBI | 3844 | 346 | 9% | 169.5 | 345 | 232 |
| BEND | 1623 | 508 | 31.3% | 555.66 | 508 | 141 |
| WELD | 3497 | 505 | 14.44% | 203.38 | 456 | 106 |
| ELBO | 1163 | 325 | 27.94% | 302.92 | 322 | 63 |
| VALV | 3949 | 1686 | 42.69% | 2062.1 | 1689 | 180 |
| REDU | 406 | 75 | 18.47% | 177.12 | 75 | 15 |
| TEE | 128 | 49 | 38.28% | 309.1 | 49 | 13 |
| OLET | 62 | 30 | 48.39% | 114.07 | 29 | 0 |
| FLAN | 188 | 69 | 36.7% | 220.39 | 68 | 9 |
| CAP | 1 | 0 | 0% | -25.79 | 0 | 0 |
| COUP | 326 | 75 | 23.01% | 131.69 | 75 | 9 |
| ATTA | 14 | 6 | 42.86% | 92.55 | 6 | 0 |
| FBLI | 24 | 12 | 50% | 51.76 | 12 | 0 |
| FTUB | 72 | 28 | 38.89% | 114.98 | 28 | 2 |

### Root-Cause Proof for Remaining 770 Member-AABB LB Overestimations

- **770 / 770 (sameTargetLeaf = 0)** occurred when surface-clearance hit a descendant leaf (`targetLeafRefno != targetRefno`, e.g., FITT under SCTN) protruding outside candidate.aabb from GLOBAL_AABB_TREE.
- **Conclusion:** A true guaranteed lower bound requires leaf-subtree AABB union on **both** source (BRAN members) and target (`anc CONTAINS target`).

### Paired Cold vs Warm Latency Note (Same 25 Pairs: 7 FLOOR + 18 PANE)

- **First pass (cold) on same 25 pairs:** min = 6.63 ms, p50 = 30.68 ms, p95 = 118.05 ms, max = 185.68 ms.
- **Repeat pass (warm) on same 25 pairs:** p50 = 15.99 ms, p95 = 153.31 ms, max = 181.64 ms (~1.9x faster median after leaf/unit mesh cache warm-up; pooled 15,297-call p50 = 7.65 ms reflects lighter SCTN/WALL meshes plus warm caches).
