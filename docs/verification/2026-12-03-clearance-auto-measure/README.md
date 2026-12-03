# Centerline Clearance Auto-Measure Verification (2026-12-03)

Reproducible verification bundle for `plant3d-web` centerline clearance auto-measure (`SpatialComputePanel.vue` + `useSpatialCompute.ts`) against `http://127.0.0.1:8022` (`AvevaMarineSample`).

## Artifacts

- `PLAN.md` — Pstack plan derived from Spark session `bc-dd1b65f8-ea12-4644-968d-36b0bbdd9557`.
- `decisions.tsv` — Append-only `show-me-your-work` decision & verification trail.
- `run-exp-ab.mjs` / `exp-ab-summary.json` / `exp-ab-report.md` — Experiment A (recall, 3-way strategy comparison, cold/warm latency) & Experiment B (estimation bias & lower-bound analysis).
- `independent_kernel.py` — Pure NumPy/SciPy exact triangle-triangle solver + 11 closed-form analytical cases + live `.mesh` cross-check (`raw/exp-c/mesh-comparison.json`).
- `run-exp-e.mjs` / `exp-e-summary.json` — Experiment E insulation thickness & 10 mm threshold sensitivity across all 166 BRANs.
- `raw/exp-d/proto_3pairs.mac`, `raw/exp-d/check_9pairs.mac`, `raw/exp-d/exp-d-status.md` — Experiment D read-only E3D `DESCLASH` macros and TTY crash record (`INCONCLUSIVE`).
- `reconciliation.md` / `reconciliation.json` — 9-pair cross-check reconciliation table across structural categories and fitting types.
- `verify-centerline-clearance-ui.mjs` — Real browser recipe driver (`verify-plant3d-web`).

## Single-Command Rerun

Run from `D:\work\plant-code\old\plant3d-web` with `http://127.0.0.1:8022` online:

```powershell
# 1. Experiments A & B (recall, latency, estimation bias)
node docs/verification/2026-12-03-clearance-auto-measure/run-exp-ab.mjs

# 2. Experiment C (closed-form analytical suite + live .mesh comparison)
python docs/verification/2026-12-03-clearance-auto-measure/independent_kernel.py --analytical --pair "beam_horiz:24381_144872:24381_71743" --pair "slab_floor:24381_144872:24381_39796" --pair "col_vert:24381_144872:24381_71333" --pair "wall_1:24381_144872:24381_2147" --pair "wall_2:24381_145018:24381_46537" --pair "wall_opening:24381_145892:24381_36612" --pair "pipe_valv:24381_144924:24381_40940" --pair "pipe_redu:24381_144941:24381_36508" --pair "pipe_insulated:24381_144872:24381_4088"

# 3. Experiment E (insulation sensitivity)
node docs/verification/2026-12-03-clearance-auto-measure/run-exp-e.mjs

# 4. Browser verification (launch -> doctor -> UI recipe -> cleanup)
node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch && node .agents/skills/verify-plant3d-web/scripts/verify.mjs doctor && node docs/verification/2026-12-03-clearance-auto-measure/verify-centerline-clearance-ui.mjs && node .agents/skills/verify-plant3d-web/scripts/verify.mjs cleanup
```
