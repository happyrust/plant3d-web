# 批准节点确认与单据软删

两件落在流程末端的事。批准人员在批准节点也能加批注并确认，确认记录记在批准节点和批准人名下。平台不再需要一张单时，调软删接口把它删掉，之后查询显示已删除，页面上不再展示它。

## Sub-features

- `approver-confirm` 批准人员在批准节点加一条批注并确认，确认记录的节点是批准、操作人是批准人。
- `approver-status-settles` 确认后状态条显示已确认，不再提示有未确认修改。
- `approver-reopen` 批准人员换浏览器会话重开，批注还在。
- `form-soft-delete` 软删接口删掉一张单，查询显示已删除，任务列表里查不到。
- `form-deleted-landing` 软删后打开嵌入页，页面不再展示这张单。

## How to get to it (user POV)

- 单据流转到批准节点后，批准人员从 PMS 打开，落到校审工作台，用录入工具条加批注，点「确认完成」。
- 软删没有页面入口。它是平台侧调用的服务间接口 `POST /api/review/delete`。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 两条用例都会建单并写数据，命令必须带 `--allow-writes`。

- **批准节点确认。** 执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive supplement approver --allow-writes`。脚本用接口把单据推到批准节点，批准人员打开后在模型上点选建一条文字批注，点「确认完成」。D1：`POST /api/review/records` 返回 200，读回的确认记录 `currentNode` 是 `pz`、`operatorId` 是 `PZ`。D2：确认 6 秒后状态条是「已确认到修订 1」，没有「有未确认修改」。D3：换会话重开，表格 1 行，状态条不提示未确认修改。本机约 1 分钟。
- **软删。** 执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive supplement softdelete --allow-writes`。E1：带错误令牌调 `POST /api/review/delete` 返回 401；带正确令牌返回 200，`results` 里这张单 `success` 为真；之后 `workflow/sync` 的 `query` 返回 `form_status` 为 `deleted`，`GET /api/review/tasks` 按单号查不到任务。E2：用校对身份打开嵌入页，页面上没有这张单的包名。本机约 30 秒。
- **证明。** 证据在 `<序号>-supplement-approver/` 和 `<序号>-supplement-softdelete/`，各有 `result.json`、`stdout.log` 和截图。

## Gotchas

- 批准人员确认后的头一两秒，状态条会短暂显示「未落库」「有未确认修改」，随后变成「已确认到修订 1」。D2 等 6 秒再读，就是为了越过这一段。
- 软删后打开嵌入页，校审工作台的外壳还在，只是没有任务内容，并提示尚未找到对应任务。页面没有明说「已删除」。
- 软删用例建的单已经删了，这一轮 `cleanup` 再删它时会得到一条失败记录，`cleanup` 的退出码变成 1。这是预期的。
- 把单据推到批准节点走的是接口，只是准备数据。流转的验证见 [流程流转](./workflow-moves.md)。
