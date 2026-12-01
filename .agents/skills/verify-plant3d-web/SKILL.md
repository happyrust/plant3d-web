---
name: verify-plant3d-web
description: 启动当前检出的 plant3d-web，在真实浏览器里按用户路径驱动三维校审（3D review），并留下证据。改了校审相关代码、要验收或证明某个校审功能可用、部署前端之前使用。Launch, doctor, drive, and clean up a real instance of the app against a gen-model backend.
---

# 验证 plant3d-web 的三维校审

这份说明写给没见过这个应用的 agent。照着做，不需要先读源码。

plant3d-web 是 Vue 3 单页应用。用户从 PMS 打开嵌入页 `/review/3d-view?form_id=…&user_token=…&output_project=…`，按角色落到不同的面板。前端不存数据，全部读写 gen-model 后端的 `/api`。每个功能怎么到达、怎么驱动、看到什么算对，写在 [features/README.md](features/README.md) 和它列出的功能文件里。先读那份索引，再驱动应用。

所有命令在仓库根目录执行。驱动应用用同一个入口脚本：

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs <launch|doctor|forms|drive|cleanup|status>
```

## 两个后端

| 叫法 | 地址 | 能不能写 |
|---|---|---|
| 联调后端 | `http://127.0.0.1:8022` | 能。多个会话共用。只建本轮的测试单，`cleanup` 时删掉。 |
| 服务器 | `http://123.57.182.243` | 只读。负责人明确同意之前，不要对它加 `--allow-writes`。 |

本技能不启动、不停止、不重启任何后端。后端不可用时停下来报告。叫法的来源见仓库根目录 `AGENTS.md` 的「环境叫法」。

## Launch

前提：

- Node.js 20 以上，仓库根目录有 `node_modules`。没有就执行 `npm ci`。
- 后端已经在运行。
- 本机装有 Chrome。

启动一轮：

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch
```

这条命令做四件事：

1. 把当前检出构建到 `tmp/verify-plant3d-web/<runId>/dist`。本机约 20 秒。
2. 在 `127.0.0.1` 上从 4180 起找一个空闲端口，起一个站点进程。
3. 站点把 `/api` 和 `/files/` 转发给后端，和服务器上 nginx 的做法相同。
4. 打印 `runId` 和 `baseUrl`。

命令以退出码 0 结束并打印出 `baseUrl`，才算启动成功。启动成功不等于可用，接着执行 Doctor。

对着服务器做只读检查时换后端：

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch --backend http://123.57.182.243
```

每次 `launch` 是独立的一轮，有自己的端口、构建目录和证据目录。后面的命令不带 `--run <runId>` 时作用于最近一轮。结束一轮见 Cleanup。

## Doctor

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs doctor
```

只读。退出码 0 表示这一轮值得驱动。页面表现不对时先执行它。六项检查与处理办法：

| 检查 | 通过的含义 | 不通过时 |
|---|---|---|
| `instance` | 端口上的进程是本轮起的，`runId` 和进程号都对得上 | 执行 `cleanup`，再 `launch` |
| `build` | 站点提供的产物来自当前 `HEAD`，构建之后代码没再变 | 执行 `cleanup`，再 `launch` |
| `backend` | 经站点转发访问 `/api/v1/health` 返回 `ok`，并列出后端版本 | 后端不可用。停下来报告，不要自己起后端 |
| `review-api` | `/api/review/health` 返回 200 | 这个后端没有校审接口。换后端或报告 |
| `auth` | 能领到 SJ 的 token，校验通过，能列出校审单 | 把输出原样报告 |
| `browser` | 能以无头方式启动本机 Chrome | 没有 Chrome 时执行 `npx playwright install chromium`，之后各命令加 `--channel chromium` |

不要驱动 `instance` 不通过的站点。那个端口上的进程不是本轮的。

## Drive

驱动方式有两种。具体到每个功能用哪条命令、期待什么结果，以功能文件为准。

### 只读：以某个身份打开一张已有的单

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs forms --status approved
node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-编号> --user <SJ|JH|SH|PZ> --expect-testid reviewer-landing-workspace
```

