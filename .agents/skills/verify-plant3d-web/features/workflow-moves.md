# 流程流转

一张单沿「编制 → 校对 → 审核 → 批准」走。部署出去的前端按外部流程模式运行。送审、同意、驳回由 PMS 发起，PMS 先预验证再同步。嵌入页只显示当前节点和状态，不提供提交和驳回按钮。批准之后单据进入终态，重开只能查看。

## Sub-features

- `flow-forward` 送审后依次同意，单据从编制走到批准并变为已批准。
- `flow-return` 校对驳回，单据回到编制节点，流转历史里有一条退回。
- `flow-page-state` 每个节点的处理人打开单据，页面显示「外部流程模式」、当前节点和当前状态。
- `flow-history` 流转历史按顺序记录每一步的节点、动作和操作人。
- `flow-approved-reopen` 已批准的单重开，页面显示已通过。

## How to get to it (user POV)

- 在 PMS 的三维校审单上点送审、同意或驳回。PMS 后端先调 `POST /api/review/workflow/verify` 预验证，通过后调 `POST /api/review/workflow/sync` 写入，动作分别是 `active`、`agree`、`return`。
- 各节点处理人从 PMS 打开单据，在嵌入页里查看流程状态。
- 设计人员在「批注处理」面板点「流转回校对」。页面通知 PMS 继续流转，自己不写流程。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 写入用例模拟的是 PMS 后端那一跳，不经过真实的 PMS。命令必须带 `--allow-writes`。

- **正向走到批准。** 模拟 PMS 送审，校对、审核、批准依次同意。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc1 --allow-writes`。步骤「模拟 PMS SyncRevInfo → sync active：submitted / jd」「JH sync agree：in_review / sh」「SH sync agree：/ pz」「PZ sync agree：approved / approved」通过。
- **各节点的页面状态。** 同一条用例里，审核和批准各打开一次单据。步骤「SH 复核页面（05-sh-view）」和「PZ 复核页面（06-pz-view）」通过，报告里它们的 `node` 分别是「当前节点：审核」和「当前节点：批准」，`external` 为 `true`。
- **驳回。** 校对带着待处理批注驳回。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc2 --allow-writes`。步骤「JH sync return：current_node=sj」和「history 含 jd return」通过。
- **流转历史。** 两条用例的最后一步读回历史。tc1 的步骤「workflow history：sj submit → jd approve → sh approve → pz approve」通过。tc2 的步骤「history 6 条：sj submit → jd return → sj submit(重提) → jd approve → sh approve → pz approve」通过。
- **终态重开。** 批准后再打开。tc1 的步骤「PZ 复核页面（07-pz-approved-reopen）」通过，报告里 `status` 是「当前状态：已通过」。用例跑完后也可以用只读命令复查：`node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user PZ --expect-testid reviewer-landing-workspace --expect-text 已通过`。
- **证明。** 证据在 `<序号>-acceptance-tc1/` 和 `<序号>-acceptance-tc2/`。`<时间戳>-report.json` 的每个 `sync` 步骤都带后端应答里的 `form_status`、`task_status`、`current_node`。

## Gotchas

- 这些配方证明的是模型中心这一侧。接口按 PMS 的调用顺序工作，页面跟着显示。PMS 自己的界面和它是否真的这样调用，不在这里。真实链路的入口是 `npx tsx scripts/pms-chrome-devtools-flow.ts`，需要 `PMS_E2E_PASSWORD`，做法见 `docs/verification/pms-3d-review-integration-e2e.md`。
- 外部流程模式是前端构建的缺省。只有构建时设了 `VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE` 才会出现内部的提交、驳回按钮。
- `workflow/verify` 被拦时 HTTP 仍是 200，要看应答里的 `data.passed`。
- 验收脚本的预验证和同步都带 `next_step`（下一个处理人）。批准这最后一步不带。
- 单据状态和任务状态是两个字段。送审后单据是 `active`，任务是 `submitted`。审核、批准阶段任务是 `in_review`。终态两者都是 `approved`。
