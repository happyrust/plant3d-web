# 设计处理退回的批注

校对在单上留了批注并把单退回之后，设计人员逐条处理，把每条标成「已修改」或「不需解决」并写说明。全部处理完才能重新送审。校对再逐条「同意」或「驳回」。设计人员随时可以打开批注单查看，看到的必须是当前这张单的批注。

## Sub-features

- `handling-returned-view` 设计打开退回的单，看到退回原因和批注表格。
- `handling-fixed` 设计把一条批注标为「已修改」，批注状态进入第 2 轮的「已修改 / 待确认」。
- `handling-resubmit-gate` 还有待处理批注时重新送审被拦住，处理完之后放行。
- `handling-reviewer-agree` 校对对已修改的批注点「同意」，状态变为「已修改 / 已同意」。
- `handling-sheet-stays` 设计打开一张不在退回状态的单，点「打开批注单」，批注处理面板显示的是这张单，不是名下别的退回单。

## How to get to it (user POV)

- 设计人员从 PMS 打开被退回的单。嵌入页落在校审面板的只读处理模式，批注表格直接可见。
- 在批注表格里点某一行操作列的「详情」图标，展开行内卡片，在卡片里选「已修改」或「不需解决」，填说明，点「提交处理结果」。
- 三维视图浮层上的「打开批注单」按钮，打开「批注处理」面板。
- Ribbon 的「校审 → 批注处理」。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 前四条配方来自同一条写入用例，命令必须带 `--allow-writes`。

- **退回后看到批注。** 校对退回，设计重开。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc2 --allow-writes`。步骤「JH sync return：current_node=sj」「SJ 嵌入页加载」「SJ 看到批注表格」通过，表格统计是「共 1 条」。
- **标为已修改。** 设计展开批注行，点「已修改」，填说明，点「提交处理结果」。同一条用例里，步骤「SJ 打开批注详情，看到可用的「已修改」按钮」和「SJ 点击「提交处理结果」→ POST annotation-states/apply」通过。读回步骤「annotation-states：round2 fixed/pending」通过。
- **重新送审的闸门。** 处理之前和之后各预验证一次。步骤「SJ 带「待处理」批注 verify active（重提）→ 应被拦」和「SJ 处理完批注后 verify active → 通过」通过。
- **校对同意。** 校对重开，展开同一行，点「同意」，点「提交确认结果」。步骤「JH 打开批注详情，看到可用的「同意」按钮」和「JH 点击「提交确认结果」→ POST annotation-states/apply」通过。读回步骤「annotation-states：round2 fixed/agreed」通过。
- **批注单停在本单上，从 Ribbon 进。** 用例跑完后，以设计身份重开那张已批准的单，点 Ribbon 的「校审 → 批注处理」。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user SJ --open-ribbon panel.resubmissionTasks --expect-testid designer-task-bar --expect-text <包名> --expect-rows 1`。退出码 0，`checks` 里 `ribbonCommandClicked` 为 `true`。截图 `02-panel.png` 上面板标题是这张单的包名，状态是「已通过」。`<FORM-编号>` 用 tc2 输出里的 `form=FORM-…`，`<包名>` 是同一行日志里的 `ACCEPT-<时间戳>-TC2`。
- **批注单停在本单上，从浮层进。** 这张单的批注要绑定在模型构件上，三维视图里才有「打开批注单」浮层。用例里钩子注入的批注没有这种绑定。在有这种单的后端上执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user SJ --open-sheet --expect-testid designer-task-bar --expect-text <包名> --expect-rows <这张单的批注条数>`。退出码 0，`checks` 里 `sheetOpened` 为 `true`。
- **证明。** 写入步骤的证据在 `<序号>-acceptance-tc2/`。截图 `…-sj-fixed-b-before-submit.png` 是提交处理结果之前，`…-sj-fixed-c-after-submit.png` 是之后。只读步骤的证据在 `<序号>-landing-SJ-<FORM-编号>-panel.resubmissionTasks/` 或 `<序号>-landing-SJ-<FORM-编号>-sheet/`。

## Gotchas

- 直接点批注行不会展开。标题单元格是按钮，会吃掉点击。要点操作列的「详情」图标，`data-testid` 以 `annotation-table-comment-` 开头。
- 设计处理退回单时落在校审面板，动作按钮在行内卡片的时间线输入区里。备注框是 `review-action-note`，提交按钮是 `review-action-submit`。
- 「不需解决」和「驳回」必须填说明，「已修改」和「同意」可以不填。
- 批注状态带轮次。退回一次轮次加一。读回时看的是 `r<轮次> <处理状态>/<决定状态>`。
- 名下另有退回单的设计人员，在 2026-11-29 之前的线上包（`f2962e59`）里点「打开批注单」会被带到另一张退回单上。那是缺陷，修复在提交 `a0f47b64`。「批注单停在本单上」这两条配方只有在名下另有退回单时才分得出修没修。联调后端的校审库是空的时候分不出，要在有退回单的后端上跑。
- 已批准的单显示在「批注处理」面板里时，「流转回校对」按钮可点。这一点在 2026-11-29 提给了负责人，尚未定论。验证时不要点它。
