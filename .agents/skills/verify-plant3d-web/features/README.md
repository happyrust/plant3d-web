# plant3d-web 三维校审验证地图

这个目录是验证三维校审用户可见行为的依据。先读本页，再用对应的功能文件当配方。启动、体检、清理的命令在 [../SKILL.md](../SKILL.md)。

## Baseline preconditions

- 已执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch`，并且 `doctor` 退出码为 0。
- 后端是联调后端 `http://127.0.0.1:8022`，或者服务器 `http://123.57.182.243`。服务器只读。
- 项目是 `AvevaMarineSample`。四个身份是 `SJ`（编制，角色 `sj`）、`JH`（校对，`jd`）、`SH`（审核，`sh`）、`PZ`（批准，`pz`）。
- 测试构件是 BRAN `24381_145018`。三条净距用例用别的构件，写在各自的功能文件里。
- 联调后端的校审库可能是空的。只读配方需要一张现成的单。先跑一条写入用例，它建的单在 `cleanup` 之前都可以用。服务器上有历史测试单，用 `forms` 列出。
- 不要驱动不是本轮启动的站点。

## Driving conventions

- 每条命令照字面执行。引号里的文字和参数不要改。
- 每条配方从 `doctor` 通过的状态开始。
- `<…>` 是要替换的值。`<FORM-编号>` 来自 `forms` 的输出，或者写入用例输出里的 `form=FORM-…`。
- 写入用例只对联调后端执行。
- 写入用例一条一条跑。并行没有试过。
- 做完执行 `cleanup`。它不删证据。

## Proof and skip reporting

- 既记录用户动作，也记录动作之后的状态。
- 只读配方的证据是 `result.json`、`api.json` 和截图。`result.json` 里的 `checks` 全为 `true` 才算通过。
- 写入用例的证据是 `<时间戳>-report.json`、逐步截图和 `stdout.log`。汇总行写着「N/N 步通过」才算通过。
- 写入要有第二个视角的读回。写入用例每一步之后都用 `workflow/sync` 的 `query`、批注状态或流转历史读回。
- 补测用例的证据是 `result.json`、逐步截图和 `stdout.log`。汇总行的 NOT VERIFIED 和 INCONCLUSIVE 都是 0 才算通过。
- 每份证据连同 `runId`、功能编号和所走的入口一起报告。
- 走不到的入口，报告尝试过的命令和缺的前提。
- 没走的入口不要算作通过别的入口验证过。

## Feature entry contract

每个功能文件以一个 H1 标题和一段用户可见行为的描述开头，然后是四个 H2，顺序固定：

1. `Sub-features` 列出短编号，每个编号一行。
2. `How to get to it (user POV)` 列出用户的每个入口。
3. `Driving it with verify.mjs` 以 `Preconditions:` 开头，用带标签的条目把用户动作、确切命令和可观察的结果配成对。
4. `Gotchas` 列出会浪费或作废一次验证的坑。

地图里不写实现细节。只写用户路径、稳定句柄、需要的状态、命令和可观察的证明。

## Features

- [按角色落地](./embed-role-landing.md) 覆盖从 PMS 打开一张单时，不同角色、不同单据状态落到哪个面板。含坏链接和轮询刷新。
- [发起与保存编校审单](./initiate-review-form.md) 覆盖设计建单、重开后修改、送审后不能再改。
- [加证据并确认当前数据](./annotate-and-confirm.md) 覆盖校对加批注和测量、确认后进入确认记录、待处理批注拦住流程。
- [设计处理退回的批注](./designer-annotation-handling.md) 覆盖退回、标「已修改」、重提、校对同意，以及批注单停在本单上。
- [流程流转](./workflow-moves.md) 覆盖外部流程模式下的送审、同意、驳回、批准，以及终态重开。
- [附件类型与上限](./attachment-types-and-limits.md) 覆盖 DWG、DXF、Excel、图片上传，一张单 10 个文件和单个文件 50 MB 的上限。
- [批注种类、测量证据与批注表格](./annotation-kinds-and-evidence.md) 覆盖在模型上点选建文字、矩形批注，点标高、高差、角度证据，表格的错误类型、筛选与导出 CSV。
- [评论往复与清空确认记录](./comments-and-record-clear.md) 覆盖评论回复，重开后的编辑和删除，清空本人在当前节点的确认记录。
- [云线截图与未关联元素的历史批注](./cloud-screenshot-and-unbound.md) 覆盖在模型上点选画云线、重拍、自动截图失败与补拍，以及设计人员查看未关联元素的历史批注。
- [批准节点确认与单据软删](./approver-confirm-and-soft-delete.md) 覆盖批准人员在批准节点加批注并确认，以及软删接口。
- [关联的元素在模型里找不到时的提示](./binding-lost-hint.md) 覆盖关联元素找不到时详情和表格的提示，以及点「定位到模型」不误选。
- [管间净距的去重、显隐与随记录保存](./pipe-distance-dedupe-and-persistence.md) 覆盖「管道距离」面板的管对检测和周边检测，反向、多次、跨次去重，周边查找接口，隐藏，确认后换会话重开。
- [「构件→墙净距」的结果随记录保存](./component-to-wall-clearance.md) 覆盖选中构件再点墙得到外表面净距，确认后换会话重开。
- [本机净距与云端不一致、本机备份](./clearance-conflict-and-local-backup.md) 覆盖不一致时的对照表、备份本机并恢复云端、下载本机备份、撤销、备份空间不足、保留本机。

