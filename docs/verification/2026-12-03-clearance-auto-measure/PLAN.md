# Centerline Clearance Auto-Measure Verification & Fix Plan

- **Source Spark session:** `bc-dd1b65f8-ea12-4644-968d-36b0bbdd9557` (`claude-fable-5-2-max`, paused after `/sharpen`)
- **Target repo:** `D:\work\plant-code\old\plant3d-web` (`main`)
- **Playbooks:** `figure-it-out` + `show-me-your-work` + `tdd` + `benchmark-checklist` + `verify-plant3d-web` + independent `thermo-nuclear-review` (`claude-fable-5-2-max`)

## Falsifiable Done Predicate

Every number produced by the centerline-clearance auto-measure flow (`SpatialComputePanel.vue` + `useSpatialCompute.ts`) is backed by external verification:
1. Exhaustive candidate recall check across zone `24381_144870` BRANs + `24384_22726`.
2. Estimation bias analysis & lower-bound comparison (`estimate - exact`).
3. Independent non-parry3d triangle-triangle geometry kernel agreeing with `surface-clearance` within `0.5 mm` (`ERROR_BOUND_MM`) and `< 0.1 mm` on closed-form analytical cases.
4. E3D ground-truth comparison (shadow `E3D3.1` `AvevaMarineSample`) within `10 mm` (or verified `INCONCLUSIVE` blocker if headless E3D cannot run).
5. Insulation outer-surface delta statistics (`Experiment E`).
6. Explicit frontend warning when `resolved_filters.vertical_nouns` omits requested `vertical_nouns` (plus isolated `gen-model` cherry-pick dry-run of `350853c07` and `9e7ff7090`).
7. Executable `verify-plant3d-web` recipe catching regressions via a negative mutation check (`surface: true` removed -> fail, restored -> pass).
8. Independent `thermo-nuclear-review` verdict on all changes and `decisions.tsv`.

## Phases

- **Phase 0:** Grounding, `PLAN.md`, `decisions.tsv`, backend `8022` provenance (`raw/backend-meta.json`).
- **Phase 1 (Experiments A & B):** Candidate recall, `surface-clearance` p50/p95 latency (cold vs warm), 3-way fix simulation, and estimation bias breakdown (`run-exp-ab.mjs`).
- **Phase 2 (Experiment C):** Pure NumPy/SciPy exact triangle-triangle kernel (`independent_kernel.py`), closed-form analytical suite (`pipe_clearance_probe` + plane/box/skew-column + symmetry/SE(3) invariance), and real mesh cross-check via `/api/v1/meshes/{hash}.mesh`.
- **Phase 3 (Experiments D & E):** E3D `AvevaMarineSample` ground-truth 3-pair prototype -> full sample matrix (or documented blocker), plus insulation surface sensitivity statistics.
- **Phase 4 (Vertical Clearance Split Track):** `/tdd` frontend `resolved_filters.vertical_nouns` guard in `useSpatialCompute.ts`; isolated `gen-model` worktree cherry-pick dry-run of `350853c07` and `9e7ff7090`.
- **Phase 5 (Fixes, Recipe, Deliverables, Review):** Minimal `/tdd` fixes for proven non-policy defects, `verify-plant3d-web` feature recipe + negative mutation check, `reconciliation.md`, `d19-sample-register-2026-10-08.md` candidate update, `type-check`/`eslint`/`vitest`, and `claude-fable-5-2-max` independent review.

## Human-Only Decisions (Data + Recommendation Only)

1. Clearance measurement surface (solid outer vs insulation outer vs business envelope).
2. Beam/column classification angle threshold and sloped/curved beam or unknown slab mapping.
3. Missing BRAN OD policy.
4. Candidates whose exact distance exceeds query radius (hide vs keep with badge).
5. Official D19 professional reference values and sign-off owner (and approval to merge `350853c07`/`9e7ff7090` into `gen-model` `refactor`).