`forms` 列出后端上已有的校审单。`drive landing` 领 token，像 PMS 那样打开嵌入页，等页面稳定，然后检查。它不点任何会写数据的按钮，并在前后各查一次后端，确认单据状态、确认记录数、批注状态数没有变化。

可叠加的期待条件：

| 参数 | 含义 |
|---|---|
| `--expect-testid <id>` | 页面上有这个 `data-testid`。可重复 |
| `--expect-text <文字>` | 页面文字里有这段话。可重复 |
| `--reject-text <文字>` | 页面文字里没有这段话。可重复 |
| `--expect-rows <n>` | 批注表格恰好 n 行 |
| `--open-sheet` | 落地后点三维视图浮层上的「打开批注单」。浮层只在选中的构件有绑定批注时出现，不存在算失败 |
| `--open-ribbon <commandId>` | 落地后点 Ribbon「校审」页签下的按钮，例如 `panel.resubmissionTasks`（批注处理）、`panel.initiateReview`（发起编校审） |
| `--poll-ms <毫秒> --expect-polls <n>` | 停留这么久，期间至少 n 次成功的任务轮询 |
| `--bad-token` | 用改坏的 token 打开，配合 `--expect-testid embed-session-error` |

常用的稳定句柄：

| `data-testid` | 是什么 |
|---|---|
| `reviewer-landing-workspace` | 校审工作台，校对、审核、批准的落地页 |
| `designer-landing-workspace` | 发起编校审面板，设计的落地页 |
| `initiate-review-editing-saved-task` | 发起面板上「正在修改已保存的编校审单」的提示条 |
| `external-sj-existing-annotations-only` | 设计打开退回单时「仅处理已有批注」的提示 |
| `annotation-table-view`、`annotation-table-row-<批注id>` | 批注表格与其中一行 |
| `annotation-overlay-details-toggle` | 三维视图浮层上的「打开批注单」按钮 |
| `designer-task-bar` | 批注处理面板顶部的单据条 |
| `embed-session-error` | 嵌入链接校验失败的提示条 |

### 写入：整条流程

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc1 --allow-writes
node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance tc2 --allow-writes
node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance resave --allow-writes
```

这三条复用仓库里的 `scripts/online-review-acceptance.mjs`。脚本一边模拟 PMS 后端调用 `/api/review/embed-url`、`/api/review/workflow/verify`、`/api/review/workflow/sync`，一边在无头浏览器里以 SJ、JH、SH、PZ 的身份操作嵌入页。

| 用例 | 走的路 | 本机耗时 |
|---|---|---|
| `tc1` | 设计发起，送审，校对加测量并确认，校对、审核、批准依次同意，终态重开 | 约 2 分钟 |
| `tc2` | 校对加批注后驳回，设计标「已修改」后重提，校对同意，一路到批准 | 约 2.5 分钟 |
| `resave` | 设计重开已保存的单，加构件后「保存修改」，送审后再保存被拒 | 约 2.5 分钟 |

每条用例在后端真建一张单，包名是 `ACCEPT-<时间戳>-<用例>`。没有 `--allow-writes` 时命令拒绝执行。建出来的单据编号记在本轮的 `run.json` 里，`cleanup` 按编号删除。

### 写入：补测用例

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive supplement attachments --allow-writes
```

补测用例覆盖《功能测试报告》里三维校审、校审增强和管间净距还没执行的验证点。脚本是 `.agents/skills/verify-plant3d-web/scripts/supplement.mjs`。

