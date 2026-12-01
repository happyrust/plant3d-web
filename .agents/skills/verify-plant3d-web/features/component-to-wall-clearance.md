# 「构件→墙净距」的结果随记录保存

校审人员选中一个构件，再点一堵墙，得到构件到墙外表面的净距。确认当前数据后，这条净距随确认记录保存，换一台电脑打开还在。

## Sub-features

- `wall-pick` 选中构件、点命令、点墙、回车，得到外表面净距。
- `wall-save` 确认后这条净距进确认记录。
- `wall-reopen` 换浏览器会话重开，这条净距恢复。

## How to get to it (user POV)

- 在三维里点一个构件把它选中，点功能区「测量 → 构件→墙净距」。页面提示「源构件 …：请点选一堵墙，Enter 确认、Esc 取消」。在墙上点一下，按 Enter。
- 结果以提示的形式出现，三维里画出两个最近点和尺寸。
- 三维视图上的「待保存证据」卡片里点「确认完成」。
- 功能区「空间计算 → 空间查询」打开的面板里有「已保存的构件净距」。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端，样例工程里弯头 `24384_22582` 和墙 `24381_1776` 的模型已生成。
- 用例会建一张含这两个构件的单并写确认记录，命令必须带 `--allow-writes`。

- **整条跑。** 执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive supplement walldistance --allow-writes`。输出里 H1 到 H3 都是 VERIFIED，退出码 0。本机约 1 分钟。
- **H1 拾取并计算。** 校对点弯头，点「构件→墙净距」，页面提示点选一堵墙。在离弯头最近的墙板上点一下，拾取到墙 `24381_1776`，按 Enter。提示「外表面净距 269.5 mm（墙面外侧），垂直于墙面」。页面发出的 `GET /api/v1/spatial/surface-clearance` 返回 200，距离 269.55 mm。
- **H2 随记录保存。** 点「确认完成」。`POST /api/review/records` 返回 200。读回的记录里 `clearanceSnapshot.component.records` 有 1 条，类型是 `component-to-wall`，269.5 mm，两端是弯头和墙。
- **H3 重开恢复。** 换浏览器会话重开，点「空间计算 → 空间查询」。「已保存的构件净距」里有 `24384_22582 → 24381_1776`，270 mm。
- **证明。** 证据在 `<序号>-supplement-walldistance/`：`result.json`、`stdout.log`、`records-by-task.json` 和三张截图。

## Gotchas

- 墙 `24381_1776` 是一道弧形墙，整面墙的包围盒中心是空的，点那里什么都拾取不到。脚本按到弯头的距离给墙板排序，从最近的开始点，直到拾取到墙。
- 结果的提示几秒后消失。脚本在按 Enter 之前就开始等这句提示。
- 重开后这一条标着「模型已变更，结果已过期（模型未核实，待重算）」，带「重算」按钮。模型并没有变。
- 这张单的校审构件是弯头和墙两个，不是缺省的测试管道分支。
