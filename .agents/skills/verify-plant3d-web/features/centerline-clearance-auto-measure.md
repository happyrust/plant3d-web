# 中心线净距自动测量

用户在三维视图里选中一根 BRAN 或管件（如弯头、阀门），在「空间计算 → 中心线净距」面板开启「选中 BRAN / 管件自动计算」后，前端自动解析所属 BRAN、向后端请求每类最近结构候选、在结果表与三维场景绘制 `bran-clearance` 净距标注，并在后端未应用 `vertical_nouns` 时给出醒目提示。

## Sub-features

- `centerline-auto-follow` 选中 BRAN 下任一管件自动归属到 BRAN 并触发 `GET /api/v1/spatial/nearest-clearance`。
- `centerline-surface-params` 请求显式携带 `source_mode=bran_centerline`、`surface=true` 与 `vertical_nouns=FLOOR`。
- `centerline-bran-dimensions` 结果表每类默认标注最近 1 条，并在 `dimensionSystem.externalRegistry` 登记 `source === 'bran-clearance'` 尺寸记录。
- `centerline-vertical-guard` 后端 `resolved_filters.vertical_nouns` 未回显所请求的 `vertical_nouns` 时，面板警告条显示未生效提示。

## How to get to it (user POV)

- 打开三维视图（例如 `/?show_refno=24381_145018&output_project=AvevaMarineSample`）。
- 在 Ribbon 点击「空间计算 → 中心线净距」（`[data-command="panel.spatialCompute"]`），打开右侧「管道与结构净距」面板。
- 勾选「选中 BRAN / 管件自动计算」（`[data-testid="bran-auto-follow"]`），然后在模型树或三维视图中点选管件 `24381_145019`（或 BRAN `24381_145018`）。

## Driving it with verify.mjs

Preconditions:

- `node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch` 与 `doctor` 通过（退出码 0）。
- 联调后端 `http://127.0.0.1:8022` 已加载 `AvevaMarineSample`（含 `24381_145018` 及其管件 `24381_145019`）。

- **完整浏览器自动测量链路。** 启动站点并执行 `node docs/verification/2026-12-03-clearance-auto-measure/verify-centerline-clearance-ui.mjs`。脚本打开带 `24381_145018` 的三维视图，切换至「空间计算 → 中心线净距」，打开「选中 BRAN / 管件自动计算」，定位并选中管件 `24381_145019`。
- **请求与界面断言。** `result.json` 中 `checks` 全部为 `true`：`sourceRefnoResolvedToBran`（请求落到 `24381/145018`）、`sourceModeCenterline`（`source_mode=bran_centerline`）、`surfaceTrue`（`surface=true`）、`verticalNounsFloor`（`vertical_nouns=FLOOR`）、`hasResultRows`、`hasDrawnRows`、`warnsUnappliedVerticalNouns`（警告条包含 `vertical_nouns` 与 `FLOOR`）、`hasBranClearanceDimensions`（`bran-clearance` 记录数与已标注行数相等）。
- **负向变异防漏检校验。** 临时去掉 `src/composables/useSpatialCompute.ts` 中 `fetchBranNearestClearance` 的 `surface: true` 参数后重跑，脚本因 `checks.surfaceTrue === false` 返回退出码 1；恢复 `surface: true` 后重跑恢复退出码 0。
- **证明。** 证据保存在 `tmp/verify-plant3d-web/<runId>/evidence/<序号>-centerline-clearance-auto-measure/`：`result.json`、`api.json`、`01-centerline-clearance.png`。

## Gotchas

- `verify.mjs launch` 起的本地代理进程在 Windows 同一 shell 会话结束后可能随进程树回收，建议在同一命令链中执行 `launch && doctor && verify-centerline-clearance-ui.mjs && cleanup`。
- 联调后端当前未合入 `vertical_nouns` 后端实现时，`warnsUnappliedVerticalNouns` 期望警告条提示 `FLOOR` 未生效；合入新后端并确认 `resolved_filters.vertical_nouns` 回显 `["FLOOR"]` 后需更新该项断言为无告警且楼板候选带 `vertical: true`。
- 模型树虚拟列表未滚动到目标节点时需先通过 `window.__plant3dModelTreeE2E.focusRefno('24381_145019')` 展开并聚焦再点击。