## 各层自动化在哪

改校审代码时按这个顺序跑。前三层不需要后端。草稿隔离 e2e 要带 `--config=playwright.novideo.config.ts`。缺省配置会录像，这台 Windows 机器上录像收尾卡到超时，5 条用例全部被判失败。

| 层 | 命令 | 覆盖 | 需要 |
|---|---|---|---|
| 单元 | `npx vitest run src/components/review src/composables/useReview src/api/reviewApi` | 面板、状态库、接口封装的逻辑。后端全是替身 | 无 |
| 双胞胎面板 | `AGENTS.md`「提交与 Pull Request 规范」里列的 5 个文件 | 改 `ReviewPanel.vue` 或 `DesignerCommentHandlingPanel.vue` 时必跑的回归守护 | 无 |
| 草稿隔离 e2e | `npx @playwright/test test e2e/review-u0-task-isolation.spec.ts --config=playwright.novideo.config.ts` | 本机草稿按任务、用户、轮次隔离 | 端口 3101 空闲，本机 Chrome |
| 活体旅程 | 本技能的 `drive landing` 与 `drive acceptance` | 嵌入页落地、建单、证据、流转、批注处理 | 后端 |
| 真实 PMS 链路 | `npx tsx scripts/pms-chrome-devtools-flow.ts`，环境变量见 `docs/verification/pms-3d-review-integration-e2e.md` | 从 PMS 登录到校核的整条链路 | `PMS_E2E_PASSWORD`、`PMS_EMBEDDED_SITE_SUBSTRING` |

## 还没有入图的功能

这些功能有现成的脚本或用例，但还没有按上面的格式写成功能文件，也没有在本技能下驱动过。

- Word、PDF 预览：`scripts/verify-review-word-preview.mjs`、`scripts/verify-pms-simulator-doc-preview.mjs`。附件的类型与上限已经入图，预览还没有。
- 「空间计算 → 中心线净距」的候选随确认记录保存。报告里 11 月 30 日在服务器上执行过，没有写成配方。
- 管间净距的「3 组典型管道与 ISO」「专业 10 mm 对照」和外径缺失时的提示。要真实样例和专业人员。
- 服务重启后的数据保留。本技能不重启后端，要在能重启的环境里另做。
- 仿 PMS 调试页 `pms-review-simulator.html`：`scripts/pms-simulator-bootstrap.ts`。
- 内部流程模式下的任务列表与提交、驳回按钮。前端构建缺省是外部流程模式，这些入口在页面上不出现。

## 实跑记录

2026-11-29，前端提交 `a0f47b64`，Windows，本机 Chrome 156。证据在跑这两轮的那台机器的 `tmp/verify-plant3d-web/<runId>/evidence/` 下，不入库。

第一轮 `20261129-120518-6bcb`，联调后端 0.1.56，校审库起始为空：

| 配方 | 结果 |
|---|---|
| `drive acceptance tc1` | 20/20 步通过 |
| `drive acceptance tc2` | 33/33 步通过 |
| `drive acceptance resave` | 23/23 步通过 |
| 校审工作台（JH） | 通过 |
| 已批准的单（PZ） | 通过 |
| 重开后是干净的（JH） | 通过 |
| 批注单停在本单上，从 Ribbon 进（SJ） | 通过 |
| 坏链接（JH） | 通过 |
| 轮询刷新（JH，40 秒内 3 次） | 通过 |
| 批注单停在本单上，从浮层进（SJ） | 未通过：钩子注入的批注没有构件绑定，页面上没有浮层。改在服务器的单上跑 |
| `cleanup` | 4 张测试单软删除，后端回到 0 张单，证据 12 个目录保留 |