| 用例 | 验证什么 | 功能文件 | 本机耗时 |
|---|---|---|---|
| `attachments` | 其余附件类型，10 个文件和 50 MB 的上限 | [features/attachment-types-and-limits.md](features/attachment-types-and-limits.md) | 约 1 分钟 |
| `annotations` | 文字、矩形批注，点标高、高差、角度证据，表格筛选与导出 CSV | [features/annotation-kinds-and-evidence.md](features/annotation-kinds-and-evidence.md) | 约 1.5 分钟 |
| `comments` | 评论回复、重开后编辑和删除，清空确认记录 | [features/comments-and-record-clear.md](features/comments-and-record-clear.md) | 约 1.5 分钟 |
| `cloud` | 云线重拍、自动截图失败与补拍、未关联元素的历史批注 | [features/cloud-screenshot-and-unbound.md](features/cloud-screenshot-and-unbound.md) | 约 1.5 分钟 |
| `approver` | 批准节点的确认 | [features/approver-confirm-and-soft-delete.md](features/approver-confirm-and-soft-delete.md) | 约 1 分钟 |
| `softdelete` | 软删接口 | 同上 | 约 30 秒 |
| `bindinglost` | 云线关联的元素在模型里找不到时的提示，点「定位到模型」不误选 | [features/binding-lost-hint.md](features/binding-lost-hint.md) | 约 1 分钟 |
| `pipedistance` | 管间净距的去重、周边查找接口、显隐、随记录保存与重开 | [features/pipe-distance-dedupe-and-persistence.md](features/pipe-distance-dedupe-and-persistence.md) | 约 1.5 分钟 |
| `walldistance` | 「构件→墙净距」的结果随记录保存 | [features/component-to-wall-clearance.md](features/component-to-wall-clearance.md) | 约 1 分钟 |
| `clearancebackup` | 本机净距与云端不一致时的处置，下载本机备份，备份空间不足 | [features/clearance-conflict-and-local-backup.md](features/clearance-conflict-and-local-backup.md) | 约 1.5 分钟 |

每个验证点给出三种结论之一：

- VERIFIED：走了用户的路，并有第二个视角的读回。
- NOT VERIFIED：走了用户的路，结果与预期不符。先怀疑观察方法，排除之后才算产品的问题。
- INCONCLUSIVE：没能走到。不算通过。

有 NOT VERIFIED 或用例中断时退出码为 1。准备数据（建单、送审、推到某个节点）走接口，被验证的操作在页面上做。这些用例一条一条跑，并行没有试过。

写新用例之前想先摸清页面，可以把环境变量 `SUPP_PROBE_FILE` 指向一个默认导出异步函数的脚本，用例名写 `probe`。函数收到的参数里有建单、打开身份、在模型上点选等辅助函数。探路脚本不用建单的辅助函数、自己调接口建单时，要把任务编号放进参数里的 `result.created`，`cleanup` 靠它删单。

### 自己写驱动步骤时

功能文件没覆盖到的操作，用 Playwright 对着本轮的 `baseUrl` 写。做法照 `scripts/online-review-acceptance.mjs`：

- 领 token：`POST /api/auth/token`，请求体 `{"project_id":"AvevaMarineSample","user_id":"JH","role":"jd"}`。角色对应 SJ→`sj`、JH→`jd`、SH→`sh`、PZ→`pz`。
- 嵌入页：`<baseUrl>/review/3d-view?form_id=<FORM-编号>&user_token=<token>&output_project=AvevaMarineSample`。
- 每个身份用独立的浏览器 context。本机草稿存在 `localStorage`，共用 context 会串。
- 优先用 `data-testid`、按钮文字和 `data-command`，不要用坐标。

## Evidence

证据放在 `tmp/verify-plant3d-web/<runId>/evidence/<序号>-<旅程>/`。`tmp/` 已被 `.gitignore` 忽略。

| 旅程 | 留下什么 |
|---|---|
| `drive landing` | `result.json`（各项检查、前后两次后端快照、页面文字与 `data-testid`、非 GET 请求清单）、`api.json`（全部接口调用）、`01-landing.png`。点过批注单时还有 `02-sheet.png`，点过 Ribbon 按钮时还有 `02-panel.png` |
| `drive acceptance` | 脚本自己的 `<时间戳>-report.json`（逐步结果）、每一步的截图、`stdout.log` |
| `drive supplement` | `result.json`（每个验证点的结论和明细、后端版本、建过的单）、逐步截图、`stdout.log`，以及用例自己的文件，如导出的 CSV |

一份证明要满足：

