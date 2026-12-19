# #86 任务对象补回流转步：本机走查与验收记录（2026-12-01）

> 对应 `docs/plans/2026-10-10-review-task-workflow-history-fix-plan.md` 的 T6.1（V6），并汇总 V1–V7。
> 后端修复：gen-model [PR #477](https://github.com/happyrust/gen-model/pull/477)（分支 `cursor/fix-86-task-workflow-history-816d`，`ce42df190`，基于 `refactor@3517ea519`）。
> 前端：本仓走查用 `ffe7be7c` 的构建，回归测试在 `e6d25fc8` 上跑；本轮本仓没有代码改动（T5 已在 `165c3d46` 合入）。

## 环境

- 两套本机验证实例，都是 rocksdb 档、只听 127.0.0.1：
  - 修复前：release 版 `aios-database.exe`，源码的 `src/web_service/review` 与 `refactor@3517ea519` 无差异；API 19722，SurrealDB 19709。
  - 修复后：PR 分支 `ce42df190` 的 debug 构建；API 19742，SurrealDB 19729。
- 没有用联调后端 `:8022`：修复还在未合并的分支上，联调后端多个会话共用，换它就是换版。
- 页面用 `.agents/skills/verify-plant3d-web` 的 `launch --backend <实例>` 起站，以 SJ 打开一张未退回的单，Ribbon「校审 → 批注处理」，在退回单切换器里选单 A，再点「流转历史」。

## 场景

两张退回单：A 先退回，B 后退回。之后只改 A 的描述（`PATCH /api/review/tasks/{id}`，不动流转），A 的 `updatedAt` 因此晚于 B 的退回时间。按 `/workflow` 里 return 步的时间倒序是 B、A，按 `updatedAt` 倒序是 A、B。

| 实例 | A（退回 → 改描述） | B（退回） |
| --- | --- | --- |
| 修复前 | `LOCAL-F86-3d2be633`：00:36:53 → 03:21:08 | `LOCAL-F86-e1513850`：03:21:06 |
| 修复后 | `LOCAL-F86-a403df66`：02:56:39 → 03:06:13 | `LOCAL-F86-d29de555`：03:06:11 |

## V6 结果

| 看哪里 | 修复前 | 修复后 |
| --- | --- | --- |
| 切换器顺序 | A、B，两行都是「退回于 约 12/01 03:21」 | B「退回于 12/01 03:06」、A「退回于 12/01 02:56」 |
| 选 A 后的顶栏 | 「退回自 — · 约 12/01 03:21」，时间是改描述的时间 | 「退回自 校对（JH） · 12/01 02:56」 |
| 「流转历史」时间线 | 「驳回 校对 00:36:53 操作人：JH」，和顶栏对不上 | 「驳回 校对 02:56:39 操作人：JH」，和顶栏一致 |

| | 修复前 | 修复后 |
| --- | --- | --- |
| 切换器 | ![修复前切换器](before-01-switcher.jpg) | ![修复后切换器](after-01-switcher.jpg) |
| 顶栏 | ![修复前顶栏](before-02-panel.jpg) | ![修复后顶栏](after-02-panel.jpg) |
| 流转历史 | ![修复前流转历史](before-03-history.jpg) | ![修复后流转历史](after-03-history.jpg) |

修复前那张 A 是第一次复现时建的，送审和退回在同一秒（00:36:53）。详情弹窗里「退回信息」块要求退回晚于送审（`TaskReviewDetail.vue` 的 `showReturnedPanel`），所以那张截图里没有这一块，与本次修复无关，见文末「观察」。

## V1–V5、V7

- **V1 / V2 / V3**（真服务对拍）：建单 → `POST /api/review/workflow/sync` 送审（SJ，`active`）→ 等 2 秒 → 同一接口退回（JH，`return`，退回到 SJ）→ 比 `GET /api/review/tasks/{id}` 的 `task.workflowHistory`、`GET /api/review/tasks?form_id=` 的 `workflowHistory`、`GET /api/review/tasks/{id}/workflow` 的 `history`。
  - 修复前 `LOCAL-F86-3d2be633`、`LOCAL-F86-e1513850`：`/workflow` 两步（`sj submit`、`jd return`），详情和列表都是 `[]`。
  - 修复后 `LOCAL-F86-ac95a7a3`、`LOCAL-F86-a403df66`、`LOCAL-F86-d29de555`：三处逐条相等。
  - 内部 `POST /tasks/{id}/return` 这条路由 gen-model 的 mem:// 用例 `test_task_detail_and_list_carry_the_return_step`（T4.1）覆盖。默认构建下 `/api/auth/token` 忽略 `workflow_mode`，外部流程模式拒绝内部 submit / return（见 CHANGELOG「校审 Phase B」），生产上的退回都走 `workflow/sync`。
- **V4**：一个新编制人建 100 张单（其中 20 张送审过，有流转步），对 `GET /api/review/tasks?requester_id=…&limit=100` 发 10 次请求。SurrealDB 以 `--log debug` 启动，每次 RPC 记一行 `Process RPC request … rpc.method="query"`，按请求前后的时间窗数：
  - 修复前每次 2 条（count、page），10/10；返回的 100 张单 `workflowHistory` 全空。
  - 修复后每次 3 条（count、page、流转步），10/10；20 张带流转步。
  - 不发请求、同样长度的空窗：两边都是 0 条（10/10）。
  - 多出的那条服务端耗时（同一条 RPC 的 request 到 response）中位数 11 ms、最大 28.6 ms；`EXPLAIN` 是 `Iterate Index idx_workflow_task`（`union`）加内存排序。
- **V5**：mem:// 用例 `test_task_detail_falls_back_to_actor_fields`（T4.4）。
- **V7**：
  - gen-model `cargo test --lib -- web_service::review`（默认特性含 `http_api`）：190 passed / 0 failed（基线 186，新增四条 mem:// 用例）。
  - 本仓 `npx vitest run` 双胞胎 5 套 + `reviewTaskFilters.test.ts` + `reviewApi.test.ts`：7 个文件 233 例全过（`e6d25fc8`）。
  - 本轮本仓没有代码改动，`npm run type-check` 没有重跑。

## 观察（不在 #86 范围）

后端给的步内 `timestamp` 精确到秒；`reviewTaskFilters.ts` 的 `isCanonicalReturnedTask` 在「最近一步送审不早于最近一步退回」时把单子当作已重新提交。送审和退回落在同一秒的单（只有脚本做得到），后端修复后就不再算退回单；修复前它靠 `returnReason` 算退回、时间标「约」。修复后实例上的 `LOCAL-F86-ac95a7a3` 就是这种情况，切换器里没有它。