第二轮 `20261129-122826-0ff7`，服务器 0.1.44，只读：

| 配方 | 单据 | 结果 |
|---|---|---|
| 已保存的单（SJ） | `FORM-9BFD56B32A40` | 通过 |
| 退回的单（SJ） | `FORM-A8E072CC9AF4` | 通过 |
| 批注单停在本单上，从浮层进（SJ） | `FORM-CB658BB5921A` | 通过 |
| 校审工作台加轮询（JH） | `FORM-2E20E443DFCD` | 通过 |
| 不带 `--allow-writes` 执行 `drive acceptance tc1` | 无 | 按预期拒绝，退出码 2 |

同一天在同一个检出上跑的前三层：

| 层 | 结果 |
|---|---|
| 单元 | 57 个文件，667 条通过 |
| 双胞胎面板 | 5 个文件，145 条通过 |
| 草稿隔离 e2e | 5 条通过。其中一条原先对相机坐标做逐位相等比较，末位浮点抖动使它必红，已改成按 1e-6 比较 |

真实 PMS 链路和「还没有入图的功能」里的各项没有跑过。

2026-12-01，主干 `e6d25fc8`（0.2.13），Windows，本机 Chrome 156。补测轮 `20261201-110603-a5a3`，联调后端 0.1.56。验收基线的后端是 0.1.57，换版后要用同样的命令重跑。证据在跑这一轮的那台机器的 `tmp/verify-plant3d-web/20261201-110603-a5a3/evidence/` 下，不入库。

| 配方 | 结果 | 证据目录 |
|---|---|---|
| `drive supplement attachments` | 5 项全部 VERIFIED | `12-supplement-attachments` |
| `drive supplement annotations` | 13 项里 11 项 VERIFIED，B6、B12 为 NOT VERIFIED | `13-supplement-annotations` |
| `drive supplement comments` | 5 项里 4 项 VERIFIED，C4 为 NOT VERIFIED | `14-supplement-comments` |
| `drive supplement approver` | 3 项全部 VERIFIED | `15-supplement-approver` |
| `drive supplement softdelete` | 2 项全部 VERIFIED | `16-supplement-softdelete` |
| `drive supplement cloud` | 5 项全部 VERIFIED | `17-supplement-cloud` |

不通过的三项是两个产品问题，现象写在对应功能文件的 Gotchas 里：点标高和高差证据不出现在批注详情的「测量证据」里（#228）；重开后编辑评论，页面不显示新内容（#229）。另外打开校审页时有 7 个网格文件和 `model-display.config.json` 的请求返回 404，模型照常显示，原因没有查。

把这两个问题的修复（#231、#232）在本地合到主干上之后，六条用例 33 项全部 VERIFIED，轮次 `20261201-121203-75e8`。

同一天还在 r13 发布包的前端源码 `9419b8a3`（分支 `cursor/r13-frontend-source-a3de`，不含 #211）上跑过，轮次 `20261201-093803-5575`：33 项里 29 项 VERIFIED。除上面三项外，B13 在 7 次运行中有 5 次不通过，原因写在批注那个功能文件的 Gotchas 里；主干上 3 次运行 B13 都通过。把 `ad221181` 和两个修复的提交挑到 `9419b8a3` 上之后，六条用例 33 项全部 VERIFIED，轮次 `20261201-122618-6fa6`。

2026-12-01，主干 `cda7bf4f`（含上面两个修复），Windows，本机 Chrome 156。补测轮 `20261201-130029-a967`，联调后端 0.1.56。后加的四条用例：

| 配方 | 结果 | 证据目录 |
|---|---|---|
| `drive supplement pipedistance` | 10 项全部 VERIFIED | `11-supplement-pipedistance` |
| `drive supplement walldistance` | 3 项全部 VERIFIED，连跑 3 遍都是 | `17-supplement-walldistance` |
| `drive supplement clearancebackup` | 7 项里 6 项 VERIFIED，K6 为 NOT VERIFIED | `13-supplement-clearancebackup` |
| `drive supplement bindinglost` | 3 项全部 VERIFIED | `19-supplement-bindinglost` |

K6 是产品的问题（#234）：备份空间不足时页面显示的是浏览器的英文报错。另有三处记在功能文件的 Gotchas 里，没有判为问题：「管道距离」的「点击选」点到管件时没有反应；重开后恢复的净距一律标成「模型已变更，结果已过期」；确认后周边检测的分组卡片不再显示。
