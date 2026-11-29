# 发起与保存编校审单

设计人员在发起面板里选构件、填数据包名称，把编校审单保存到后端。保存后还没送审时可以重开修改，修改落在同一张单上。送审之后不能再改，页面要把后端的拒绝原因原样显示出来。

## Sub-features

- `initiate-open` 新单从「校审 → 发起编校审」打开发起面板。
- `initiate-create` 加入构件、填包名、点提交，后端出现一张停在编制节点的草稿单。
- `initiate-resave` 重开已保存的单，加一个构件后点「保存修改」，仍是同一张单，流转历史多一条 `resave`。
- `initiate-locked` 送审之后再保存，页面显示「单据已送审…不可修改」，单据内容不变。

## How to get to it (user POV)

- 在 PMS 里新增一张三维校审单，进入嵌入页后点 Ribbon 的「校审」页签，再点「发起编校审」。
- 在 PMS 里重开一张已保存、还没送审的单。嵌入页直接落在发起面板上。
- 独立打开应用时，同样从 Ribbon 的「校审 → 发起编校审」进入。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 这些配方会建单，命令必须带 `--allow-writes`。

- **打开面板并建单。** 设计打开新单，加入构件 `24381_145018`，填包名 `ACCEPT-<时间戳>-TC1`，点提交。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc1 --allow-writes`。步骤「SJ 嵌入页出现发起编校审面板」「构件列表出现 BRAN」「SJ 点击「创建编校审数据」成功」通过。紧接着的读回步骤「query：建单后 draft / sj」通过，说明后端上这张单停在编制节点。
- **二次保存。** 设计重开这张单，加入第二个构件 `24384_24935`，点「保存修改」。执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance resave --allow-writes`。步骤「按钮是「保存修改」，二次保存成功且仍是同一个 task」通过。读回步骤「GET /api/review/tasks/{id}：两个构件都在」和「workflow history 恰好一条 resave」通过。
- **送审后锁定。** 同一条用例接着模拟 PMS 送审，再让设计重开并保存。步骤「送审后再保存：页面显示后端 409 原文」通过。读回步骤「被拒后任务构件不变、历史没多 resave」通过。
- **证明。** 证据在 `tmp/verify-plant3d-web/<runId>/evidence/<序号>-acceptance-tc1/` 和 `<序号>-acceptance-resave/`。`<时间戳>-report.json` 里每一步都有 `ok` 和读回的数据。截图 `…-01-sj-initiate-form.png` 是提交前的表单，`…-02-sj-initiated.png` 是提交后的页面。

## Gotchas

- 构件是用页面上的自动化钩子 `addMockComponent` 加进去的，没有在三维模型上点选。这条证据不证明拾取。
- 用例的第一步会停 60 秒。新单不会自动弹出发起面板，脚本先等满 60 秒，再从 Ribbon 打开。这不是卡死。
- 外部流程模式下发起面板没有校核人、批准人下拉框。日志里的「无校核/批准下拉（外部流程模式）」是正常的。
- 提交按钮没有 `data-testid`，脚本用的是 `[data-guide="submit-btn"]`。
- 二次保存发的仍是 `POST /api/review/tasks`。后端按 `form_id` 认出已有的单并更新，不会建第二张。
