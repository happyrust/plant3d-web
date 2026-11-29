# 按角色落地

用户在 PMS 里打开一张三维校审单，浏览器进入嵌入页。页面按 token 里的角色和单据当前的状态，把用户带到对应的面板。设计看到发起面板或批注，校对、审核、批准看到校审工作台。链接坏了要明确报错，页面开着的时候要自己刷新。

## Sub-features

- `landing-reviewer` 校对、审核、批准打开单据，落到校审工作台。
- `landing-designer-new` 设计打开一张还没建任务的新单，只有三维视图，从「校审 → 发起编校审」打开发起面板。
- `landing-designer-draft` 设计重开已保存、还没送审的单，自动落到发起面板，并提示正在修改已保存的单。
- `landing-designer-returned` 设计打开被退回的单，看到退回原因和这张单的批注表格。
- `landing-approved` 已批准的单重开，显示已通过，页面不改后端数据。
- `landing-bad-token` token 无效时显示校验失败的提示条。
- `landing-live-refresh` 页面开着时每 15 秒重新拉一次任务。

## How to get to it (user POV)

- 在 PMS 的「设计交付 → 三维校审单」里新增或双击一张单。PMS 打开 `/review/3d-view?form_id=<FORM-编号>&user_token=<token>&output_project=AvevaMarineSample`。
- 在 PMS 的「待审批事项」里点一条三维校审消息。打开的是同一个地址，身份是处理人。
- 直接在浏览器里访问上面的地址。`drive landing` 走的就是这条。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0。
- 后端上有处于所需状态的单。联调后端上先跑 `drive acceptance tc2 --allow-writes`，它输出的 `form=FORM-…` 是一张已批准、带 1 条批注的单。服务器上用 `forms` 找。

- **校审工作台。** 以校对身份打开一张单。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user JH --expect-testid reviewer-landing-workspace --expect-text 外部流程模式`。退出码 0，`checks` 里 `testid:reviewer-landing-workspace` 为 `true`，截图上右侧是「校审」面板和「当前节点」。把 `JH` 换成 `SH`、`PZ` 结果相同。
- **新单。** 设计打开新单后从 Ribbon 打开发起面板。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc1 --allow-writes`。步骤「SJ 嵌入页出现发起编校审面板」通过，报告里它的落点是 `[data-testid="designer-landing-workspace"]`。
- **已保存的单。** 设计重开还没送审的单。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance resave --allow-writes`。步骤「SJ 重开已保存草稿，嵌入页自动落到发起面板」和「面板标题「修改已保存的编校审单」+ 黄条提示」通过。后端上已有这种单时改用只读命令：`node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user SJ --expect-testid designer-landing-workspace --expect-testid initiate-review-editing-saved-task --expect-text 修改已保存的编校审单`。
- **退回的单。** 设计打开被校对退回的单。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc2 --allow-writes`。步骤「SJ 看到批注表格」通过，日志里有「页面显示 打回原因」。后端上已有这种单时改用只读命令：`node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user SJ --expect-testid reviewer-landing-workspace --expect-testid external-sj-existing-annotations-only --expect-text 打回原因 --expect-rows 1`。`--expect-rows` 填这张单的批注条数。
- **已批准的单。** 批准之后重开。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user PZ --expect-testid reviewer-landing-workspace --expect-text 已通过`。退出码 0，`checks` 里 `backendUnchanged` 为 `true`。
- **坏链接。** 用改坏的 token 打开。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user JH --bad-token --expect-testid embed-session-error --expect-text 嵌入链接校验失败`。退出码 0，截图顶部有红色提示条，没有校审面板。
- **轮询刷新。** 以校对身份打开一张单，停留 40 秒。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user JH --expect-testid reviewer-landing-workspace --poll-ms 40000 --expect-polls 2`。退出码 0。`result.json` 的 `polling.taskGets` 里至少两条 `:200`，相隔约 15 秒。
- **证明。** 每条只读命令的证据在 `tmp/verify-plant3d-web/<runId>/evidence/<序号>-landing-<身份>-<FORM-编号>/`：`result.json`、`api.json`、`01-landing.png`。

## Gotchas

- 设计打开新单或已送审的单，落点是三维视图，不会自动弹出发起面板。只有重开已保存、还没送审的单才自动落到发起面板。
- 设计打开退回的单，落到的是校审面板的只读处理模式，不是「批注处理」面板。判断依据是 `external-sj-existing-annotations-only`。
- 「共 N 条」只数已经确认落库的批注。本机草稿不计入。
- 轮询只在校审面板或批注处理面板挂着、页面可见时进行。无头浏览器里页面算可见。已批准的单照样轮询。
- 设计打开已送审或已批准的单时只有三维视图，没有挂面板，所以不会轮询任务。`--expect-polls` 要配校对、审核、批准的身份。
