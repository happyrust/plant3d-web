# 加证据并确认当前数据

校对、审核、批准人员在三维视图里加批注和测量。这些先是本机草稿，只存在这台电脑的浏览器里。点「确认当前数据」后，它们作为确认记录保存到后端，别人打开这张单才看得到。还有待处理批注时，流程不能往下走。

## Sub-features

- `evidence-draft` 加一条批注或测量，页面显示本机有草稿、尚未落库。
- `evidence-confirm` 点「确认当前数据」，后端多一条确认记录，页面显示已保存。
- `evidence-gate` 带着待处理批注时，同意被拦住，批注详情里的「同意」按钮不可用。
- `evidence-reopen-clean` 已确认的单重新打开，显示已保存，不提示有未确认修改。

## How to get to it (user POV)

- 校对、审核、批准人员从 PMS 打开单据，落到校审工作台。用工作台里的批注、测量入口，或 Ribbon 的「批注」「测量」页签添加。
- 点校审面板里的「确认当前数据」。
- 点三维视图上「待保存证据」浮卡里的「确认完成」。
- 设计人员处理退回单时，在「批注处理」面板底部也有「确认当前数据」。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 前三条配方会建单并写确认记录，命令必须带 `--allow-writes`。

- **加测量并确认。** 校对打开送审后的单，加 1 条距离测量，确认当前数据。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc1 --allow-writes`。步骤「JH 添加 1 条距离测量（草稿态，作为证据）」和「JH「确认当前数据」→ POST /api/review/records 200，确认记录 1」通过。读回步骤「query：records=1（测量证据已落库）」通过。
- **加批注并确认。** 校对加 1 条文字批注和 1 条测量，确认当前数据。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc2 --allow-writes`。步骤「JH 添加 1 条文字批注 + 1 条距离测量（草稿态）」和「JH「确认当前数据」→ POST /api/review/records 200，确认记录 1」通过。读回步骤「annotation-states：round1 open/pending」通过，说明后端给这条批注建了处理状态。
- **待处理批注拦住流程。** 同一条用例接着让校对直接同意。步骤「JH 带「待处理」批注 verify agree → 应被拦（要求先驳回）」和「JH 在设计侧未处理前「同意」应不可用」通过。
- **重开后是干净的。** 用例跑完后，以校对身份重开那张已批准的单。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user JH --expect-testid reviewer-landing-workspace --expect-text 已保存 --reject-text 有未确认修改 --reject-text 确认完成`。退出码 0。`<FORM-编号>` 用 tc2 输出里的 `form=FORM-…`。
- **证明。** 写入步骤的证据在 `<序号>-acceptance-tc1/` 和 `<序号>-acceptance-tc2/` 的 `<时间戳>-report.json`，其中 `postBody` 是后端对 `POST /api/review/records` 的应答。截图 `…-03-jh-draft.png` 是草稿态，`…-04-jh-confirmed.png` 是确认之后。只读步骤的证据在 `<序号>-landing-JH-<FORM-编号>/`。

## Gotchas

- 批注和测量草稿是用自动化钩子 `addMockAnnotation`、`addMockMeasurement` 注入的，没有在模型上点选。确认走的是钩子 `confirmData`，它调用的是「确认当前数据」按钮背后的同一个函数。
- 页面刚出现就注入草稿，会被随后的任务作用域切换清掉，页面显示「本机 无草稿」，确认也不会发请求。脚本先等加载提示消失和网络空闲。
- 后端的确认记录按「单据 + 节点 + 操作者」一槽一条，每次确认是整槽替换。前端每次提交的是当前完整草稿，不是增量。
- 「待保存证据」浮卡常驻。没有未保存内容时它的按钮显示「已保存」，不是「确认完成」。
- 2026-11-29 之前的线上包（`f2962e59`）重开已确认的单会显示「有未确认修改」。那是缺陷，修复在提交 `c6e68cd3`。在没有这个修复的检出上，「重开后是干净的」这条配方会失败。
