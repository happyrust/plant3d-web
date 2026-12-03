# Centerline Clearance Reconciliation Table (2026-12-03)

- **Backend:** `http://127.0.0.1:8022` (`aios-database 0.1.56+g922a8b418f23`, `D:/AVEVA/Projects/E3D3.1/AvevaMarineSample`)
- **Independent Kernel:** Pure NumPy/SciPy exact triangle-triangle solver (`independent_kernel.py`) on live `/api/v1/meshes/{hash}.mesh` + `model/records` transforms.
- **E3D Status:** `INCONCLUSIVE`. `des.exe -tty` crashed before macro log output across all 3 runtimes (`0xC0000005` / `0xC0020001`). Interactive macro staged at `raw/exp-d/check_9pairs.mac`.

| Category | Source BRAN | Target | Target Noun | Source Leaf | Estimate (mm) | Exact `surface-clearance` (mm) | Independent Kernel (mm) | `|Exact - Ind|` (mm) | Kernel <= 0.5 mm | E3D (mm) | Within 10 mm |
|---|---|---|---|---|---:|---:|---:|---:|:---:|---|:---:|
| beam_horiz | `24381_144872` | `24381_71743` | SCTN | BEND | 368.55 | 566.312 | 566.3119 | 0.0001 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| slab_floor | `24381_144872` | `24381_39796` | FLOOR | TUBI | 1214.2 | 1391.9993 | 1391.9999 | 0.0006 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| col_vert | `24381_144872` | `24381_71333` | SCTN | TUBI | 747.81 | 729.7376 | 729.7383 | 0.0008 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| wall_1 | `24381_144872` | `24381_2147` | WALL | TUBI | 1844.2 | 2021.9995 | 2021.9999 | 0.0004 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| wall_2 | `24381_145018` | `24381_46537` | WALL | ELBO | 0 | 9767.695 | 9767.6927 | 0.0023 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| wall_opening | `24381_145892` | `24381_36612` | PANE | TUBI | 0 | 29.2871 | 29.2885 | 0.0013 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| pipe_valv | `24381_144924` | `24381_40940` | PANE | VALV | 198.05 | 102.6992 | 102.6992 | 0 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| pipe_redu | `24381_144941` | `24381_36508` | PANE | REDU | 0 | 1124.1992 | 1124.1992 | 0 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
| pipe_insulated | `24381_144872` | `24381_4088` | STWALL | WELD | 1341.5 | 1355.1274 | 1355.1272 | 0.0002 | PASS | UNVERIFIED (TTY crash) | INCONCLUSIVE |