- 走用户的路。从嵌入链接进入，点真实的控件。
- 既记录动作，也记录动作之后的状态。只有最后一张截图不够。
- 写入要有第二个视角的读回。`workflow/sync` 的 `query`、`/api/review/annotation-states`、流转历史都算。验收脚本每一步都这样读回。
- 报告时写明 `runId`、功能编号、用的是哪个入口。没走到的入口写「未验证」和原因，不要用别的入口的结果代替。

`drive landing` 和 `drive acceptance` 的证据不证明三维拾取。验收脚本用页面上的自动化钩子添加构件、批注和测量草稿，没有在模型上点选。`drive supplement` 的 annotations、comments、approver、cloud 四条用例是在模型上真实点选的：脚本只算点哪里，点击是真实的鼠标事件，命中哪个构件由应用自己的拾取决定。钩子只在 URL 带 `automation_review=1`，或者 `localStorage` 里有 `plant3d_automation_review=1` 时存在。「确认当前数据」经钩子调用的是按钮背后的同一个函数，所以保存和流转是真的。

## Cleanup

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs cleanup
```

按顺序做三件事：

1. 删除本轮在后端建的单。后端做的是软删除。
2. 让本轮的站点进程自己退出。它只认本轮的 `runId`。端口上换了别的进程时不动它。
3. 删除 `dist/`。

`evidence/`、`build.log`、`server.log`、`run.json` 保留。`cleanup` 的输出末尾列出保留下来的证据。之后随时可以再看：

```
node .agents/skills/verify-plant3d-web/scripts/verify.mjs status
```

`status` 打印这一轮的记录、站点是否还在、证据目录里有什么。

每次尝试之后都执行 `cleanup`，失败的尝试也一样。不要按进程名结束 node 或 Chrome。这台机器上别的会话也在用它们。想保留测试单供人查看时加 `--keep-forms`。

## Helpers

| 脚本 | 用法 | 作用 |
|---|---|---|
| `.agents/skills/verify-plant3d-web/scripts/verify.mjs` | `node .agents/skills/verify-plant3d-web/scripts/verify.mjs help` | 本技能的全部命令 |
| `.agents/skills/verify-plant3d-web/scripts/serve.mjs` | 由 `launch` 拉起，不要手工运行 | 提供构建产物，转发 `/api` 和 `/files/`，并回答 `/__verify/instance` |
| `.agents/skills/verify-plant3d-web/scripts/check-map.mjs` | `node .agents/skills/verify-plant3d-web/scripts/check-map.mjs` | 改过本技能的文档后运行。检查索引、功能文件的格式、文档里的路径和命令是否还成立 |
| `scripts/online-review-acceptance.mjs` | 由 `drive acceptance` 调用。单独运行见文件头注释 | 整条校审流程的驱动与断言 |
| `.agents/skills/verify-plant3d-web/scripts/supplement.mjs` | 由 `drive supplement` 调用，不要单独运行 | 补测用例的驱动与结论 |

## Gotchas

- 新建的 git worktree 没有 `node_modules`。在这台 Windows 机器上可以把主检出的接过来：`cmd /c mklink /J node_modules <主检出>\node_modules`。删除 worktree 之前先执行 `cmd /c rmdir node_modules` 摘掉联接，否则会删掉主检出的依赖。
- 写入用例的第一步会停 60 秒。新单不会自动弹出发起面板，脚本先等满 60 秒，再从「校审 → 发起编校审」打开。这不是卡死。其余每次打开嵌入页，本机约 10 秒稳定下来。
- 页面刚出现时注入草稿会被随后的任务作用域切换清掉。验收脚本先等加载提示消失、网络空闲，再操作。自己写步骤时照做。
- 校审面板每 15 秒轮询一次。断言「没有请求」时要把轮询算进去。
- 检出里有 `.env.production` 或 `.env.local` 时，构建会读它们。`launch` 会提示。带着本地环境文件构建出来的产物可能与部署的不同。
- 真实 PMS 链路需要 `PMS_E2E_PASSWORD`，只能经环境变量传入，不写进任何文件。它不在本技能的旅程里，入口见 [features/README.md](features/README.md)。
