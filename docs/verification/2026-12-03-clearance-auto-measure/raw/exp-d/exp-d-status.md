# Experiment D Status: INCONCLUSIVE (Headless E3D TTY Startup Crash)

- **Target Project:** `D:\AVEVA\Projects\E3D3.1\AvevaMarineSample` (`AMS`, `/ALL`) — verified identical to `8022` `stack.toml`.
- **Prototype Macro:** `proto_3pairs.mac` (strictly read-only `DESCLASH`, ending in `FINISH`, no `SAVEWORK`).
- **Observed Blocker:**
  - `E:\reverse\e3d\shadow_e3d31_gen_model_test\des.exe -tty AMS SYSTEM/XXXXXX /ALL` exited immediately with `3221225477` (`0xC0000005`, access violation) before writing `proto_3pairs.log`.
  - `D:\work\plant-code\old\e3d31-runtime\des.exe -tty AMS SYSTEM/XXXXXX /ALL` exited immediately with `3221356545` (`0xC0020001`, matching the documented caveat in `gen-model/scripts/e3d/run_ams_c_entrymacro.bat:27`) before writing `proto_3pairs.log`.
  - `E:\reverse\e3d\shadow_e3d31_aps_all\des.exe -tty AMS SYSTEM/XXXXXX /ALL` also exited immediately with `3221356545` (`0xC0020001`) before writing `proto_3pairs.log`.
- **Ready-to-run Artifact:** `check_9pairs.mac` is staged for execution inside an interactive E3D GUI session (`run_ams_gui.bat`) to bracket all 9 sample pairs at `surface_clearance_mm ± 10 mm`.
- **Verdict:** `INCONCLUSIVE` — E3D ground-truth column left `UNVERIFIED (E3D TTY crash)` in `reconciliation.md` without fabricated values.
