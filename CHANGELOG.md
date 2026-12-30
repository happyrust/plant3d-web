# 更新日志

## 0.6.3 · 2026-12-30

- 三维校审打开跨库构件时按来源分批读取，避免因混合库号被拒后重新请求。
- 嵌入页从应用根目录读取模型显示配置，保持与主视图一致。

## 0.6.2 · 2026-12-30

- 三维编校审按单据确认证据。已确认批注缺失或记录未读完时暂停保存，重载后可继续。
- 已提交流程的详情暂不可用时提示刷新，不重复流转。删除草稿时保留已确认截图。

## 0.6.1 HH · 2026-12-23

- 取最新时保留几何复装，减少空设备触发的重复加载。与 HH 监控部署包同步版本。

## [Unreleased]

## [0.6.0] · 2026-12-23

- 与 HH 监控部署包统一版本。打开网页后可在版本信息中核对前端版本和构建提交。
- 历史树支持分页加载和子树保存记录查询，回放时保留当前上下文。
- 新版本配合模型后端读取空间分块，并保留历史模型和房间查询入口。


- 显示用粗网格：`DTXLayer.addLod1Geometry` 拒收索引数不少于原网格的网格，对不认 `?lod=` 的旧后端不再把原网格存两份；对着真产粗网格的 gen-model（ADR-096）跑通装载与帧时间对照，见 `docs/verification/dtx-lod1-real-backend-2026-11-07/`。
- gen-model 增量批次「轻量联动」：后端自己跑完的数据批次落在已装入的库 / 构件上时，底部状态栏提示「库 N 已更新到会话 S，重载」，点了才按最新记录替换受影响的构件（不自动换场景、不打断标注 / 测量）；模型生成对话框「按库」水位表跟着后端批次自动刷新。
- 校审 Phase 1：确认只认批注、测量、尺寸和有结果的净距；换节点不再出现「有未确认修改」，零证据不能写入确认记录。外部模式下待审核详情不再提供驳回和确认流转，「开始审核」改为「打开校审」且不改任务状态。功能区「确认数据」转到校审面板，外部模式不再提供「清空」。
- 校审 Phase 2：外部模式发起编校审不再填写校对人和审核人，负责人留给 PMS。桌面端首次打开会先领取 token 再加载当前用户。外部单据的待确认计数与表格同一口径，新建批注带上当前单据。批准节点的提交弹窗写「下一环节：完成」，驳回按钮改为「驳回…」。任务和批注状态在面板可见时每 15 秒拉取，空转的 WebSocket 连接不再发起。
- 校审 Phase 3：节点名称只用编制 / 校对 / 审核 / 批准。嵌入页打开校审时三维视口占一半以上，模型树默认折叠。待审核列表去掉没有动作的筛选按钮，发起人显示姓名。三条确认入口共用一份当前完整草稿。净距、管距和空间计算的本机缓存按同一次算出的用户与草稿键保存，并只保留最近 20 条。
- 校审 Phase B：gen-model 在外部流程模式下拒绝 submit / return / start-review（`WORKFLOW_MODE_EXTERNAL`，可用 `PLANT_REVIEW_ALLOW_INTERNAL_WORKFLOW=1` 放行）。`workflow/sync` 查询额外返回 `returned`、`return_reason`、`last_action`，嵌入恢复优先使用这三项。
- 规范校验：「精确复核」开关让最小净距类规则先用包围盒估算、再按三维网格外表面距离精算：结果行标「精算 / 估算」，汇总剔除的误报与缺网格数，可按口径筛选。BRAN 拓扑可切「全项目」逐根批量运行，汇总已检 / 失败根数，违规行带所在 BRAN。CSV 末尾追加口径、网格外表面距与所在 BRAN 三列。需要带 `precise` 与 `bran/run-all` 的 gen-model；旧后端下界面与原来一致。设计稿见 `ui/规范校验/rule-check.pen`。
- 规范校验：违规行带「Copy-of 副本」标记。源或目标（或其所在 BRAN / PIPE）叫 E3D 复制名 `Copy-of-…` 时，多半是复制后没挪开、叠在原件上的副本；只做标记、照报，关键词「副本」可筛，CSV 追加「复制副本」列。需要带 `copy_named` 的 gen-model。
- 规范校验面板 v2（第一批）：运行设置运行后收成一行摘要，点「调整」再展开。四个引擎各自显示状态与用时，先跑完的先出结果，失败的引擎可单独重试，取消时保留已完成的结果。用时显示为「52.0 s」「2 分 41 秒」。违规 / 提醒 / 半自动 / 火灾分区统计格兼作筛选，精确复核一行写清「估算 → 精算剔除 → 保留」。搜索、筛选托盘（口径 / 专业 / 只看副本）与平铺 / 分组切换合成一行，已选条件显示为可移除的标签；三维着色改为「关 / 火灾 / 分级」三段。违规行改为规则、构件对、实测 / 阈值 / 差三行，点行展开详情，可复制构件、隔离显示、只看本规则。设计稿见 `ui/规范校验/rule-check.pen` 的 04、05 画板。
- 规范校验面板 v2（第二批）：结果列表可用键盘浏览（↑↓ 切换、Enter 定位、Esc 收起），底栏显示当前第几项。长列表每批渲染 50 条，点「再显示」继续；后端只返回前若干项时，概览和组头注明总数与收窄建议。规则目录按专业分组、可整组勾选，运行后每条规则显示本次结果（✕ 条数 / 通过 / 失败 / 未运行），可「只看有检出」。引擎失败写清原因（如「连不上 gen-model」「gen-model 服务出错（HTTP 503）」）并可重试，原始报错收在「技术细节」；运行提示默认折叠成「N 条提示」。四套目录都没加载到时显示「规则目录加载失败」并可重试，另有还没运行、全部通过与加载中的展示。
- 规范校验面板 v2（打磨，按 impeccable critique 26/40 的五条主要问题）：结果概览、失败横幅和提示随列表一起滚动，只有搜索筛选工具条吸顶，审查时一屏能看到的违规从 3 条到 7 条左右。面板内不再有 10 px 文字，红字与零值对比度达到 AA，「差」是行内最显眼的数字，比例条改为灰色实测加红色缺口。严重度统计格改成一行筛选标签，火灾分区写成「其中火灾分区 N」，数字不再重复计算。「清空结果」要点两次。失败引擎只在横幅里重试。违规行的左侧色条换成行首严重度圆点（带读屏文字），构件对之间用图标代替 ↔，目录结果写「N 项」而不是「✕ N」，三维着色「分级」改叫「严重度」。

## [0.2.8] — 2026-10-26

- 离线发布包：整合后的 `backend/release.json` 按最终磁盘内容重建并自检（web 层按 plant-ui 覆盖后的实际文件重列、剔除 `assets/config` 与未随包的 `bin/surreal.exe`、重算脚本与 `DbOption.toml` 的哈希），清单里缺文件或哈希不符直接中止出包。
- 离线发布包：打 zip 前校验最终包布局与前后端 / plant-ui 版本一致性；默认拒绝 dirty 后端出包（构建前、整合前两道门，`--allow-dirty` 放行并保留标记），前端已跟踪文件有未提交改动时记入 `release.json` 的 `frontend.dirty`；zip 同步生成 `.sha256` 校验文件。
- 排管测量「连排相邻」模式：识别预览与确认、模式隔离、单排开关；可直接选直段 TUBI 多选后自动检测；缺省相邻上限 1000 mm、最短共同区段 300 mm；三维显示连排关键点，缺省只显示名义间隔，中心距与关键点按需勾选；直段携带外径证据与端点连接检查。
- 管道距离抽屉：所有管对先按包围盒预筛、检测中显示进度可取消；相连的管不计净距、相交写「相交」；超出最大距离只汇总一句；服务端没有周边检测接口时提示版本不支持；周边管分组、距离排序、提示分级、平行中心线护栏；与空间计算面板互跳；模型树单选 BRAN 可做周边检测。
- 空间计算：楼板净距走垂直距口径（vertical_nouns 白名单 + 垂直精算 + 标注标记）；T2 算完自动隔离，修「结果被静默丢弃」「定位飞错坐标系」。
- 房间视图：穿墙直段截断与 X-Ray 房间体（自 plant-ui 移植）。
- 校审：Word / PDF 上传与同屏分屏预览贯通仿 PMS 全流程。
- 修复：「管-管间距」生成的是中心距记录，状态栏不再叫净距；字库缺「≈」时用「~」代画；打开管道距离抽屉不再引用不存在的 rangeDrawerOpen。

## [0.2.7] — 2026-10-19

- 空间查询：BRAN 净距跟随选中自动计算（结构类白名单 target_nouns），结果行联动三维标注（悬停 / 跳转 / 相交警示 / 交错布局），「查看方式」上移面板顶部、X 光与「仅显示」互斥，算完自动定位到源管道 + 最近目标，开关与范围半径随快照持久化。
- 净距：估算改管表面起算，「全部精算」批量升级 surface-clearance；批量管间净距与交互净距迁入 ClearanceRecord 并持久化，净距→尺寸显式转换并回链；非墙族目标不再默认叫「墙」。
- 尺寸标注：BRAN 净距标注回退为测量式线性尺寸，点选即拾取目标构件；P-Point 关键点十字改屏幕空间恒定尺寸；刷新后历史测量默认隐藏。
- 修复：实例加载守卫三分支 + 锚定重查，保住净距结果与三维标注；图层释放后按库实例缓存一并失效；换模型作废旧净距结果；模型树选中即装。
- 模型生成进度经 /api/v1/ws tasks 事件流实时可见；离线部署层叠加时剔除 web/assets/config。

## [0.2.6] — 2026-10-16

- 离线部署：plant-ui 接入点生成与打包层叠加。
- 查看器：绘制样式体系——E3D 哑光平涂默认为首、5 种样式可切换；设置 → 渲染模式面板收录 E3D 外观（SGL DX11 复刻：E3D 颜色表、HBAO / HLR / 去杂 / 增强边线 / 伪阴影、4× 抗锯齿）与预设。
- 模型生成：显示前预检 dbnum 模型并按需自动生成，模型树行尾库状态圆点；叶子构件挂在 BRAN 下时装入整条支管根，TUBI 直管才能进场景。

## [0.2.5] — 2026-10-16

- 离线部署：补丁工具链与 Server 2012 R2 / PowerShell 4 兼容；出厂 store_mode=rocksdb、介质档走向导持久化；不再随包附 surreal.exe，按服务版本门控 rocksdb。
- 模型树：展开节点后空闲预取下一层 children。
- 模型生成面板与空间查询抽屉可拖拽；execute 回执告警不再被库列表刷新覆盖。

## [0.2.4] — 2026-10-15

- 补齐 BRAN 整根加载的纯容器边界：根自身没有几何、但其子构件已装入场景时，不再误报伴随根加载失败；有自身几何的真实失败仍正常反馈。

## [0.2.3] — 2026-10-15

- 修复空间查询树“加载单元”只加载管件、不加载直管：利用树中已知的 BRAN 根显式补齐整根记录，不再依赖子构件记录反推属主。
- “只加载未加载”按完整操作范围识别 BRAN，避免部分管件已加载后漏掉直管；伴随加载的根不计入命中统计。

## [0.2.2] — 2026-10-15

- 范围查询默认按房间、专业、最小交付单元展示并展开结果，无需先选房间；保留未归属构件，加载与可见性过滤保持层级及计数一致。
- 离线包统一安装向导、端口配置、启动及按程序路径停止实例；支持在独立空目录组包，避免混入本机运行状态。
- 配套后端 `gen-model` 0.1.39，发布以 `refactor` 主线的已提交代码为准。

## [未发布]

### 变更

- **校审任务对象与 `/workflow` 的流转步统一归一：时间戳从后端的北京时间字符串转成毫秒数** (2026-10-10，#86 修复计划 T5，`docs/plans/2026-10-10-review-task-workflow-history-fix-plan.md`)
  - 背景：设计侧「批注处理」面板的「退回自 —」和带「约」的退回时间，根因在后端——`review_tasks.workflow_history` 自建单后从不追加，列表 / 详情接口不合并 `review_workflow_history` 表（问题记录 `docs/issues/review-task-workflow-history-missing-return-step-2026-10-10.md`）。后端修好之后前端还有一道坎：后端每步 `timestamp` 是 `"YYYY-MM-DD HH:MM:SS"` 字符串，`reviewTaskFilters` 里 `Math.max(...)` 对字符串得 `NaN`，面板会继续走「约」。
  - 现在：新模块 `src/api/workflowStepNormalize.ts`（`normalizeWorkflowStep / normalizeWorkflowSteps / normalizeTimestampMillis`），`normalizeReviewTask` 对 `workflow_history` 逐步归一、`reviewTaskGetWorkflow` 的 `history` 走同一函数；字段名兼容 snake / camel，`operator*` 空时回退 `actor*`，缺 node / action / 可解析时间戳的步丢弃；`useUserStore` 里那份同名归一删掉改为引用。`reviewTaskFilters` 口径不变，注释改为指向 #86。对现状无害：后端上线那一刻面板自动拿到精确的「退回自 校对（操作人）· 时间」和真实退回时间排序。
  - 验证：`reviewApi.test.ts` +3（后端形状的 `workflow_history` → 毫秒数 / 丢弃非法步 / `/workflow` 同一归一）、`reviewTaskFilters.test.ts` +2（归一后 `approximate === false`、按真实退回时间而非 `updatedAt` 排序）；双胞胎 5 套 134 例全过；全仓 342 文件 3218 例全过；`npm run type-check` 495 条（基线 498 → 495，`useUserStore` 原来那 3 条随删除消失，基线已收紧）、新增 0；ESLint 触及文件 0。

- **版本对比 e2e 补「时间下拉选 A / B」与「复制链接直达」一条；两份 spec 本机三档回归基线没漂** (2026-10-10 08:3x–09:1x，版本对比审核计划 P1-3 本机能做的部分)
  - 回归基线：`:8022`（`0.1.34+gdae43cfd8`，重起为 pid 42120，ams8000 到 sesno 646）上两份 spec 三档各一遍 **9 / 9 / 9 passed、0 skipped**，三组钉死夹具全部过门、容器子树最近两版仍是 643 → 645、annotations 与 10-09 逐字相同——活库多走了一段没碰到夹具；spec / 源码一行没改。
  - 新用例（`e2e/model-version-compare-gen-model-v1.spec.ts` 第 6 条，P1-3 清单里 e2e 之前没碰的两项）：A 时间下拉选到更早一版 → 面板先收掉三维对比（DELETE = generate、dev 钩子撤掉）、两端与时间线选中行跟着换、下拉项数 = 该范围时间线全部行；点「在三维中对比」按新一对重跑；B 下拉选回原 A 两端摆正。复制链接：按钮变「已复制」、剪贴板里的就是 `replaceState` 写进地址栏的那条，带 `unit_refno / compare_a / compare_b / compare_autorun=1` 且保留 `model_source / gm_backend / output_project`；新开一页打开它直达同一对并自动跑完，关闭 DELETE = generate。spec 另拆出 `attachProbes` / `openCompareLink`，加 `MODEL_VERSION_E2E_EVIDENCE` 截图钩子。
  - 验证：ESLint 0；两份 spec strict tsconfig 0 错；两份 spec 三档再各跑一遍（10 条）**10 / 10 / 10 passed**（43.3 / 65.3 / 50.4 s），pageerror 0。证据与清单进验证 README 新 §11 + `p13-regression-1010/`。P1-3 还没验的只剩「校审单恢复：角标时间 / 运行态卡 / 退出后 DELETE = generate」（要一张带 `model_context` 的确认记录）。

- **设计侧「批注处理」面板改成一张表逐条处理：顶部切换退回单，点一行展开就地处理，确认栏固定在底部** (2026-10-10，方案 A，计划 `docs/plans/2026-10-10-designer-comment-table-inline-processing-plan.md` P0–P3)
  - 从前：左侧 360px 的退回任务列表把卡片挤成窄条（按钮一字一行、徽章竖排）；右栏写死最小高度，常见屏幕高度下「确认当前数据 / 流转回校对」被裁掉、也滚不到，按钮灰掉时不说缺什么；退回来源和时间随数据漂移，加载失败和「没有任务」看起来一样；「已修改 / 不需解决」藏在讨论时间线里。
  - 现在：左栏换成顶部的退回单切换器（`DesignerTaskSwitcher`）；面板分成固定顶栏 / 中间滚动 / 固定底栏，底栏两颗按钮灰掉时写明原因，还有待处理时提示条数。退回来源和时间只认流转历史里的退回记录（没有时来源显示「—」，时间用更新时间并标「约」）。5 张统计卡换成处理进度 + 状态页签（默认「待处理」）；单据上没有可确认的内容时可以直接流转。点一行展开，最上面是处理表单（已修改 / 不需解决 + 说明，「保存并处理下一条」后自动展开下一条待处理，最后一条处理完焦点落到底栏）；处理动作抽成共用的 `useAnnotationReviewAction`，校核侧行为不变。布局按面板自身宽度切换：窄于 960px 时顶栏按钮只留图标、元信息另起一行，展开区改上下排。不再使用的 `ResubmissionTaskList` 组件删除。
  - 顺带：项目关了 Tailwind preflight，批注表格的按钮补了显式的边框、背景和字号（表头「序号」原来会折成两行），校核侧共用同一张表一并受益。
  - 验证：每批提交前都跑了双胞胎面板 5 套、不新增 fail（P3 收尾时 134 例全过）；全仓 342 文件 3213 例全过；`npm run type-check` 498 条 = 基线、新增 0（删旧列表测试时基线随之收紧 1 条）；ESLint 触及文件 0。harness 截图按面板宽 720 / 1000 / 1200 × 有批注 / 空单 / 加载失败出图，存在 `docs/verification/2026-10-10-designer-comment-table/`（`p0-*` 到 `p3-*`）。
  - 已知限制：切换器下拉里没有每张单的批注进度，要等后端给单据级批注汇总；「在三维中定位 / 收起」仍在展开区的问题信息卡里，没挪到底部。

- **版本对比里「定位」被删的构件：按「已删除」登记、不再去拉当前会话；几何只在一侧时单视口顺手切到那一侧** (2026-10-10)
  - 起因（10-09 真机顺带看到）：从属性对比 tab 定位一个还没按「已删除」登记过的被删行（成员、或整单元被删时的单元根），`modelUnitCompareController.focus` 走普通选中 → 属性面板去拉当前会话 → 404 红条；定位到只在 A 层有的构件（被删的、整单元被删时全部都是）时视口仍停在 B 侧，看到的是空的，要手动切 A。
  - 现在：`focus` 在 A / B 层找到它后，按本次对比判它是不是被删的——`rows` 里那一行 `deleted`，或它是装着的单元根而那个单元的 B 侧是 tombstone（单元根自己没有几何、不进 `rows`，与 `buildTreeDiffModels` 给树补单元根幽灵行同一口径；多单元按 `detail.units` 里自己那一组看）——是就 `setSelectedDeletedRefno`（host 新加的口，接 `useSelectionStore` 同名方法），属性面板给「该构件已删除」提示、不发属性查询；树差异模式已登记过的（含 B 版之后才被删的新增 / 修改，只有树知道）照旧不覆盖；回落到主图层找到的仍普通选中。几何只命中一侧（被删的只在 A、新增的只在 B）而单视口当前显示另一侧，就 `setSide` 切过去再飞；分屏两侧都画着，不切。
  - 验证：`modelUnitCompareController.test.ts` 9 → 11 例（deleted 行登记 / 已登记不覆盖 / 回落主图层普通选中；切侧——只在 A 切 A、只在 B 切 B、两侧都有不切、分屏不切、回落主图层不切；整单元 tombstone 时单元根与成员都登记并切 A、多单元只看自己那组的 B 侧），全仓 341 文件 3193 例绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 0。本机 `:8022`（`0.1.34+gdae43cfd8`）两份 e2e 三档各一遍 **9 / 9 / 9 passed**（35.1 / 35.3 / 39.7 s）：`node-version-view` 容器用例补了断言——定位被删成员 24384/26497 后 `properties-deleted-notice` 可见、`element/attributes` 请求数不增、`activeSide` 切到 `before`；单元根 24384/26496（deleted）同样；`model-version-compare` tombstone 用例定位后「已删除」提示仍在。

- **校审附件的 Word（.docx / .doc）预览改用 canvas-editor 只读分页排版** (2026-10-10)
  - 从前：mammoth 转出的 HTML 清理后塞进空 sandbox 的 iframe，整篇是一条长网页，没有页的概念。
  - 现在：`utils/wordPreview.buildWordPreviewElements` 照旧用 mammoth 解析 DOCX 并按白名单清理（链接一律降为纯文本，属性只留内联图片数据与单元格跨行跨列）；图片按 A4 正文区或所在单元格宽度定好尺寸，再交给 canvas-editor 的 `getElementListByHTML` 转成元素，并去掉宿主页 CSS 带进来的颜色与字号，让标题字号、加粗按 canvas-editor 默认。预览面板换成新组件 `review/WordDocumentViewer.vue`：只读模式，A4 加 Word 默认页边距分页绘制，带「第 n / N 页」、缩放（30%–200%）和适应宽度（面板变宽变窄时自动重算）。.doc 照旧由后端 `/word-preview` 转成 DOCX 后走同一条路。canvas-editor 按需加载，是独立 chunk（567 KB，gzip 172 KB），不进首屏。
  - 验证：全仓 341 文件 3191 例全绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 触及文件 0；`vite build` 通过。`node scripts/verify-review-word-preview.mjs`（脚本改为自起 Vite、查完即关）在真浏览器里跑通：样例 DOCX 文字、表格可见，链接只剩文字，损坏文件被拒；`docs/guides` 里带截图的操作说明排成 8 页，7 张图、10 个表都在；缩放与适应宽度正常，pageerror 0。截图与结果写在 `test-results/word-preview-canvas/`（不提交）。
  - 已知限制：mammoth 只取语义结构，段落对齐、字体、页眉页脚、文本框与形状不保留，EMF / WMF 图片会被丢掉。.doc 仍要服务器装 LibreOffice，本机没有，未验证。

- **版本对比里单元根的「定位」补了退路：它自己没有几何对象时飞到那个单元在 A / B 层的整体包围盒** (2026-10-09 23:xx)
  - 起因：BRAN / EQUI 一类单元根的几何都在成员上，整单元被删时单元根那一行也是 `deleted`，属性对比 tab 里点它的「定位」，`focus` 在 A / B 层按 `:refno:` 找不到、主图层里也早没了 → 相机不动（10-09 本机 643 → 645 整条 BRAN 24384/26496 被删时碰上的，当时 e2e 改挑了成员行绕开）。
  - 现在：`modelUnitCompareController.focus` 在 A / B 层找不到它自己的几何、而它是本次对比装着的单元根时，并起它两侧几何列到的成员在 A / B 层的包围盒再飞（多单元一次装载只并它自己那一组，`detail.units` 里按单元根取；容器 / 别的单元的构件照旧回落主图层、哪儿都没有仍不动相机）。选中与从前一样（已按「已删除」登记过的不覆盖）。
  - 验证：`modelUnitCompareController.test.ts` +1（单单元并全部成员、tombstone 已登记不覆盖选中、多单元只并自己那组、容器与关掉后不动）共 9 例绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 触及文件 0。`node-version-view` 容器用例新增一段：装好组后清单里有单元根自己那一行就点它的「定位」、要求相机动（本机 `:8022` 三档各一遍 4 passed，annotation `单元根 24384/26496（deleted）定位 → 相机离停靠点 6 万`）；`model-version-compare` 5 条 Chrome 缺省档照旧全绿。
  - 顺带看到（没改）：从属性对比 tab 定位一个**不是当前登记为「已删除」的**被删行（单元根或成员都一样），`focus` 走普通选中，属性面板去拉当前会话 → 404 红条；从模型树差异模式点幽灵行再「在 3D 中定位」的没这个问题（点行时已登记为「已删除」）。另：定位到只在 A 层有的构件时视口仍显示 B 侧，要手动切到 A 才看得见。

- **节点版本面板与三维视口的版本对比各拆成几块，行为不变** (2026-10-09，版本对比审核计划 P2-2 / F8；三个本地提交)
  - 面板 `ModelUnitVersionComparePanel.vue` 1634 → 968 行：时间线那一半抽成 `composables/useNodeVersionTimeline`（三条时间线并表、对比范围、A / B、两个勾选、折叠、手填；换 A / B 前经 `beforePairChange` 让面板收三维对比），模板拆成 `NodeVersionTimeline.vue` / `NodeVersionAttributesTab.vue` / `NodeVersionModelTab.vue` 三个子组件（props + emits + `defineModel`，模板逐字搬出，`data-testid` 不变；「含戳」与「包含未变化」照旧共用同一个开关）；徽章取列口径进 `utils/nodeVersionTimeline`，文案配色进 `nodeVersionPanelFormat.ts`。面板只剩取数、装载路、事件收发、表头。
  - 视口 `ViewerPanel.vue` 5639 → 4951 行：三维版本对比的 open / clear / 切 A-B / 只看差异 / 分屏 pass / 指针落格射线 / 隔离图层拾取与钉到那一版 / 定位 / 运行态发布 / 事件路由抽成 `viewer/modelUnitCompareController.ts`；图层怎么建 / 挂、工具怎么收、相机怎么飞、几何从哪儿装、选中存哪儿、校审持有的那份怎么放，经 `ModelUnitCompareHost` 回到 ViewerPanel，所以控制器能在没有 WebGL 的单测里用假 host 跑完整条路。
  - 验证：面板 27 例一个没改全绿；新增 `useNodeVersionTimeline.test.ts` 5 例、`modelUnitCompareController.test.ts` 8 例（open 装两侧并着色 / 环境藏目标 / 运行态发布、tombstone 不装、装出 0 件走 error、clear 还显隐相机图层、切换守卫、事件路由、作废、定位、拾取与钉版）；全仓 341 文件 3190 例全绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 触及文件 0。e2e 断言没改（认的 `data-testid` 全部保留），真机未跑（没有隔离环境）。

- **版本对比两份 e2e 本机三档全绿；`node-version-view` 容器用例「定位被删构件」改挑不是单元根的被删行** (2026-10-09 22:xx，版本对比审核计划 P1-2 的「跑」)
  - `:8022` 用 `0.1.34+gdae43cfd8`（10-08 构建）重起后，`model-version-compare`（5 条）+ `node-version-view`（4 条）Chrome 缺省 / `PLAYWRIGHT_GPU=1` / `PLAYWRIGHT_SOFTWARE_GL=1` 各 **9 passed**（35.5 / 36.4 / 51.4 s），`splitOutline` 真显卡 `compositor true`、SwiftShader `false`，pageerror 0。
  - 第一遍 1 failed 是活库漂了：本机 ams8000 最新一段 643 → 645 整条 BRAN 24384/26496 被删，spec 挑到的「被删构件」是单元根，它自己没有几何对象、定位按设计不动相机。spec 改挑不是单元根的被删行（FTUB 24384/26497）。记录与证据：验证 README §10 + `p12-pinned-1009/`。

- **版本对比 e2e 夹具钉死版本对，活库漂了就 skip 并说明、不再变红** (2026-10-09，版本对比审核计划 P1-2 / F7，代码部分)
  - 起因：`e2e/model-version-compare-gen-model-v1.spec.ts` 缺省绑「EQUI 24384_26480 的最近两版」+ 活库，该单元在 604 已删，第二条又取首尾两个有几何的版本——库一长、一换，断言跟着漂。
  - 现在：全量检查点走钉死的 A / B——主夹具 `MODEL_VERSION_E2E_UNIT` / `_A` / `_B`（缺省 BRAN `24384_23257` 626 → 630，两版都有几何），整单元被删现场 `MODEL_VERSION_E2E_TOMBSTONE_UNIT` / `_A` / `_B`（缺省 EQUI `24384_26480` 602 → 604，走 tombstone 分支），幽灵构件 `MODEL_VERSION_E2E_GHOST_*` 照旧；跑前拿 `element/versions` 探单元根身份与这对在不在链上，不在就 `skip` 并把链尾、该换的变量写进理由。「不传 compare_a / compare_b 自动选最近两版」与「URL 那对不在就回落」只留轻断言。时间线行数 / 「本范围 n 版」/ 行徽章按面板实际落的范围从 `element/versions` ∪ `element/attribute-history` 算，与 `buildNodeTimelineRows` 同一口径。
  - 验证：ESLint 0；两份 e2e 在 strict tsconfig 下 0 错；门的空跑（只读 GET 线上后端、浏览器指向关闭端口、不建快照）：缺省三组夹具全部过门，错配的 A / 叶子 / 容器 / 非 tombstone 四种情况各 skip 且理由对。**浏览器里的断言未跑**（要隔离环境，`history/generate` 会建快照，D5 不对生产跑），记录见验证 README §10。

- **版本对比三维装载失败时，面板立即把两侧历史快照还给服务端** (2026-10-09，版本对比审核计划 P2-3)
  - 从前：视口报 error（如「版本 A 没有可显示的几何对象」「三维查看器尚未就绪」）后，面板仍持有两侧几何，`history/{snapshot_key}` 要等用户点「退出」才 DELETE；树差异模式还挂着一个已用不上的属性取数口。
  - 现在：面板收到 error 态运行态时释放持有的几何、树退出差异模式；错误卡照旧显示，「退出」照旧收尾，不会重复释放。
  - 验证：面板单测 +1（error 态后两份各 `release` 一次、树收到空上下文、错误文案在；再收一次 error、点退出都不再释放）——去掉改动时该用例红（`release` 0 次）；全仓 339 文件 3170 例全绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 触及 2 文件 0。

- **版本对比「取两侧几何 → 比几何 → 进三维 / 树差异」收成一份：节点版本面板与校审单恢复共用 `utils/modelUnitCompareLoader.ts`** (2026-10-09，版本对比审核计划 P2-1)
  - 起因：面板 `runCompareUnits` 与校审恢复 `loadReviewModelComparison` 各写一遍装载与拼装，已在并发、进度、geometryKey 复用、会话时间、tombstone 判定上分叉。
  - 现在：`loadModelUnitComparePairs`（两工位并发、进度、同 geometryKey 只取一份、一份失败或请求作废时等在飞的落地后全部还回去）+ `buildModelUnitCompareView`（各单元几何差异行、单 / 多单元 `open` detail、树差异上下文）+ `pickModelUnitCompareGeometry`（属性归属：面板宽松、校审严格不猜）。两边只留各自怎么得到 A / B 版本：面板按时间线 / 差异摘要，校审按 `attributeDiff` 校过的身份。
  - 行为变化只有一处：校审恢复多单元时先逐个校完身份再统一装载，装载改为跨单元两工位并发（总并发仍 ≤ 2；原来是单元依次、每单元两份），后面某个单元身份不对时不再白装前面的单元。面板行为不变。
  - 验证：新增 `modelUnitCompareLoader.test.ts` 9 例（geometryKey 复用与 tombstone 不计份、并发峰值 2 与进度、失败等在飞再释放、作废抛取消并释放、release 幂等、两种属性归属、单 / 多单元 detail 与树模型）；面板 26 例、校审恢复 31 例原样全绿；全仓 339 文件 3169 例全绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 触及 4 文件 0。

- **校审单恢复历史版本对比后，三维 A / B 角标显示会话时间，不再是「时间未知」** (2026-10-09，版本对比审核计划 P0)
  - 现象：`c8c7bb24` 起角标只显示会话时间（sesno 在悬停提示里），而校审恢复 `loadReviewModelComparison`（`67849918`）按保存的 sesno 重建版本时把 `sessionTime` 写死成 null，回放历史对比时两枚角标都是「时间未知」。
  - 改法：与取几何并行，按保存时那个节点（单元根 / 容器）的版本表查 A / B 会话时间——依次构件版本表、子树版本表、属性变化时间线，找齐就停；查不到不挡恢复，角标照旧「时间未知」。保存结构不变，旧单据同样补得上。
  - 校审两文件（`reviewModelContext.ts` / `reviewModelContextRestore.ts`）的 refno 归一化从只换第一个斜杠改成全局替换，与其余代码一致；现有单据的版本键不变（单测钉住）。
  - 文档：教程「URL 直达」示例换成链上存在的 FTUB `24384_23262` 626 → 630（原 EQUI `24384_26480` 在 604 已删除，626 / 630 不在它的链上）；「挪位置标 mesh」问答按当前后端（`placement`）改写；`AGENTS.md` 的 Spec Kit 指针不再指向已废弃的 spec 004。
  - 验证：vitest 版本对比 / 校审恢复相关 13 文件 146 例全绿（`confirmedRecordsRestore.test.ts` +3：版本表补时间且找齐即停、版本表都取不到仍恢复、斜杠 / 下划线同键），全仓 338 文件 3160 例全绿；`npm run type-check` 499 条 = 基线、新增 0；ESLint 触及 3 文件 0。浏览器截图未做：10-08 的夹具脚本在临时目录、样例历史源不给版本表，留到计划 P1-3 真机回归。

- **长按设旋转中心加 e2e 回归 `e2e/dtx-long-press-pivot.spec.ts`** (2026-10-08，下面两条用的线上 A/B 脚本整理进仓)
  - 断言：导航态左 / 右 / 中键长按都把 orbit target 设到命中点、长按不往场景里加 sprite；距离测量态在拾取点上按住，target 不动。判法：先把 target 沿视线往相机挪开（相机不动、画布中心射线仍打在命中点上），长按若设了 pivot，target 必然跳回命中点。
  - 跑法：缺省走 dev server + gen-model（`GEN_MODEL_V1_BASE_URL`，服务不在就跳过）；`PIVOT_E2E_URL=<带 show_refno 的站点地址>` 直接对已部署站点跑，再给 `PIVOT_E2E_DIST=<vite build 产物目录>` 就把站点前端换成本地构建、接口照走站点（部署前验改动）。`.gitignore` 的 e2e 白名单加上这一份。
  - 验证：eslint 0 错 0 警告。对线上 `123.57.182.243/?show_refno=24381_145018`：现网包 `index-DCVJpsQz.js`（`f1ca0b8f`）通过、本地 HEAD 构建换包通过、不设 `PIVOT_E2E_URL` 且无 gen-model 时跳过；换成旧提交的构建会红——`d9d81132`（修复前）报「长按往场景里加了 sprite」与「测量态按住被当成长按设 pivot」（target 挪了 2.65），`7a3b5356`（第一版修复）报加了 sprite ×2、右键 / 中键长按没设 pivot。
- **长按设旋转中心的图钉整体移除；右键 / 中键长按恢复设旋转中心** (2026-10-08，接上一条的用户反馈)
  - 用户要求导航态长按也不要图钉、并恢复右键 / 中键长按设 pivot。`DynamicPivotController` 删掉图钉 sprite 与相关配置（`pinColor` / `pinSize` / `onVisualChange`、构造参数 `scene`），只保留「长按 300 ms 拾取表面点设为轨道中心」；`ViewerPanel` 去掉左键限制、撤回渲染循环里为图钉加的 `update()`。测量 / 标注 / 拾取等工具模式下仍不登记长按、切工具时仍取消待触发的长按，测量选点不会把视角中心挪走。
  - 验证：eslint 触及 2 文件 0 错 0 警告；type-check 新增 0；ad-hoc tsx 脚本直驱控制器 7 项全过（不再持有场景对象 / 长按设 target 并保留 / 快速点击、拖动、中途切工具、禁用均不触发）。Playwright headless 打开线上 `/?show_refno=24381_145018` A/B：线上 `7a3b5356` 包 `index-Cc-TtVN_.js` 场景里有图钉 sprite、导航左键按住时显示，右键 / 中键长按不设 pivot；本地 build 拦截换包后场景里没有图钉 sprite，导航左 / 右 / 中键长按都把 target 设到命中点，测量态长按 target 不动，`pageerror` 0。
- **测量时不再冒出橙色图钉：「长按设 pivot」只在导航态生效，图钉松手即收、按屏幕 32 px 定大小** (2026-10-08，线上 `123.57.182.243`)
  - 现场：距离测量选点时在拾取点上稍一停顿按住，点上就冒出一个橙色图钉；拉近时它能盖住半个视口，出现后再也不消失。
  - 根因：图钉是 `DynamicPivotController` 的长按 pivot 指示器。长按 300 ms 的登记挂在主画布 `pointerdown` 上、不看工具模式，测量 / 标注 / 拾取时按住超过 300 ms 照样触发——轨道中心被挪到拾取点并显示图钉 sprite；图钉只有 `clearPivot()` 会藏（全仓无调用方）；缩放写死 `pinSize / 10 = 3.2` 个世界单位（模型以米计即 3.2 m，离得越近越大）。
  - 改法：`ViewerPanel` 只在 `toolMode === 'none'` 且左键按下时登记长按，`toolMode` 切到任何工具时取消待触发的长按并收起图钉；主渲染循环每帧调 `pivotController.update()`。`DynamicPivotController` 松手即收图钉（pivot 仍保留为轨道中心，导航长按设旋转中心的功能不变）；图钉按相机距离 / 正交缩放换算成恒定 32 px，锚点放在针尖；新增 `onVisualChange` 回调，图钉显隐时由 `ViewerPanel` 补一帧（按需渲染不补帧时图钉要等下一次相机变化才出现 / 消失）。
  - 验证：eslint 触及 2 文件 0 错 0 警告；type-check 新增 0；ad-hoc tsx 脚本直驱控制器 14 项全过（长按显示并补帧 / 快速点击与拖动不触发 / 按住中途切工具取消 / 松手收起并补帧、pivot 保留 / 透视与正交均为 32 px、随相机距离更新）。Playwright headless 打开线上 `/?show_refno=24381_145018`，同一套长按动作 A/B：线上旧包 `index-efiM0HZa.js` 在 `xeokit_measure_distance` 下长按图钉照出（scale 3.2）、导航态松手后图钉仍在；本地 build 拦截换包后测量态长按图钉不出、轨道中心不动，导航态长按仍设 pivot、按住时图钉 0.72 m（距相机 26.5 m，即 32 px）、松手即收，`pageerror` 0。
- **三维版本对比角标改为显示版本时间** (2026-09-28)
  - 单视口和分屏视口中的 A / B 角标统一显示会话时间，精确 `sesno` 保留在悬停提示中；版本面板仍保留 `sesno` 便于精确定位版本。
  - 版本时间线顶部新增 A / B 时间下拉框，可直接从完整版本表选择两个时间；仍会自动保证 A 早于 B、避免两侧选择同一版本。时间改变时退出旧三维运行态，防止新摘要与旧模型混在同一屏。
  - 双视口会在进入时归还 OrbitControls 控制权；左右任一视口均可拖拽、缩放，并通过同一个 camera 保持联动。BRAN `24384_23257` 的 `626 → 630` 已完成真实交互与端到端验证。
- **节点版本面板可直接复制当前节点与 A/B 的对比链接** (2026-09-28)
  - A/B 选好后点「复制链接」，生成带 `unit_refno`、`compare_a`、`compare_b`、`compare_autorun=1` 的直达 URL；保留 `gm_backend` 等已有查询参数，打开后可复现同一组版本与模型对比。
  - 浏览器未开放剪贴板（例如非安全上下文）时，链接仍会写入地址栏并给出明确提示，用户可从地址栏复制。
  - 验证：版本对比工具与面板单测 41 条全绿；ESLint 触及文件 0 错误。
- **校审单流转到 JH / SH / PZ 后三维视口不再空白：审核面板「只显示任务构件」按单元子树亮、没装就不动场景；第二份 `useModelGeneration` 对已画好的 BRAN 不再误报「1 个 refno 没有几何记录」** (2026-09-23，issue [#84](https://github.com/happyrust/plant3d-web/issues/84)，线上 `123.57.182.243` 单据 `FORM-C8049FC8F784`)
  - 现场：SJ 发起的单据模型清单只有 HVAC 支管 BRAN `24384_24935`（`/-CSV-S-1-H-7801`）。JH 嵌入打开后审核面板正常、视口一片空白、toast「[警告] 加载结束但未绘制实例（refno=24384_24935）：1 个 refno 没有几何记录」；SJ 自己那侧（设计端落点）正常。后端是好的：线上 `model/ensure` → `AlreadyAvailable` 2 实例，`model/records` 回 BEND `24384_24936` + STRT `24384_24939`（`owner` 都是 BRAN，BRAN 自己没有几何行——HVAC 支管没有隐含管子）。
  - 根因 ①：`ReviewPanel.syncTaskToViewer` 装完模型自动 `filterModelByTask()`——`scene.objectIds` 是 refno 状态表的键，`showModelByRefno` 装单元时给 BRAN 自己也建了占位，所以「任务 refno 在 objectIds 里」恒成立；随后 `setObjectsVisible(全部, false)` + `setObjectsVisible([BRAN], true)`，而 `setObjectsVisible` 只解 BRAN **自己**的对象（loader 把成员各按自己 refno 建对象、只把 TUBI 挂 BRAN 键）→ 管道 BRAN 只剩管子亮着（e2e 的 `24381_145018` 一直如此没人注意），HVAC 支管什么都不剩。根因 ②：`ModelTreePanel` 自己那份 `useModelGeneration`（`autoLocateRefno` 触发）对同一 BRAN：占位命中 → `getAABB([BRAN])` 空 → 「转入真实模型加载」→ loader 里成员已在 `loadedRefnos`、`toLoad=[BRAN]` → `noGeo=1, loadedObjects=0, skipped=2` → 收口不认这是「已加载」，报「没有几何记录」、回 `false`（树上也不勾）。`checkRefnoExists` 还不归一 `a/b`。
  - 改法：`useDbnoInstancesDtxLoader.resolveDtxRefnosByUnitRefno`（`resolveDtxObjectIdsByUnitRefno` 的 refno 版）+ `DtxCompatScene.getSubtreeRefnos(refnos)`（自己有对象才算 + owner 链落到它的已装构件；占位不算）；新纯函数 `components/review/taskModelFilter.ts` `applyTaskModelFilter(scene, taskRefnos)`：任务 refno 先解成子树里真正装进场景的 refno，一个都没装 → `task-not-loaded` **不动场景**，否则藏全部、亮「单元 + 子树」、飞 `getSubtreeAABB`；`ReviewPanel.filterModelByTask` 改走它。`useModelGeneration.showModelByRefno`：「已存在」分支 `getAABB` 空时再试 `getSubtreeAABB`（有成员就飞成员盒）；收口新增一档 `loadedObjects===0 && skipped>0 && mesh404===0 && 没几何的只有请求的根自己` → 「已加载 (gen-model)」、记 `loadedRoots`、回 `true`（`GenModelV1LoadTotals` 多一格 `noGeoRefnos`）；`checkRefnoExists` 归一 refno。
  - 验证：vitest 新 `taskModelFilter.test.ts` 5 例（单元亮子树 / 占位不算不动场景 / 叶子与多 refno 并集 / 盒回落 / 空场景）、`DtxCompatScene.getSubtreeAABB.test.ts` 4 → 7（`getSubtreeRefnos`：管道 BRAN 含自己、HVAC 支管只回成员且占位不算、叶子 / 空 / 非 refno）、`useModelGeneration.genModelV1.test.ts` +2（第二实例对已画好的 BRAN 回 `true`、飞成员盒、记已加载、无「没有几何记录」；范围里只有根自己仍照报）；`ReviewPanel.vue` 改动按 AGENTS.md 跑 5 套双胞胎面板回归；type-check 新增 0；eslint 触及文件 0 错误。
  - 上线复验（2026-09-24，`0dec493d` 经 deploy-ubuntu.yml run 35951124846 部到 `123.57.182.243`，`version.json 0dec493d` / `index-DARS-7AE.js`）：JH（jd）与 SH（sh）各以模型中心直领的 token 打开 `FORM-C8049FC8F784`（`workflow/sync?query`：`currentNode=jd`、`models=["24384_24935"]`），场景 47 条状态里有几何的只有 BEND `24384_24936` + STRT `24384_24939`，两者可见、0 被藏，`getSubtreeRefnos([BRAN])` 正解成这两个、`getSubtreeAABB` 有盒而 `getAABB` 为空；模型树日志 `Model already loaded: 24384/24935`（修前是 `Auto-load failed`），页面无「没有几何记录」文案、console error / warn 0；同一场景手动回放旧两步（藏全部 → 只亮 BRAN 键）可见几何立刻为空，按新逻辑亮子树即恢复。图与读数见 `docs/verification/review-task-model-filter-2026-09-24/README.md`。
- **节点版本视图撞上连 `model/versions` 都没有的旧服务端时照实说「要新版服务端」，不再露裸「HTTP 404 Not Found」** (2026-09-23，线上 `123.57.182.243` 版本查询 / 对比报 404 的排查结论)
  - 现场：线上前端是 main `a38bd354`（09-23 01:49 UTC 部的），后端却是 `deploy/backend-20260918` 分支的 gen-model `0.1.27+gc04a9e558`（09-18 10:09 构建，分叉点 `d8a0c4f9e`）——它有 `model/history/generate | query`，但 **没有** `model/versions`（`ef2284f12`）、`element/versions`（`6cb37395f`）、`node/versions`（`a382b2cf3`）、`element/attribute-history | attribute-diff`、`node/diff-summary` 六条路由（`git grep` 该分支 0 命中；线上 `GET /api/v1/{model,element,node}/versions` 都是无信封 404，`route_count 71` 与本机相同只是巧合）。前端对同一夹具在本机 `:8022`（`0.1.30+g0b2bf527b`）上 `model-version-compare` 4 例 + `node-version-view` 4 例 **8 passed 32.1 s**，代码本身没问题；线上面板却只写「HTTP 404 Not Found」，看不出是服务端缺路由。
  - 改法：`versionSource.listVersions` 第一页撞上无信封 404（`isMissingRoute`）→ 抛 `ModelVersionRouteUnavailableError('model/versions')`（服务端自己答的带信封码 404，如 `REFNO_NOT_FOUND`，原样抛）；`listElementVersions` 的回落 `unitOnlyTimeline` 因此也一并转成它。面板 `loadVersions` 的 catch 对这一类错误直说「服务端还没有 `model/versions`：版本查询 / 对比要带该路由的新版服务端，当前站点接的后端还是旧构建；后端升级前这里查不出任何版本」。`ModelVersionSource.listVersions` 端口注释同步。**真修法是换后端**：把 gen-model-refactor（≥ `a382b2cf3`；本机 `:8022` 跑的 `0b2bf527b` 六条都有）并进 `deploy/backend-20260918` 再走 `deploy-linux-ubuntu.yml`——那是后端仓的部署动作，本条不做。
  - 验证：vitest `versionSource.test.ts` 21 → 23（无路由 → `ModelVersionRouteUnavailableError('model/versions')` 且不含「HTTP 404」/ 带信封的 404 原样抛；`element/versions` + `model/versions` 双缺 → 同一个错误、各打 1 次）、`ModelUnitVersionComparePanel.test.ts` 24 → 25（错误框含「服务端还没有 model/versions」「新版服务端」、不含「HTTP 404」，时间线 / 范围开关不渲染，`listVersions` 未再打），四个版本相关 test 文件 78 过；eslint 触及 5 文件 0；type-check 新增 0（当前基线外的 3 条在 `instanceMapping.test.ts`，`d0cd5971` 带进来的既有账，与本条无关）。线上现状与改后对照（Playwright 开 `http://123.57.182.243/?unit_refno=24384_26480&compare_autorun=1`：`element/versions` 404 → `model/versions` 404 → 线上包错误框「HTTP 404 Not Found」；改后工作树 dev 直连同一线上后端 → 「服务端还没有 model/versions：…」，`pageerror` 都是 0）见 `docs/verification/model-version-compare-gen-model-v1-2026-09-18/README.md` §9 + `online-old-backend-0923/` 两图。教程 §1 前置条件补这一档。
- **左侧工具栏「测量」下拉 / 「查看工具设置」弹层开着时容器一变矮就重新落位，不再按旧容器顶出去** (2026-09-22，issue [#83](https://github.com/happyrust/plant3d-web/issues/83)，#80–#82 线上验收时顺手发现)
  - 之前 #81 的落位只在 toggle 打开那一刻算一次；弹层开着拖控制台分隔条 / 缩窗 / 折叠面板，容器矮了也不重算——线上 `a9358f09` cua 真机：高容器开的「查看工具设置」缩到 431 px 容器后仍 `max-height 476`、顶出容器 60 px；「测量」下拉同理不翻上、末两项重新被裁。
  - 现在 `.viewer-panel-container` 那个已有的 `ResizeObserver` 回调里顺手 `replaceOpenLeftToolbarPopups()`：哪个弹层开着就重跑它的 `placeLeftMeasureMenu` / `placeLeftSettingsPopup`。两个 place 函数量高度改用新导出的 `utils/dropdownPlacement.ts` `measureNaturalHeight(el)`——同步清掉元素上一轮的内联 `max-height` / `overflow-y` 量自然高度再恢复（同一 JS 任务内，不掉帧不闪），否则会拿已限高的高度越算越小 / 误判放得下。`resolveDropdownPlacement` 纯函数不动。
  - 验证：vitest `dropdownPlacement.test.ts` 6 → 8 例（`measureNaturalHeight` 清内联限高量、量完恢复 / 本无限高不多出样式）；eslint 触及两个 utils 文件 0，`ViewerPanel.vue` 只剩第 28 行既有那条；type-check 触及文件 0 新增。Playwright headless 拦截换包（本地 build 对线上后端，`docs/verification/pms-3d-review-integration-e2e.md` §6.3.1 做法）A/B：视口 1692×839（容器 567）打开 → 缩到 1692×659（容器 430）——线上旧包 `index-Bq92dgMb.js`：菜单仍 `top-0` 337→555 超出容器底 42 px、弹层仍 `max-height 475` 23→498 顶出 60 px；修后 build：菜单 `bottom-0` 155→373、弹层重算 `max-height 407` 91→498 都在容器内，放大回去菜单又向下开、弹层回 475；`pageerror` 0。图 `docs/verification/viewer-overlay-container-clip-2026-09-22/resize-83-{menu,settings}-{online,local}.png`，README §2.7。
- **房间层级树的直段行长出逐段眼睛（方案 B · T4，D5 (ii)）：只显 / 隐场景里那一段直管，对象级、不进 refno 状态；服务端 gen-model-model-cache ≥ `6ad84ca80`（`model/records` 记录一级的 `tube{ordinal, from, to}`）** (2026-09-22，ADR 0068 追记 ③)
  - 身份对上：`GeomInstQuery.tube?`（`genModelV1Api.ts`）→ `instanceMapping.tubeIdentityOf` 折进直管实例的 `uniforms.tube`（两端归一 `a_b`）→ `useDbnoInstancesDtxLoader` 登记 `tubeKey(BRAN, 段) → objectId`（`tubeObjectIdByKey` / 反向表，替换 / 回滚一起收）；`resolveDtxTubeObjectIdsByKeys` / `isDtxTubeSegmentLoadedAcrossAllDbnos` 跨库可查。与树里直段行的 `tubeKey` 是同一个键（服务端 T2 保证记录与树同一四元组）。
  - 对象级显隐：`DtxCompatScene.setTubeSegmentsVisible(keys, visible)` 按键只动那一个直管对象、回真正作用到的键，`isTubeSegmentVisible(key)` 读回；逐段隐藏记在 `dtxHiddenTubeKeys`（对象级覆盖表，`markDtxTubeSegmentsHidden` / `clearDtxTubeSegmentOverrides`），**不进 `objects` 的 refno 状态表**。`setObjectsVisible(refnos)` 与 `applyStateToRefnos` 真写了显隐的 refno 会按 BRAN 前缀清掉这层覆盖——refno 级动作仍是权威、整条覆盖。对象没装进场景就什么都不做、不记（没有「未加载先记下再回放」：那会与加载后 `setObjectsVisible(BRAN, true)` 打架）。
  - 抽屉（`SpatialResultTreeTubes.vue`）：直段行多一颗眼睛 `spatial-tree-tube-visibility`（三态：可见 / 单独藏起来 EyeOff + 行文字变灰 / 未装进场景画淡），`data-tube-loaded` / `data-tube-hidden` 供 e2e；`useSpatialQuery.toggleTreeTubeVisible` 回 `'applied' | 'tube-not-loaded' | 'unsupported'`，抽屉对 `tube-not-loaded` 提示「先对所属 BRAN 单元加载」。`useSceneGraphOps.setTubeSegmentsVisible` 直通（不合批）。
  - 房间页签：`tube` 节点不再只读（`ModelTreeRow.readOnly` 退役，`rowTitle` 留着），眼睛走 `useRoomTree.setVisible` 的直段分支（`setTubeSegmentsVisible`，回 `'tube-not-loaded'` 时 `RoomTreePanel` 提示）；勾选态先看覆盖表再看勾选表（`checkStateOf`），抽屉里藏起来的段页签里同样是暗的，藏一段后所属单元 / 祖先变半选；右键多「显示 / 隐藏」（逐段），隔离 / 加载仍是单元级；`isTubeSegmentLoaded(id)`、`RoomTreeOptions.tubeSegmentHidden / tubeSegmentLoaded` 注桩。
  - 验证：vitest `instanceMapping` +1 / `useDbnoInstancesDtxLoader` +1 / `DtxCompatViewer` +1 / `useSpatialQuery` +1 / `SpatialResultTree` 扩 1 / `useRoomTree` 扩 1 → 11 文件 176 过；type-check 新增 0；eslint 触及文件 0 错误；e2e 两份直段 spec 各扩一段（未加载点眼睛提示 → 单元加载 → 点眼睛 `scene.isTubeSegmentVisible=false`、所属 BRAN 的 refno 状态不动、别的段不受影响 → 单元级仅显示 / 眼睛整条覆盖并清掉逐段隐藏），账见 `docs/verification/spatial-room-hierarchy-tree-2026-09-20/README.md` §12。教程 §6.1「逐段眼睛」、ADR 0068 追记 ③、CONTEXT「直段行」、小计划状态改口。

- **房间层级树里列出直段（方案 B · T3 前端）：BRAN 单元下多一组只读直段行、各层计数句带「M 段直管」，抽屉与模型树「房间」页签同步；服务端 gen-model-model-cache ≥ `2aab735df`（`tubes=1`）** (2026-09-22，ADR 0068 追记 ②；小计划 `docs/plans/2026-09-21-room-tree-tube-segments-plan.md` D1–D7 全按推荐)
  - 起因：方案 A（09-21）只让三维里「管件带着直段走」，树上和计数里仍没有直段——直管没有 refno、不进空间索引。现在两条树请求恒带 `tubes=1`（老服务端不认就一切照旧），服务端折完管件后按树里出现的 BRAN 单元补它落在范围内、属于该房间的直段。
  - 抽屉树态（`SpatialResultTree.vue` + 新 `SpatialResultTreeTubes.vue`）：BRAN 单元展开后构件行之后列直段行「直管 · REDU → BEND · 141 mm」（无效直管「无效」小标、跨房「跨 N 房」；两端 refno / 距离 / 序号进 `title`），单元行尾「N 段直管」，房间 / 专业 / 单元类型 / 单元的 `title` 计数句改成「N 个构件 · M 段直管」，摘要「共 N 项（去重）· M 段直管 · K 间房」。计数格仍是构件数；直段不进「共 N 项」、不进复制 Refno / 加载的集合。直段行没有眼睛（D5 (i)）：点整行 / 箭头 = 选中所属 BRAN（`useSpatialQuery.focusTreeTube`：全局选中 + 查看器高亮 + 相机按服务端直段盒 mm → 场景坐标飞过去，不加载）。
  - 房间页签（`roomTreeNodes.ts` / `useRoomTree.ts` / `RoomTreePanel.vue`）：节点模型多 `tube` 节点（`tube:<房>:<单元>#<from>-<to>#<ordinal>`，`type: 'TUBI'`、名字「REDU → BEND · 141 mm」、没有 refno、`count: 0`），`ModelTreeRow` 多 `readOnly` / `rowTitle`（不画眼睛）；`refnosUnder` / `branUnitRefnosUnder` / `pendingLeafNodesUnder` 跳过它，眼睛对它无效；点行回所属 BRAN 的 refno、场景里选中 BRAN；聚焦按直段盒飞、不要求加载；右键只有「聚焦飞行 / 查看属性」；房间行与单元行的名字带「· M 段直管」。方案 A 的单元级动作一个不改。
  - 类型 / 端口 / 纯函数：`genModelV1Api.ts` `SpatialTreeTube` + 各层 `tube_count?` + `total_tube_count?` / `tubes_truncated?`；`genModelSpatialApi.ts` `SpatialTreeTubeNode` 同形；`spatialSource.ts` 映射（两端 refno 归一 `a_b`，没给的层不写）；`spatialTree.ts` 新 `tubeKey` / `tubeLabel` / `formatTubeLength` / `countPhrase` / `treeNodeTubes`，`mergeTreeLeaves` 补叶子时连 `tubes` 一起并。
  - 验证：vitest `spatialTree` +3 / `SpatialResultTree` +1 / `roomTreeNodes` +1 / `useRoomTree` +1 / `spatialSource` 扩 1 → 11 文件 163 过；type-check 新增 0；eslint 触及文件 0 错误；e2e 两份 spec 各 +1（抽屉：`nearby/tree` 带 `tubes=1`、直段行数 = 响应该单元 `tubes.length`、无效小标、摘要、点行选中 BRAN；房间页签：`rooms/{refno}/tree` 带 `tubes=1`、TUBI 行数 = 响应、只读无按钮、点行选中 BRAN、右键两项）同机 `--workers=1` **15 passed / 1 skipped**；真机 `:3111` + `:8027`（`2aab735df`）四步截图与账见 `docs/verification/spatial-room-hierarchy-tree-2026-09-20/README.md` §11。教程 §6.1「树里也列直段」+ §9 TUBI 行改口、ADR 0068 追记 ②、CONTEXT「直段行」。

- **批注处理状态拉取（`syncAnnotationReviewStates`）同参在飞合并 + 1.2 s 短窗复用：校审面板一进页对同一单据不再连发 10 次 `GET /api/review/annotation-states`** (2026-09-22)
  - 真机：JH 打开嵌入页，`ReviewPanel` 几个 watch（聚焦单据 / 当前任务 / 已确认记录恢复完）各自触发，1.3 s 内对同一 `form_id` 发了 10 次同参 GET（+845 / +1236 / +1238 / +1277 / +1759 / +1771 / +1789 / +1944 / +1954 / +2122 ms），回包一模一样。现在 `useAnnotationReviewStateSync.ts` 按 `form_id|task_id` 记一张表：同 key 还在飞就共用那份 promise；成功回包后 `ANNOTATION_REVIEW_STATES_FRESH_WINDOW_MS`（1200 ms）内同参再调直接复用；失败（抛错 / `success=false`）不进窗、下一次照常重发；`force: true` 绕开。只合并「取回包」，写 store 仍由每个调用方按自己的 U0 `shouldApply` 各自决定。
  - 新导出 `invalidateAnnotationReviewStatesCache(formId?)`：`ReviewCommentsTimeline` 提交处理动作（`annotation-states/apply`）成功后调一次，作废该单据的窗，免得面板紧接着 sync 把旧回包写回去、盖掉刚提交的状态。
  - 验证：vitest `useAnnotationReviewStateSync.test.ts` 5 过（新增 3：并发只发一次且各按守卫写 / 窗内复用、换 taskId 与 force 重发、窗外重发 / 失败不进窗与 invalidate 重发）；`src/components/review` 45 文件 469 过；eslint 三文件 0；type-check 新增 0。真机（本地 build 拦截换包，9446）：JH 侧 10 → **2** 次（+1053 / +2761 ms，第二次在窗外是后续 watch 正常再拉），SJ 侧 1 次，两侧行状态「已同意」与统计条「共 2 · 待处理 0 · 已处理 0 · 已通过 2」不变。

- **批注表格统计条改三颗药丸（待处理 / 已处理 / 已通过，相加 = 共 N）；设计侧「批注处理」面板打开时也拉一次批注处理状态，不再把已同意的批注全显示成「待处理」** (2026-09-22，09-21 真手画 TC-3 暴露的 §5.1 第 4 条 + 09-22 复验时发现的 4b)
  - 统计条原来只统 `pending` / `fixed`，已同意 / 已驳回 / 不需解决 哪都不进，终态两条都「已同意」时显示「待处理 0 · 已处理 0」。现在 `AnnotationTableView` 复用 `buildAnnotationWorkspaceSummary`（设计面板五张卡同一份计数），口径同 `isAnnotationActionableForRole`：待处理 = pending + rejected（要设计动手）、已处理 = fixed + wont_fix（设计已处理、等校核定）、已通过 = approved；三颗药丸各带 `data-testid="annotation-table-summary-{pending,handled,approved}"`。
  - `DesignerCommentHandlingPanel` 之前从不请求 `annotation-states`（只有 `ReviewPanel` 调 `syncAnnotationReviewStates`，点开某条详情时 `ReviewCommentsTimeline` 才单条拉），设计侧整页看到的都是本地默认的「待处理」、「已修改 / 不需解决」按钮照样可点。现在聚焦单据 / 当前任务一变就拉一次：外部 PMS 嵌入按 form 维度（SJ / JH 内部 taskId 可能不同），内部任务且单据一致时带 taskId；带 U0 回执守卫，请求期间切了任务不写。
  - 验证：vitest `AnnotationTableView.test.ts` 39 过（新增 1b 三药丸相加）、`DesignerCommentHandlingPanel.test.ts` 19 过（新增 2：打开即拉 + 任务切换再拉 / 外部嵌入不带 taskId）、`src/components/review` 全部 44 文件 464 过；eslint 四文件 0；type-check 新增 0。真机：本地 build 用「拦截换包」在 9446 headless 上跑 SJ / JH 两侧（`FORM-CB658BB5921A`，服务端两条均 fixed/agreed）——修前 JH「共 2 · 待处理 0 · 已处理 0」、SJ「共 2 · 待处理 2 · 已处理 0」且整页 0 次 `annotation-states` 请求；修后两侧都是「共 2 · 待处理 0 · 已处理 0 · 已通过 2」、两行「已同意」，SJ 侧请求 1 次。做法与读数见 `docs/verification/pms-3d-review-integration-e2e.md` §5.1 第 4 条、§6.3.1。

- **版本对比 09-21 收口十笔的真机 / e2e 补齐：两份 spec 补断言 + 多单元一条新用例，三档显卡各跑一遍全绿；教程配图** (2026-09-22)
  - 09-21 那条线（时间线两个勾选 / 每行「定位」/ 折 20 行 / 容器 URL 直达 / 多单元一起进三维 + 阈值确认 / 换组分屏保持 / 软渲染退回）只过了单测。今天 `:8022` 用同一 `a382b2cf3` 构建重起后先按原 spec 跑（6 passed），再补：`model-version-compare-gen-model-v1.spec.ts` 分屏后读 `__modelUnitVersionCompare.splitOutline`，按 `isSoftwareRendererName` 判该走合成器还是直接 render、面板那一句露不露；`node-version-view-gen-model-v1.spec.ts` 容器用例加「只看自身变的」/「只看几何变的」的行数（全表 299 → 5 / 297，A / B 两行永远留着）与每行「定位」的可点 / 置灰 / title，装好组后 B 版已删的构件也能定位（相机真飞）；**新第三条**：PIPE `24384_23225` `compare_a=300&compare_b=380` URL 直达自动切「所有子节点」落模型对比 tab 即停 → 总按钮一起装 5 个单元（进度卡、A / B 卡各列 2 个不存在的单元、五个组按钮「三维中 · 只看这组」）→ 分屏后点一组「只看这组」分屏仍在 → 退出 generate 8 / DELETE 8。阈值确认框 e2e 到不了（ams8000 凑不出 > 20 组），只在单测里。
  - `playwright.config.ts` 新认 `PLAYWRIGHT_GPU=1`（ANGLE → D3D11）/ `PLAYWRIGHT_SOFTWARE_GL=1`（ANGLE → SwiftShader）两个开关进 `launchOptions.args`；不给就是从前的行为。本机 Chrome 新 headless 缺省就拿到真显卡，要看软渲染那条路得显式开后者。
  - 验证：dev `:3111` + `:8022`（`0.1.27+ga382b2cf3`，内存库）三档各一遍——Chrome 缺省 **7 passed 28.9 s**、`PLAYWRIGHT_GPU=1` **7 passed 28.9 s**（`compositor true`，RX590）、`PLAYWRIGHT_SOFTWARE_GL=1` **7 passed 29.0 s**（`compositor false`，那一句带 SwiftShader 串）；pageerror 0；ESLint 三文件 0。图与账 `docs/verification/model-version-compare-gen-model-v1-2026-09-18/closeout-0922/`，README §8.3 追记 / §8.5；收口计划 §8 末追记。教程 `MODEL_VERSION_VIEW_TUTORIAL.md` 嵌 10 张真机图（`docs/guides/images/model-version-view/`）。仍欠：~~P2-c 成员 / owner 真差（后端 `attribute_diff.rs` 未提交）~~（下一条）、设计稿 S4 注 5 / 注 6 改口。
  - **P2-c 也收了（15:3x–15:4x，用户拍板拿后端工作树编一份换到 `:8022`）**：`element/attribute-diff` 真机——叶子净差表 `data-source=server`、表底「取数：服务端 element/attribute-diff…」、这版服务端把 `SPAMAP` 标成戳（缺省不列、勾「含戳」才出）；容器子树 573 → 628 点开 EQUI 24384_24776「成员 新增 1（24384_26495）」、ZONE 24384_24775「属性一字没差，只有成员表 / owner 动了」+「成员 新增 1」，不再有「折出来的」那句。e2e：叶子那条按服务端有无路由断言 `server` / `folded` + 戳缺省不列；**新第四条**（没路由就跳过）逐行拿真差、挑成员 / owner 有差的点开断言。两份 spec 对这台 **8 passed 31.6 s**。计划里「BRAN 24384_23257 应出『成员重排』」不成立（两条路由都说 (573, 628] 没动成员，是计划写错了段）。后端那半仍未提交，`:8022` 现在是它工作树的 `.dirty` 快照（README §5.5）。
  - **设计稿 S4 注 5 / 注 6 也改口了（15:5x）**：`plant-10/design/node-version-history.pen` 注 5「去留待拍板」→「留，软渲染自动退回直接 render（P3-c）」、注 6「一次一个单元 / 分屏回单视口（未动）」→ 总按钮 + 进度 + 阈值确认（P2-a / P2-b）、换组分屏保持（P3-b），分屏 Footnote 同步；只重导 S4 一帧 `docs/plans/2026-09-18-node-version-view-design/S4-3d-linkage-live.png`。09-21 收口计划至此全部收完。

- **最近点测量向导卡（`MeasurementWizard`）不再左半张被查看器容器裁掉：位置只在组件里定、顶部居中、限宽 480 px** (2026-09-22，issue [#82](https://github.com/happyrust/plant3d-web/issues/82)，#81 验收时顺手发现)
  - 组件 scoped CSS 是居中写法 `left: 50%; transform: translateX(-50%)`，宿主 `ViewerPanel` 却用内联 `style="left: 12px"` 把它挪到左上角——覆盖了 `left` 没覆盖 `transform`，卡向左平移了自身一半；又没有 `max-width`，「管-管」那句 70 字的提示把卡撑到 650–750 px，左半张（标题、图标、提示开头）画在 `overflow: hidden` 容器外面，还压住左侧工具栏顶上的按钮。任何容器宽度都裁：1366×768（容器 666）裁 315 px、1024×700（容器 324）裁 144 px。
  - 现在组件自己定位、宿主删掉内联 `style`：`top: 12px; left: 64px`（贴左侧工具栏右边、不压它）`; right: 12px; width: fit-content`（永远在容器里）`; min-width: min(300px, calc(100% - 76px))`（超窄容器不越右边界）`; max-width: 360px`、正文 `overflow-wrap: anywhere`、`z-index: 940`。不放顶部居中：cua 真机验收发现居中的卡在 825 px 查看器里会和右上的空间查询抽屉重叠 219 px、卡右侧按钮压在抽屉上点不到，改贴工具栏后 360 宽的卡从 64 到 424 刚好落在工具栏（右 57）与抽屉（左 433）之间。
  - 验证：Playwright headless dev `:3111` + `:8027`，工具栏「测量」→「管-管」，改前内联回灌同页同容器对比——修后 1366×768 卡 414→774（360 宽）、1024×700 卡 414→662（248 宽、随窄容器缩）两档都在容器内不裁、`pageerror` 0；cua 真机（抽屉同时开）卡 64→424 不撞工具栏 / 抽屉、「取消测量」可点；eslint `MeasurementWizard.vue` 0。图 `docs/verification/viewer-overlay-container-clip-2026-09-22/wizard-01-before-*.png` / `wizard-02-after-*.png` / `wizard-03-beside-open-drawer.png`，README §2.5 + §2.6（#80/#81/#82 共处一屏的回归）。

- **左侧工具栏「测量」下拉菜单在矮查看器里按剩余空间向上翻，不再被容器底边裁掉「管-墙/柱」「管-管」** (2026-09-22，issue [#81](https://github.com/happyrust/plant3d-web/issues/81)，#80 验收时顺手发现)
  - 菜单原来固定 `absolute left-full top-0` 从按钮顶往下开；工具栏 `top-1/2` 居中后「测量」按钮落在容器下半部，7 项 ≈ 217 px 的菜单在 416 px 高的容器里 `按钮顶 330 + 217 > 容器底 499`，末两项只露半行、点不到。它挂在按钮的 `.relative` 包裹里，百分比 `max-h` 只能相对那 36 px 解析，#80 那套「按容器算 `max-h`」对它无效。
  - 现在新增纯函数 `utils/dropdownPlacement.ts` `resolveDropdownPlacement({ anchorTop, anchorBottom, containerTop, containerBottom, menuHeight, margin = 8 })`：下方放得下向下开（`top-0`）；否则上方放得下向上翻（`bottom-0`，菜单底对齐按钮底）；两头都放不下选空间大的一侧并限高 + `overflow-y: auto`。`ViewerPanel` 打开菜单时先按缺省渲染一帧量自然高度，`nextTick` 后按 `.viewer-panel-container` / 按钮的 `getBoundingClientRect` 落位；7 个菜单项加 `shrink-0`（限高滚动时不被压扁）；菜单加 `data-testid="left-measure-menu"`。
  - 左侧工具栏另一个弹层「查看工具设置」（`toolbarSettingsOpen`）同法接入 `resolveDropdownPlacement`：它挂在工具栏最底的齿轮上、内容 648 px 高，原来硬 `bottom-0` 无限高、矮容器里顶部溢出 ≈232 px；现按剩余空间判向、超高就限高 + `overflow-y: auto`，加 `data-testid="left-settings-popup"`。工具栏其余是显示 / 隐藏 / X-ray / 定位等单键（只有 hover 提示气泡、无弹层），不涉及。
  - 验证：vitest `dropdownPlacement.test.ts` 6 例（向下 / 翻上 / 边界差 1 px / 两头放不下限高两侧 / margin 与负空间钳位 / 缺省值）；eslint 新文件 0、`ViewerPanel.vue` 只剩第 28 行那条既有的；type-check 触及行 0 新增。cua-driver 真机（同 #80 那台：CSS 视口 1692×826、容器 83→499）：点「测量」→ 菜单 149→366 `bottom-0` 向上翻、不限高、7 项 `elementFromPoint` 全命中，真点末项「管-管」→ 进入向导；点齿轮→「查看工具设置」自然高 648 → `bottom-0` 限高 399 滚动、落在容器内 8→408、末行可点。图 `docs/verification/viewer-overlay-container-clip-2026-09-22/cua-menu-01…02-*.png`、`cua-settings-popup-capped.png`，README §2.4。顺手看到：`MeasurementWizard` 向导卡左边被裁一截，见 [#82](https://github.com/happyrust/plant3d-web/issues/82)（同日修）。

- **空间查询抽屉下半截不再被查看器容器裁掉：面板最大高度改按容器算，滚到底能看到最后一行；「构件最近点测量」浮层同法收口** (2026-09-22)
  - 抽屉根节点原来是 `absolute top-24 max-h-[82vh]`——`82vh` 按浏览器视口算，可它挂在 `.viewer-panel-container`（`height: 100%; overflow: hidden`）里，容器上有 Ribbon、下有控制台，比视口矮一大截：`top 96px + 82vh` 超出容器的那一截被裁掉，内部滚动条按完整面板高算、`scrollTop` 已到底，最后一段（含滚动条下端、结果树末尾几行）却画在容器外面，看不见也点不到。真机回灌旧值复现：1366×768 面板底 809px vs 容器底 581px（超 228px）、1280×1000 超 189px。
  - 现在 `max-h-[calc(100%-7.5rem)]`（绝对定位元素的百分比 `max-height` 相对包含块 = 查看器容器；7.5rem = `top-24` 6rem + 1.5rem 底边距），面板仍按内容长高、只是上限改成「容器高 − 上下留白」，短内容时外观不变。`ObjectMeasureDrawer`（`top-[120px]`，原来根本没有 max-h、正文也不滚）同法 `max-h-[calc(100%-9rem)]` + 正文 `min-h-0 flex-1 overflow-y-auto`，矮容器里「重置选择 / 结束测量」两颗按钮不再被裁。`PipeDistanceDrawer` 本就 `top-0 bottom-0` 贴容器、`AnnotationOverlayBar` 是 `fixed` 配 `100vh`，都对；`MeasurementWizard` 内容只一行不用管。
  - 验证：vitest `SpatialQueryDrawer.test.ts` 37 过 + `useDtxTools.objectMeasure.test.ts` 6 过；eslint 两文件 0；tailwindcss CLI 探针确认产出 `max-height: calc(100% - 7.5rem)` / `calc(100% - 9rem)`。真机 dev `:3111` + gen-model `:8027`（AMS 7997）：范围查询 · 手输坐标 · 半径 3 m · 展开结果，修后 1366×768 面板底 557 < 容器底 581、1280×1000 面板底 786 < 容器底 810，滚到底后 `elementFromPoint` 命中面板内元素，`pageerror` 0。**cua-driver 真机真点**（Chrome 152，CSS 视口 1692×826、容器 416 px 高，改前 = 文件临时回 HEAD 让 HMR 热替换）：构件最近点抽屉改前 451 px 超出容器 155 px、真点「结束测量」屏幕位置落在控制台抽屉不关 → 改后 272 px 内缩 24 px、正文可滚、真点「结束测量」抽屉关闭；空间查询抽屉改前 82vh 677 px 超出 357 px → 改后 296 px 内缩 24 px，真点底部房间行「显示」触发 `showModelByRefnos` 加载 19 个构件。图与几何读数 `docs/verification/viewer-overlay-container-clip-2026-09-22/`（README 表）；issue [#80](https://github.com/happyrust/plant3d-web/issues/80)。顺手发现：左侧工具栏「测量」下拉菜单在矮容器里同样被裁掉末两项，见 [#81](https://github.com/happyrust/plant3d-web/issues/81)（同日修）。

- **校审「待保存证据」卡在画布等拖拽时让路；「不需解决」/「驳回」的备注框不再写「可选」** (2026-09-22，09-21 真手画批注回路 TC-3 暴露)
  - 「待保存证据」停靠在批注浮层栈底时正好压在画布中部，画云线拖轮廓的起点落在它上面就变成选中卡片文字、云线不出也不报错。现在 `AnnotationOverlayBar` 算一个 `canvasDragArmed`（云线锚点已就绪 / 矩形 OBB 框画 / 框选目标 = 画布正等一次拖拽），经 footer 作用域插槽交给 `ReviewConfirmation`：为真时本卡 `pointer-events: none` + 半透明 + 一行「正在绘制：本卡已让路…」，拖拽直接落到底下画布；浮层栈容器改成本身不接 pointer 事件、各卡自己接（否则放行的卡会被容器兜住）。右下角浮动版（批注浮层不在时）自己看工具模式对 OBB / 框选兜底。
  - 设计「不需解决」与校核「驳回」一直要求先填原因（不填只弹 toast），但 textarea 占位符写的是「可选」。现在占位符跟所选动作走：未选时「处理备注（已修改可不填；不需解决必填原因）」/「决定备注（同意可不填；驳回必填原因）」，选了必填动作写「（必填：…）」并在框下给一行「「不需解决」需先填写原因，才能提交处理结果」（驳回同理），框描黄、`aria-required`、提交按钮 `title` 同文；前缀「处理备注」/「决定备注」不变，按占位符子串定位的自动化不受影响。toast 拦截照旧。
  - 验证：vitest `AnnotationOverlayBar.test.ts` +1（锚点就绪 / 框选目标放行、清掉恢复、文字模式不放行、栈容器与主工具栏的 pointer-events 类）、`ReviewConfirmation.test.ts` +1（props 与工具模式两条路、提示、恢复）、`ReviewCommentsTimeline.test.ts` +1（设计 / 校对两侧占位符与提示切换）→ 3 文件 32 过；type-check 基线外 0 新增；ESLint 触及文件只剩 `ViewerPanel.vue:28` 那条既有的。**真机未复验**（改动未部署到 123.57.182.243，headless 复跑要先构建）。教程《三维校审批注与处理留痕操作教程》§七两处占位符改口；测试案例 `pms-3d-review-integration-e2e.md` §5.1 第 1、3 条对应。

- **房间层级树里的管件带直段：抽屉加载命中的管件按整条 BRAN 装，单元级显隐 / 隔离 / 仅显示连直管一起** (2026-09-21，ADR 0068 追记)
  - gen-model 把 BRAN 的隐式直管（TUBI）全挂在 **BRAN 自己的 refno** 上（直管没有独立 refno），空间索引里一条 TUBI 都没有，两棵树的叶子只有管件。改前抽屉「加载 / 加载未加载」只画命中的管件 refno——弯头、焊口悬空没有管；单元级「隔离 / 仅显示 / 眼睛」的 refno 集里也没有 BRAN 自己，直管被当「别的」XRAY / 隐掉。模型树「加载模型」走的是生成根那条链，整条 BRAN 一直是齐的——三处不一致。
  - 现在（用户 2026-09-21 拍板方案 A，只改前端）：新 `composables/deliveryUnitScene.ts` 只读 gen-model 记录缓存——`branOwnerOfLoaded(refno)` 认管件所属 BRAN（`owner_noun == BRAN`，HANG / EQUI 根没有直管不扩）、`deliveryUnitSceneRefnos(bran)` = BRAN 自己 + 这一根缓存里的全部构件（含范围 / 房间外的）。① 抽屉批量加载（`batchLoadSpatialQueryRefnos`）装完命中项后按属主再装一批 BRAN 整体并置可见——记录已在缓存里、不多打接口，装进来的不算命中、不进 loaded / unloaded 计数；② 抽屉「仅显示 / 隔离」（单元级及以上，动作的 refno 集盖住单元列出的全部叶子才算整个单元，`spatialTree.branUnitRefnosCoveredBy`）与「全部显示 / 隐藏 / 隔离结果」（树里全部 BRAN 单元）都带上 BRAN 整体，隐掉的那一侧也带（不留没有管件的光管）；③ 房间页签单元级及以上的眼睛 / 显示 / 隐藏 / 隔离同样（`roomTreeNodes.branUnitRefnosUnder` + `useRoomTree.collectSceneRefnos`）。构件行的眼睛 / 定位、「加载模型」的计数不变。`sceneCompanions` 两处都可注桩。
  - 验证：vitest `deliveryUnitScene.test.ts` 新 4 例、`spatialTree` +1、`roomTreeNodes` +1、`useRoomTree` +1（既有 2 例断言改口）、`useSpatialQuery` +3（既有 1 例改口）→ 空间 / 页签相关 13 文件 163 过；type-check 基线外 0；eslint 触及文件 0。真机 `:3111` + `:8027`（AMS 7997）五步：抽屉「加载」单元 `/Copy-of-1RCS0307-1R90004`（11 个命中管件）→ BRAN 24381_148125 名下 13 段直管 + 范围外 9 个管件一起进场景；「隔离」它 → 直管实体、房间页签装的另一条 BRAN 24381_105030（22 段直管）XRAY；「全部隐藏」→ 直管随之隐、另一条不动；房间页签单元「隔离」/ 眼睛 → 22 段直管跟着实体 / 隐藏，构件行眼睛只隐自己；`pageerror` 0。图与账 `docs/verification/spatial-room-hierarchy-tree-2026-09-20/ui/tubing-01…05-*.png`、`tubing-summary.json`，README §9。

- **版本对比分屏的描边合成器留着，认出软渲染（SwiftShader / llvmpipe / Microsoft Basic Render Driver）就自动退回直接渲染** (2026-09-21)
  - 09-21 上午量过：合成器每格固定 +0.8–1.1 ms，真显卡上分屏仍 60 fps，但软渲染（远程桌面 / 虚拟机 / 无驱动、缺省 headless）下分屏只剩 11 fps、直接 render 60 fps。现在 `utils/three/webglRendererInfo.ts` 读 `WEBGL_debug_renderer_info` 的显卡串（读不到按真显卡处理），软渲染时分屏每格直接 `renderer.render`——选中的环境构件按选中色显示、没有描边，帧率优先；真显卡照旧两格都描边。按上下文定一次、缓存；`localStorage['plant3d-web.viewer.splitOutline'] = 'compositor' | 'direct'` 可强制（排障）。
  - 就位后运行态多一格 `splitOutline { compositor, renderer }`（`__modelUnitVersionCompare.splitOutline` 同），面板分屏摘要下软渲染时照实说一句（`model-unit-compare-split-direct-render`）。
  - 验证：vitest `webglRendererInfo.test.ts` 新文件 2 例（名字识别 / 扩展与回落 / 抛错当不知道）、面板 +1（软渲染说一句、真显卡 / 单视口不露）→ 版本对比相关 10 文件 102 过；type-check 基线外 0 新增；ESLint 触及文件只剩 `ViewerPanel.vue:28` 那条既有的。**真机未跑**（`:8022` 未起）。README §8.3 追记；收口计划 P3-c（D6）。

- **版本对比：容器下变了的单元可以一起进三维（总按钮 + 进度「正在生成历史投影 n / m」），超过 20 个或服务端说要确认时先弹确认框** (2026-09-21)
  - 以前 `所有子节点` 的模型对比只能逐组「在三维中对比」、一次装一个单元（设计稿 S2 画的是一颗总按钮）。现在不止一组时分组列表上方多一颗「全部变了的单元一起进三维」（`model-unit-compare-run-groups`，注「N 个单元 · 约 M 份历史投影」）：按份（单元@sesno，tombstone 侧不算）并发 ≤ 2 去 `history/generate`，进度卡 `model-unit-compare-progress`「正在生成历史投影 n / m · 正在装的那几份」，装完一发 `open`——`before` / `after` 是各单元并起来的一侧（`mergeModelUnitVersionSides`：entries 合表、refnos 拼接、身份借容器、每个单元都不存在才整侧 tombstone）、`rows` 拼起来、`units[]` 各自一份、`unitRefno` 是容器；ViewerPanel 环境里按每个单元根整单元藏（`collectModelUnitTargetObjectIds` 接一串根），`__modelUnitVersionCompare.units`。四态着色 / 角标 / 「三维只看差异」/ 分屏拾取 / 点 A / B 构件读那一版（`attributesAt` 按 refno 找它属于哪份几何）对多单元同样成立；树差异模式每单元各折一份拼起来（B 侧 tombstone 的单元根也进树）。
  - 面板：运行态卡「N 个单元 · <容器> 下」，A / B 卡列出这一侧不存在的单元（「1 个单元该版本单元已删除：…」），几何差异摘要标题「N 个单元 · 几何差异（…）」，被装的组都标「三维中」（多单元时「三维中 · 只看这组」，点它 = 只看那一组）。单单元 `open` detail 与从前逐字相同（不带 `units`）。
  - 确认框（`model-unit-compare-confirm`，设计稿 S2b ②）：超过一次装载上限 `MODEL_UNIT_COMPARE_MAX_UNITS = 20` 个、或服务端 `needsConfirm`，先问「全部生成 / 先装变化最大的 20 个（`pickMostChangedGroups`：按 added + deleted + modified 排，noop 不算）/ 取消」；A / B 或范围一换、换节点重载，没答的框一并收掉。差异摘要下那行 `needs_confirm` 提示改口。
  - 半路失败 / 被更新的请求作废：本次已取到的几份几何都还回去（不再漏快照）。验证：vitest `modelUnitVersionCompare.test.ts` +2、`ModelUnitVersionComparePanel.test.ts` +2（并发与进度逐步放行、两侧并起来、A / B 卡注脚、只看这组；22 组先问 / 取消 / 先装 20 / needsConfirm 全部）→ 版本对比相关 9 文件 99 过；type-check 基线外 0 新增；ESLint 触及文件只剩 `ViewerPanel.vue:28` 那条既有的。**真机 / e2e 未跑**（`:8022` 未起）；e2e 容器那条加了「不止一组且 ≤ 20 就点总按钮」的守卫段。收口计划 P2-a / P2-b（D3「做，上限 20」/ D4「绑定」）。

- **节点版本面板的时间线缺省只列最近 20 版，更早的折成一行「加载更早 n 版…」点开全列** (2026-09-21)
  - 叶子 53 版、容器子树 298 版以前一次全列，面板要滚很久才到 A / B 按钮和两个 tab。现在照设计稿 S1：只画最近 20 行，底下一行「加载更早 n 版…」（`data-testid="model-unit-compare-timeline-more"`，`data-hidden` = 折起的版数）点开全列；**取数不变**（版本表早已整表取回，点开不再请求服务端），「本范围 n 版 · 仅属性 m」仍按全表数。
  - 画出来的是从最近那一版起**连续的一段**：被选为 A / B 的行一定在里面——URL `compare_a` / 「与上一版比」把 A 选到很早的会话时，切点顺延到它、它之后的全露出来，只折它之前的。点开后切范围 / 勾筛选不折回，换节点重载才折回。纯函数 `sliceNodeTimelineRows`（`utils/nodeVersionTimeline.ts`），`NODE_TIMELINE_INITIAL_ROWS = 20`。
  - e2e 两个 spec 数全表前先点开那一行（不够 20 行就没这一行，等 3 s 当没折）。验证：vitest `nodeVersionTimeline.test.ts` +2、`ModelUnitVersionComparePanel.test.ts` +1（两文件 37 过）；type-check 基线外 0 新增；ESLint 触及文件 0。**真机 / e2e 未跑**（`:8022` 未起，`:3111` 在但连的是它）。收口计划 `docs/plans/2026-09-21-node-version-view-design-sync-and-gap-closure-plan.md` P1-c（D2 选「只改展示」）。

- **版本对比：容器的 `compare_a / compare_b` URL 直达；从管道逐组进三维时分屏不再每组掉回单视口** (2026-09-21)
  - 容器（PIPE / ZONE 等）没有自己的几何可跑，`compare_autorun=1` 到这儿以前直接停、URL 那对被忽略。现在把那对套到时间线上：本范围里有就选上，只有子树里有就先切「所有子节点」，再落到模型对比 tab 看分组即停（不跑对比、不装几何）；哪个范围都没有就提示原文、范围与缺省 A / B 不动。
  - 换单元 / 换版本重开 = 面板先 `close` 再 `open`，视口以前每次都回缺省单视口。现在 `open` 事件带上一轮就位运行态的 `viewMode`（`ModelUnitVersionCompareOpenDetail.viewMode?`），ViewerPanel 就位后照它切（缺省单视口不做事，测量工具等照单视口→分屏那条路收）。
  - 验证：vitest `ModelUnitVersionComparePanel.test.ts` +2（20 过）；type-check 基线外 0 新增；ESLint 触及文件只剩 `ViewerPanel.vue:28` 那条既有的。**真机 / e2e 未跑**（dev `:3111` 未起）。README §8.4 末两条与 plan §11.1 末句改口；收口计划 P3-a / P3-b。

- **节点版本面板补齐设计稿两处：时间线「只看自身变的」筛选 + 属性对比 tab 每行「定位」** (2026-09-21)
  - 「只看自身变的」（设计稿 S2）只在「所有子节点」下露出：子树里别的构件动了、节点自身记录没动的会话不列；只改了属性的会话算自身变过、照列；被选为 A / B 的行永远留着；自身列未知（旧服务端只给单元那一列）时置灰不筛。与「只看几何变的」可叠加。两个勾选的筛法收成纯函数 `filterNodeTimelineRows`（`utils/nodeVersionTimeline.ts`）。
  - 「定位」（设计稿 S3）：「所有子节点」下属性对比 tab 有变的构件清单每行一颗，走版本对比事件的 `focus`——三维里装着 A / B 时飞到隔离图层里的它（幽灵也找得到）；没装时 `ViewerPanel.focusModelUnitVersionCompare` 新增回落：到主图层（环境模型）里找同一 refno（`o:<refno>:` 前缀）再飞，哪儿都没有就不动相机。B 侧已删且三维里没装 A / B 时按钮置灰（当前会话里已没有它）。点「定位」顺手激活三维查看器面板，不展开那一行。
  - 验证：vitest `nodeVersionTimeline.test.ts` +2、`ModelUnitVersionComparePanel.test.ts` +2（两文件 32 过）；`node scripts/type-check.mjs` 基线外 0 新增；ESLint 触及文件只剩 `ViewerPanel.vue:28` 那条 HEAD 就有的。**真机未跑**（dev `:3111` 未起）。收口计划 `docs/plans/2026-09-21-node-version-view-design-sync-and-gap-closure-plan.md` P1-a / P1-b。

- **空间查询选了房间就是一棵「房间层级树」，结果区剪成一排图标 + 单行；模型树新增「房间」页签浏览同一棵树** (2026-09-20 / 21，ADR 0068)
  - 之前抽屉「范围 / 距离查询」的结果只有平铺分组 + 分页，命中属于哪间房、哪个最小交付单元看不出来；结果区堆了九个文字按钮、三行卡片和两行长提示；模型树的 ROOM 页签随 legacy 退役一起删了。现在：
    - **抽屉树态**：「更多条件」里选了 ≥ 1 间房再执行，服务端一次聚合 `GET /api/v1/spatial/nearby/tree`（`rooms=` 必填，不分页、按 refno 去重、叶子随树内联、超过 5000 个放置改为按单元 / noun 组另取），结果区换成 房间 → 专业 → 最小交付单元类型 → 单元 → 构件 五层，不属任何单元的构件归专业下「其他构件」按 noun 分；横跨多间房的构件每间房下都出现、标「跨 N 房」、总数只算一次；每层悬停出 加载 / 仅显示 / 隔离；树态下房间列表 / 分页 / 「按专业 | 按库」开关不再出现。清掉房间回平铺。
    - **结果区剪辑**：九个按钮收成一排七个图标（加载未加载 · 全显 / 全隐 · 隔离 / 恢复 · 复制 Refno 点开二选本页 / 全部 · 清空），构件行三行卡片改单行 `refno · noun · 距离`（未加载灰字，名字有就替代 refno 显示），查询中心并进摘要第二行，覆盖面提示缩成一句、全文进 title；「加载当前页」并进「加载未加载」（平铺态只补本页、树态补整棵树）。
    - **模型树「房间」页签**：PDMS / 房间 两页签，房间页签把在册房间平铺一层（`GET /api/v1/spatial/rooms`，房号自然序 + 搜索框），展开一间房吃 `GET /api/v1/spatial/rooms/{refno}/tree`（房间自己的包围盒为范围）展成同一棵五层树；行是模型树的行——眼睛切显隐、勾选由子构件推导，右键 聚焦 / 隔离 / 显隐 / 加载模型（N 个构件，> 200 先确认）/ 查看属性；没生成过面板模型的房间展开时一句原因；两棵树常驻，切页签状态不丢。上次停在哪个页签记在 localStorage（刷新回来还在那一页）；查看器 / 抽屉 / PDMS 树里选中一个构件，若它在页签里已展开过的房下，页签自动展开到它、选中并滚到可见（不为它去拉没展开的房）。
  - 验证：vitest 空间 6 文件 + 页签 2 文件 128 passed；type-check 基线外 0；eslint 0；e2e `spatial-query-gen-model-v1-ui.spec.ts` 9 passed / 1 skipped；真机 `:8027`（`gen-model-model-cache@65dacd576`，AMS 7997）：HTTP 金样 38 / 38、抽屉树态 R432 1055 / 两房去重 1056、剪辑四图、房间页签十步逐层 = `rooms/24381_35580/tree`（1298 / 5 / 1293 / BRAN 28 单元 226 / EQUI 45 单元 1067），见 `docs/verification/spatial-room-hierarchy-tree-2026-09-20/README.md` §3–§6、§8。设计稿 `ui/空间查询/room-hierarchy-tree.pen`；计划 `docs/plans/2026-09-20-spatial-room-hierarchy-tree-plan.md`、`docs/plans/2026-09-21-model-tree-room-tab-pr-d-closeout-plan.md`。

- **属性对比的「属性净差」改接 `element/attribute-diff`：A / B 两端直接读终态，成员 / owner 给真差；旧服务端回落到折时间线** (2026-09-21)
  - 之前「仅自身」的属性对比与「所有子节点」下点开一个构件，都是把属性变化时间线在 (A, B] 里逐会话 before / after 折成净差——改过又改回去的会被算成变化，成员增删 / 重排与 owner 改挂只能说「动过」。现在先问服务端 `GET /api/v1/element/attribute-diff?dbnum&refno&a&b`（ADR 0066 列的第四条路由：两端各钉一个会话、同一个属性渲染器两端各出一次字），`kind` created / modified / deleted / unchanged，`impact` 与版本表同一词表，`members` / `owner` 是两端的真差；服务端没有这条路由（无信封 404）记一次、回落到折时间线，表底写明取数口径。
  - 端口 `ModelVersionSource.attributeDiff` + 类型 `ModelAttributeDiff`（`ports.ts`）；v1 适配器 `attributeDiff` → `ModelVersionRouteUnavailableError('element/attribute-diff')`；面板两条来路归一成 `AttributeNetDiffView`（`viewFromAttributeDiff / viewFromFold / emptyNetDiffText`，`utils/nodeVersionTimeline.ts`）。
  - 验证：`versionSource.test.ts` +1（回执映射 a_b 归一 / 无路由抛错）、版本对比相关 9 个测试文件 86 过；**真机未验**——运行中的 `:8022`（`a382b2cf3`）没有这条路由、走的是回落，后端 gen-model-refactor `src/fast_model/attribute_diff.rs` 尚未提交。

- **从容器（PIPE 等）的差异摘要分组进三维：A 时还没建 / B 时已删的单元也能进了** (2026-09-21)
  - 之前 `runCompareGroup` 合成两侧版本时一律按「有几何」装，单元在那一版不存在就去生成一个不存在会话的历史投影，后端 404 `REFNO_NOT_FOUND_AT_SESSION`、面板报「历史投影任务失败」进不了三维。现在按摘要组里单元根那一行判：`deleted` → B 侧、`added` → A 侧按「已删除单元版本」（空集）装，分屏那一格空着并在角标注明；A 侧注脚说「该版本没有这个单元」（多半是还没建），B 侧仍是「该版本单元已删除」。
  - 验证：vitest 纯函数 +1、面板用例 +2 段，type-check 基线外 0 新增；真机 PIPE `24384_23225` A 300 → B 380 三组（改 / 删 / 增）见 `docs/verification/model-version-compare-gen-model-v1-2026-09-18/README.md` §8.4。

- **版本对比分屏也能点构件：左格读版本 A、右格读版本 B 的属性，环境构件照常选中** (2026-09-21)
  - 之前分屏时三维点击整体关着（GPU 拾取按整幅相机算、对不上左右两格画面）。现在指针落在哪一格就按那一格的视口与宽高比造射线：A / B 隔离图层做 CPU 射线拾取，命中把属性面板钉到那一版（与单视口同一条路，非当前显示侧拾取前临时开层、测完复位，「三维只看差异」照样生效）；主图层（环境）的 GPU 拾取把那一格当子视口——`GPUPicker.pick` / `DTXSelectionController.pick` 新增可选 `viewport`（three 的 `setViewOffset` 会把 aspect 置成整幅的，整幅必须就是那一格）；点空处普通清空。
  - 分屏每格改走描边合成器：选中的环境构件两格都有描边，分屏与单视口的色彩 / 后处理也一致了（之前分屏暗一档）。
  - 验证：vitest 纯函数 +1、`GPUPicker.test.ts` +2，type-check 基线外 0 新增，e2e 两夹具各 4 过；真机 `docs/verification/model-version-compare-gen-model-v1-2026-09-18/3d-diff-color/a626-b630-splitpick-*`（无环境）与 `a626-b630-splitenv-*`（带环境）（README §8.2，plan §11.1「分屏拾取」）。

- **版本对比的三维按「模型几何差异」着色，单视口加版本角标，新增「三维只看差异」** (2026-09-21)
  - 从前 A 整侧蓝、B 整侧绿，只说明版本身份，哪件变了三维里看不出（面板算好的 `rows` 进了 ViewerPanel 却没人用）。现在每一版内部按四态上色：修改琥珀 / 新增翠绿（只在 B）/ 删除玫红（只在 A）/ 未变石板灰，与面板徽章、模型树差异模式同一套色（ADR 0066「三维联动」的落地，CONTEXT「模型几何差异」加了一句）。
  - 视口角标：单视口一枚跟着当前显示的版本（「B · sesno 630」），分屏两枚照旧；角标下只读图例列四态计数，「只看差异」开着时多一枚标签。
  - 面板「三维查看」节新增「三维只看差异」：隔离图层里藏掉两版都没变的构件，只改显隐不重装几何，分屏两侧同样生效；没有几何差异时置灰。与列表「包含未变化」同一口径、各自开关。
  - 单视口里点到 A / B 那版的构件，右侧属性面板读的是**那一版**的属性（`history/query tool=attributes`，与树差异模式底部同一取数口），标题下注明「属性来自版本 A · sesno n」；从前隔离图层的构件根本点不到（GPU 拾取只认主图层）。`useSelectionStore` 新增「版本钉住」选中，任何正常选中复位，退出对比一并清掉。
  - 验证：vitest 39 过（纯函数 +2、面板 +1、属性面板钉住 +2、属性折算 +2）、type-check 基线外 0 新增、e2e `model-version-compare-gen-model-v1.spec.ts` 两个夹具各 4 过；真机截图 `docs/verification/model-version-compare-gen-model-v1-2026-09-18/3d-diff-color/`（README §8 / §8.1，plan §11 / §11.1）。

- **legacy 模型数据源退役：前端只剩 gen-model `/api/v1`，旧后端 `:3100` 相关代码、依赖与 UI 入口一并删除** (2026-09-20)
  - 生产当天切到 gen-model（ADR 0054 2026-09-18 追记定的锚）：删 `src/model-source/legacy/` 与 `?model_source=` / `VITE_MODEL_SOURCE` 开关，`ModelSourceKind` 只剩 `'gen-model-v1'`，`getModelSource()` 进程内一份。
  - 删整条 parquet / DuckDB-WASM 链（`useDbnoInstancesParquetLoader`、`genModelE3dParquetApi`、`usePtsetRuntimeLookup`、`duckdbBundles`、`useDuckDBModelLoader`、`useParquetSqlStore`、`useSceneTreeLoader`、`public/duckdb`，依赖 `@duckdb/duckdb-wasm` `apache-arrow` `parquet-wasm` `surrealdb`）与 `.glb` 网格分支；`lib/filesOutput.ts` 只剩当前工程状态，改名 `lib/currentProject.ts`。
  - 删旧后端取数模块 `genModelE3dApi` / `genModelSearchApi` / `genModelIndexTreeApi` / `pipelineAnnotationApi`，`genModelPdmsAttrApi` 只留类型 + 由 v1 实现的 `pdmsGetTransform`；调用方（`useReviewDeliveryUnit` `measurementPathLookup` `measurementSnapLabel` `InitiateReviewPanel` `usePdmsConsoleCommands` `ViewerPanel` `PtsetPanelDock`）改走 `getModelSource()` 的 tree / attributes / keypoints 端口。`useModelProjects` 改读 `/api/v1/health.project`（gen-model 一个进程一个项目）。`usePipeDistanceStore.autoDetectBrans` 由旧后端 `/api/space/nearest-points` 一发算全部目标，改为逐对调 `/api/v1/spatial/surface-clearance`（`target_kind=any`），某一对 `result: null` 或 404 只记 warning、不拖垮整批。`genModelSpatialApi.ts` 只剩类型。「关于」对话框的后端版本改读 `/api/v1/health` 的 `version` + `build_id`（`<semver>+g<commit>.<unix 秒>`），旧 `/api/version` 在 gen-model 上是 404。
  - gen-model 没有对应接口的旧后端功能拨掉 UI 入口（D1）：房间树页签 / 房间计算 / 房型房间信息、`/api/space/*` 六个支架场景（「空间计算」Dock 只剩 BRAN 中心线净距，改名「中心线净距」）、MBD v2 外部尺寸（含 `useMbdExternalSync` / 诊断面板 / `mbd-v2` 夹具 / vite 夹具通道）、工作台 / 项目卡片首页、任务创建 / 监控 / 模型导出、增量更新面板、校审日志抽屉、站点注册、Parquet SQL 调试页签、SurrealDB 直连基准页（`BenchmarkView` / `?benchmark`）、模型树「过滤结果分组」；`usePanelZones.ZONE_PANELS` 同步到 DockLayout 实际注册的面板集合；`useModelGeneration` / `useSpatialQuery` / `useDbnoInstancesDtxLoader` 里 realtime / parquet / SSE 回退路径删除。
  - 配置与部署：`vite.config.ts` 去掉 DuckDB 资产管线与 MBD 夹具，dev `/api` 代理指 `:8022`；`deploy/nginx_remote.conf` `/api` → `:8022`，`/files/` 整前缀兜底到 `:8022`（附件那条 `/files/review_attachments/` 由后端分流片段 `aios-review-split.conf` 提供，站点文件不能再写同名 location——真机 `nginx -t` 报 duplicate location 后改成更短前缀兜底）；`deploy-ubuntu.yml` / `deploy_frontend_bundle.sh` / `deploy/README.md` 的 `BACKEND_ORIGIN` 缺省 `http://127.0.0.1:8022`。`tsconfig.app.json` 显式加 `"node"` types——此前 `@types/node`（含 `Array.prototype.at`）是被 DuckDB 依赖顺带拉进全局的。
  - 测试：删 legacy 专用用例（parity 的两源对拍、`?model_source=legacy` 路由、`spatial-query-real-bran` 真机、`dimension-real-ams-bran-version`、`dimension-mbd-v2-fixture`），其余改成 mock `getModelSource()`；`npm run type-check` 基线之外只剩 worktree 绝对路径 / 联合类型顺序两类签名差异（非新错误），vitest 全量与改前基线对比见提交说明。

- **模型树无名构件按 E3D 规矩起名，默认显示短名，可切全称** (2026-09-20)
  - gen-model-v1 的 `/tree/roots|children` 节点从此带三个名字（spec §4.10）：`name` 是 E3D 的 `FLNM`——有名字就是 NAME，无名构件是 e3d-io 按位置拼的整条（`ZONE 4 of SITE 2`、`BEND 3 of BRANCH /C-IY-1R330-B`；WORLD 不进名字，无名 SITE 就是 `SITE 2`）；`short_name` 是短形态（`ZONE 4`）；`stored_name` 是文件里存的 NAME，无名为 `null`。2026-09-20 之前无名节点的 `name` 是 noun 本身（`SITE`）。
  - `EleTreeNodeDto` / `TreeNodeDto` / `TreeNode` / `FlatRow` 各多一格：`eleTreeNodeToDto` 只在服务端给了 `short_name` 且与 `name` 不同（即无名构件）时带上，`stored_name` 服务端给了就透传——老服务端回包转出来的 DTO 与从前逐字段相同，legacy 源不受影响。
  - `ModelTreeRow` 默认画短名，整条挂在行的 `title` 上；类型筛选弹层里多一个「无名构件显示全称」勾选（`data-testid="model-tree-full-names"`），勾上后直接画整条。选择按浏览器落进 `localStorage`（`plant3d-web.modelTree.fullNames`），换字段不重查。
  - 验证：`treeSource.test.ts` 新增一例（三种回包形状），14/14 过；改动范围内 `eslint` 零问题、`vue-tsc` 无新增（仓库基线 564 条既有错误，改动文件里的 5 条均在改动之前就在）。

- **三维查看器新增「E3D 外观」渲染模式——复刻 AVEVA E3D 3.1 SGL DX11 的画法，设置里可切** (2026-09-20 ~ 2026-09-21，分支 `codex/e3d-sgl-look-prototype`，13 个提交)
  - 依据是对 `sglDx11.dll`（E3D 2.10 / 3.1）的逆向：DXBC 反汇编 + 反编译逐句对照，报告在仓外 `D:\ida_scratch\plant3\render\`；web 侧完整记录见 `docs/rendering/e3d-sgl-look-prototype.md`。新模块 `src/viewer/e3dLook/`，接入 `DTXMaterial`（program key v16）/ `DTXLayer` 与 `ViewerPanel`，演示页 `/e3d-look-demo.html`（仅 dev）。
  - **实体着色**（`SglLookMaterial` / DTX SGL 分支）：单盏头灯 Blinn-Phong + 环境反射，`rgb = c·(Ka + Kd·N·L) + Ks·(N·H)^Kse·N·L + Kr·env(reflect)`；环境立方体贴图就是从 `sglDx11` `.data` 里抓出来的那张 128² 灰度 DDS（`public/texture/e3d/sgl31-envcube/`）。两套预设：**出厂 E3D 3.1**（PML `gphviewopt.default` → `{0.7, 0, 0, 0.8, 0}`，边线 / 伪阴影 / 渐变 / 4× 抗锯齿全开，grey→白渐变）与 **本机真机**（C++ 默认 `{0.5, 0.8, 0.3, 0.35, 64}`，全关，纯灰）。
  - **元素颜色**：逆向出的 PDMS 颜色表 365 项（`pdmsColourTable.ts`，`pdms:lightgrey` 这类颜色引用）；新显示主题 `e3dFactory`（出厂 autocolour 关 → 所有元素 lightgrey #bdbdbd，`ThemeConfig.baseMaterial` 新字段）；选中 / CE 按 `gphcolopt.default`（CE yellow、其余 highlight white、无描边，`SelectionManager.primarySelectionColor`）；DTX 颜色在 SGL 分支按 sRGB 还原。
  - **后处理链**（`SglLookPipeline`）：面法线 / 线性深度 MRT（背景哨兵 1e18，效果参与标记编进法线长度：`EnhancedEdgesTranslucent` / `EnhancedEdgesHandles` / `PseudoShadowsHandles`）→ HBAO（3.1 硬编码 R 392.73 mm / 8 方向 / 4 步 / 30° / Attenuation 0.2）→ 深度感知模糊（12 px，锐度每帧按深度范围 = 16 / (范围/2)）→ HLR 边线（dxbc 逐句：右/下邻居、|Δd| > 50、|dot| < 0.9999、|N·N′| < 0.6）→ **HLR 去杂**（`HLRDeclutter`：2×2 窗口 Σ×1/9、(min,max) = (0, 0.3)，单根线保留 74% 黑度、密集处淡掉）→ `colour × HLR × AO` 合成 + 背景纵向渐变（D2D 参数 t 0.233→0.9）；抗锯齿 = 颜色通道 4× MSAA + HLR 2×2 超采样 Σ/N，可选 FXAA。
  - **设置 → 渲染模式**（新 dock 面板 `RenderModeSettingsPanel`）：「web 标准（PBR）/ E3D 外观」卡片、E3D 预设、四个后处理开关（偏离预设标「已改」、一键恢复出厂位）、当前设置对应的 URL 参数提示。状态抽成 `useRenderLookStore`（沿用 `dtx_look*` localStorage 键，URL 参数 `?dtx_look=sgl&dtx_look_preset=factory|machine&dtx_look_hlr/ao/gradient/aa=0` 只覆盖本次），查看器齿轮弹层里的原按钮与之双向同步；开 E3D 外观时显示主题自动切 `e3dFactory` 并记住之前的主题，关掉切回。
  - 已知偏差 / 未做：MSAA 采样点用有序网格代替 D3D 旋转网格；`EnhancedEdgesLaser` / `PseudoShadowsLaser`、半透明对象 AO 归属、`SHINY`(30) / `TRANSLUCENCY_STYLE`(51)、项目自定义 autocolour 规则导入、active orange / aids blue / tracing magenta 未接。**除光照公式外所有效果尚未与真机 E3D 同视角对参**（本机那台 E3D 由修补脚本启动、没跑 `applyToView`，边线 / AO / AA / 渐变全关）——下一步见文档 §6。
  - 验证：`vitest` e3dLook 27 + DTX 目录 + `useRenderLookStore` 5 + `RenderModeSettingsPanel` 4 + ribbon，共 114/114；`type-check` 基线外仍只有既有 4 条 worktree 路径错误；ESLint 通过。无头 Chrome（SwiftShader）演示页 24 变体像素统计 37/37、DTX harness 32/32；主界面真模型 BRAN 24381_145018 与整库 7997（66 442 实例）SGL / PBR 各一张截图 + 设置面板冒烟（切模式 / 预设 / 开关 → 管线与主题联动）。

- **云线批注改为世界锚定 billboard，并每帧贴合关联构件的屏幕投影** (2026-07-31)
  - `screen2d` 云线此前画在 HTML/SVG overlay 上，只有锚点参与相机投影：云线本身与三维层割裂，无法参与深度排序，尺寸恒定为拖框时的像素值。相机一转，被框住的构件就跑到云线外面，云线不再指认它所标记的东西。现在改为在 WebGL 里绘制世界锚定的 billboard 云线，与 `bbox3d` 同处一个渲染层。模式名与 `anchorWorldPos` / `screenOffset` / `cloudSize` 数据字段保持不变，数据模型未动。
  - `buildCloudBillboardPolyline()` 每帧用相机 right/up 基向量在世界空间展开波浪折线；`worldPerPixelAt()` 做像素→世界换算，使线宽与波幅在推拉相机时保持恒定像素观感。billboard 平面深度取关联 AABB 中心的 ndcZ，让像素→世界换算与投影落在同一深度。
  - 新增 `computeFittedCloudRectFromCorners()`：每帧把关联构件合并 AABB 的 8 个角投影到屏幕求 2D 外接矩形，再外扩 `CLOUD_FIT_PADDING_PX = 14`，保证任意机位下被绑定的构件都落在云线框内。**拖框尺寸由「云线尺寸」降级为最小尺寸兜底**；AABB 缺失、或有角点越过近/远平面（相机钻进目标内部）时，回退到锚点 + 偏移的固定尺寸布局。
  - 新增 `cloudWavesPerEdgeForSizePx()`：贴合矩形放大后波峰数按边长像素折算（钳制 4–40），避免大框上的波浪被拉成长弧；旧拖框尺寸区间（120×72 至 220×180）仍是 4 峰，观感不变。
  - `bbox3d` 的 `bboxEdges` 由 `depthTest: true` 改为 `false`，与 billboard 云线统一为常显语义。批注的职责是确定性地指认目标，被前景管道挡住的云线等于没有批注；密集管廊里这是常态而非边缘情况，空间纵深改由 `bbox3d` 自身的透视形变表达。
  - 删除替换后已无消费方的 SVG 残留 `createCloudPath()` 与 `CloudLayout.cloudPath`，以及 `useDtxTools.pickRefno.test.ts` 中针对该 SVG path 的断言。`computeCloudLayout()` 保留——创建云线时仍用它算 `screenOffset` 与引线终点。
  - 验证：新增 `useDtxTools.cloudFit.test.ts`（11 例），其中一组绕目标换 5 个机位、断言投影角点始终落在贴合矩形内。全量 `npx vitest run` 为 19 文件/45 用例失败，低于 CHANGELOG 记录的 22 文件/48 用例基线，失败集合全部落在校审流程、annotation severity、duckdb、parquet 等其他在建工作流，云线相关用例全绿；改动范围内 `eslint` 零问题（顺带修掉本次云线代码引入的 3 处 `@typescript-eslint/array-type`），`vue-tsc` 无新增问题。

- **几何数据源收口到 DuckDB WASM + parquet，删除 JSON 加载通道** (2026-07-31)
  - 几何实例此前有 parquet(DuckDB WASM) / backend / json 三条加载路径并存，`instances_{dbno}.json` 与 parquet 产物可能不同步，排查现场问题时很难判断当前渲染的是哪一份数据。现在只保留 DuckDB WASM 查 parquet 一条主路，backend 实时查库保留作为 parquet miss 的回填手段。
  - 删除 `composables/useDbnoInstancesJsonLoader.ts`。该文件名有误导性——一半内容是与 JSON 加载无关的 SSE 生成触发器，已先把 `triggerBatchGenerateSse` 及其类型拆到新增的 `api/genModelStreamGenerateApi.ts`（`useSpatialQuery` / `useModelGeneration` 在用）。随文件一并移除的 `triggerSubtreeGenerateSse`、`waitForDbnoInstancesFile`、`ensureDbnoInstancesAvailable`、`getDbnoInstancesMeta`、`setDbnoInstancesManifest` 均已无调用方。
  - `useDbnoInstancesDtxLoader`：`dataSource` 由 `'parquet' | 'backend' | 'json'` 收窄为 `'parquet' | 'backend'`，删除 json 分支。
  - `useModelGeneration`：删除 `prepareJsonManifestForFallback` 与整段 JSON 回退加载；parquet 不可用时直接抛错，不再静默降级到 JSON 后以"加载完成 (JSON)"收场。
  - `ViewerPanel`：`show_refno` / `debug_refno` 控制台命令的 `data_source` 参数只接受 `parquet|backend`，默认 parquet；`debug_refno` 原先会探测 parquet 可用性并回退 json，该逻辑一并移除。
  - `genModelE3dApi.getE3dSource()`：默认值由 `'backend'` 改为 `'parquet'`。带 `tree_sesno` 的版本模式仍强制走后端——parquet 产物只有 latest 态，历史版本树无法由它提供。
  - 后端配套改动见 `plant-model-gen` 同日条目：`/api/e3d/visible-insts` 同步去掉 JSON 与 SurrealDB 回退，改为 parquet 单源，与前端查询同一批产物。
  - 验证：全量 `npx vitest run` 与 HEAD 基线逐条对比，失败集合无新增（基线 22 文件/48 用例，改后相同，且 `FileUpload.test.ts` 反而转绿）；改动范围内 `vue-tsc` 与 `eslint` 零新增问题。

- **房间树交付单元继续展开 E3D 子层级** (2026-06-23)
  - 房间树支持 `room-item:{room}:{refno}` 虚拟节点，BRAN/EQUI 等最小交付单元下继续显示原始模型树子节点。
  - 房间树节点保留真实 `refno`，隐藏/显示、属性、点集和定位操作继续作用于真实模型节点。
  - AvevaMarineSample R301 验证：BRAN 下可展开到 `STRT/BEND/TEE/ATTA`，DOM `data-refno` 为真实 refno。

- **校审页日志抽屉 — 四类日志统一查看** (2026-06-11)
  - 新增 flag `REVIEW_H_LOG_DRAWER`(默认关闭)门控的日志抽屉:校审页右下角悬浮入口,tab 按类型切换,默认过滤当前 form_id/task_id,支持手动刷新、5s 轮询与游标加载更多
  - 类型 tab 由后端 `/api/logs/types` 按角色动态下发:校审流转历史(全部角色)、接口 request/response 日志、进程运行日志、站点文件日志 parse/generate/db/web/viewer(管理角色)
  - 接口日志条目可展开查看脱敏后的请求/响应体;站点日志无需传 site_id(后端默认当前站点),抽屉标题显示当前站点名(`/api/site/identity`,失败静默)
  - 新增 API 客户端 `src/api/logsApi.ts`(vitest 3 例)与组件 `src/components/review/LogDrawer.vue`;`ReviewPanel.vue` 挂载,flag 关闭零行为变化
  - 新增 Playwright 冒烟脚本 `debug_scripts/log-drawer-smoke.mjs`(开 flag → 打开抽屉 → 断言 tab 与数据 → 截图 artifacts/)
  - 对应后端 plant-model-gen specs/003~005(接口日志采集、统一查询 API、站点兜底、进程内运行日志)

- **移除 MBD 尺寸标注前端实现** (2026-06-02)
  - MBD 管线面板移除“尺寸”页签、尺寸统计、尺寸显示开关和相关设置项。
  - 三维标注渲染不再绘制 MBD segment/chain/overall/port 尺寸与弯头角度尺寸，交互层同步移除 `mbd_dim_*` 选中、拖拽和上下文菜单入口。
  - Ribbon 删除 MBD 尺寸命令组；MBD V2 前端类型契约移除 `linear_dim` / `angle_dim` 图元及类型守卫。
  - API 适配层忽略后端残留线性尺寸数据，避免旧数据继续进入前端 UI。

- **测量关键点(ptset)捕捉 — hover 显示 + 自动吸附** (2026-05-28)
  - 测量（距离/角度/点标高/高差）时，鼠标 hover 构件会按 refno 拉取其关键点（ptset：管端/法兰中心/喷嘴等连接点）并以绿色十字显示；光标靠近关键点时落点自动吸附到该点精确坐标
  - 新增吸附引擎 `usePtsetSnap` 与纯换算模块 `utils/three/ptsetTransform.ts`（场景坐标换算链与 `usePtsetVisualizationThree` 完全一致，保证吸附点与显示十字对齐），含 9 个单测
  - 吸附统一注入测量取点的唯一咽喉 `pickSurfacePoint`，预览与最终落点同时生效，四种测量模式通用；hover 取数带 80ms 防抖、按 refno 缓存与 in-flight 去重
  - `MeasurementPanel` 样式设置新增「关键点捕捉」开关与像素阈值（默认 12px），持久化到 `useXeokitMeasurementStyleStore`；吸附到关键点时标记/lens 用独立绿色并显示点号
  - 涉及文件：`composables/usePtsetSnap.ts`、`utils/three/ptsetTransform.ts`、`composables/useXeokitMeasurementTools.ts`、`composables/useXeokitMeasurementStyleStore.ts`、`composables/xeokitMeasurementUi.ts`、`components/tools/MeasurementPanel.vue`；设计文档 `goals/ptset-hover-measure-snap/`
  - 验证：全量 `npm run type-check` 通过；`usePtsetSnap`(9) 与 `xeokitMeasurementUi`(2) 单测通过

- **RUS-239 驳回后重新流转 — UX 增强与健壮性提升** (2026-05-08)
  - 设计批注处理面板新增**驳回原因提示框**：当任务被校核驳回时，在任务级动作区域顶部显示醒目的 amber 提示框，展示驳回原因并引导用户处理批注后点击「流转回校对」
  - 「流转回校对」按钮就绪态增加 ring 高亮效果，禁用态 title 属性说明具体原因（未处理批注 / 未保存证据）
  - 有未保存证据数据时额外显示 amber 警告提示
  - `workflowBridge.ts` 新增 `notifyParentWorkflowActionWithAck()`：发送 workflow action 后等待父窗口回执（`plant3d.workflow_action_ack`），5 秒超时返回 `'timeout'`，便于调用方在 PMS 未响应时回退到备选方案

- **校审外部流程默认模式与编译期开关** (2026-05-12)
  - 新增 `VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE` 编译期开关，默认关闭；关闭时 `workflow_mode=manual/internal`、session/local storage 和 embed 参数都不会把前端切到内部主动模式
  - 发起编校审面板在外部流程模式下只保存 task 并发送 `plant3d.form_saved`，不再调用内部 `submitTaskToNextNode` 抢先把单据从 `sj` 推到 `jd`
  - `authGetToken` 与 PMS embed payload builder 不再发送 `workflow_mode`，公开校审 API 不再靠额外参数判断内部/外部模式
  - 保留内部主动模式作为显式编译产物能力：仅设置 `VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE=1/true` 时兼容旧的 manual/internal 调试入口
  - 验证：`npm run type-check` 通过；后端默认/内部 feature 双向 HTTP smoke 均符合预期

- **RUS-239 驳回后重新流转修复** (2026-04-30)
  - 新增外部流程桥接判断，仅在 PMS/仿 PMS 嵌入模式下向父窗口发送 `plant3d.workflow_action`
  - 设计批注处理页“流转回校对”和任务详情“再次提交”接入 `workflow/sync active` 语义，避免外部流程场景继续走内部 submit
  - 仿 PMS runner 在发起后关闭额外 `3d-view` 页面并降低诊断等待耦合，`bran-mixed` 已验证通过至 `PZ approve`
  - 保留独立/内部模式的旧提交流转路径，并补充 RUS-239 计划、发现和执行记录

- **RUS-238 测量路径展示增强** (2026-04-30)
  - 测量列表、确认测量回放和批注测量证据支持异步展示模型树完整路径
  - 新增统一展示层 `useMeasurementPathSummaries`，保持 refno fallback，路径解析成功后再替换为完整路径
  - lookup 失败、模型树数据不可用或历史记录缺上下文时继续显示规范化 refno，不影响定位、隐藏、删除和回放行为
  - 补充 RUS-238 UI 接入、验收与 PMS/编校审后续验证计划文档

- **RUS-238 推送后验收规划** (2026-04-30)
  - 新增 planning-with-files 规划目录，沉淀任务计划、findings、progress、验收输入清单和工作区盘点
  - 新增自包含 HTML/SVG 流程图，说明从验收输入收集到 PMS/编校审验收与工作区收敛的路径
  - 明确真实验收继续依赖 BRAN、PMS 包名/任务单、角色和入口输入

- **RUS-238 仿 PMS 验收记录** (2026-04-30)
  - 使用 BRAN `24381_145018` 跑通 approved 主链，最终 `status=approved` / `node=pz`
  - restore 场景中 BRAN、测量和确认记录读回通过，剩余失败定位为刷新前评论内容 UI 断言
  - Chrome CDP full flow 通过真实 PMS 入口创建三维校审单，并在嵌入站点接口命中包名或 BRAN

- **批注错误类型替换** (2026-04-27)
  - 将批注"严重度"体系（致命/严重/一般/建议）替换为"错误类型"体系
  - 新增三种错误类型：原则错误（×）、一般错误（△）、图面错误（○）
  - 涉及文件：`auth.ts`、`AnnotationPanel.vue`、`AnnotationOverlayBar.vue`、`useToolStore.ts`

### 重构

- **审核面板 split / table 数据源统一** (2026-05-18)
  - `ReviewPanel.vue` 的卡片列表 split 视图与批注表格 table 视图共享单一原始来源 `scopedReviewerItems: AnnotationWorkspaceItem[]`
  - 删除本地 `AnnotationListItem` 类型定义、`allAnnotationItems` computed、`findAnnotationListItemFromWorkspace` 反向适配器（净 -81 行）
  - 卡片列表 handler `toggleAnnotationDetail` / `flyToAnnotationItem` / `getAnnotationReviewBadge` 入参类型迁移到 `AnnotationWorkspaceItem`
  - 行为不变：双胞胎面板 5 套件 baseline 33 fail / 56 pass → after 33 fail / 59 pass（仅新增早些补丁的 3 pass，0 新增 fail）
  - 消除 2026-05-18 早些补丁所对齐却未消除的"双轨"，让未来过滤维度扩展只需改一处
  - 关键文件：`src/components/review/ReviewPanel.vue`
  - 关联文档：`docs/plans/2026-05-18-reviewer-split-table-data-source-unification-plan.md`、`开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md` §12

### 修复

- **评论列表里的 Debug 形态 id（`String("comment-…")`）解包成裸 id，时间线上删 / 改评论重新打得中** (2026-09-20)
  - gen-model 校审域三处把 SurrealDB 行主键按 Rust `Debug` 写进响应体（`GET /api/review/comments/by-annotation/*`、`GET /api/review/tasks/{id}/history`、workflow sync 的评论），后端用 `record_id_debug_shape_matches_the_legacy_sdk` 钉住了这个形态（旧端同形）；而建评论回执与 `DELETE|PATCH /api/review/comments/item/{id}` 认的都是裸 `comment-…`。前端 `normalizeAnnotationComment` 原样 `String(raw.id)`，时间线拿列表 id 去删 → 404「评论不存在」。
  - 新增 `unwrapRecordIdDebugShape()`：`String("x")` → `x`（Debug 转义按 JSON 解）、`Number(7)` → `7`，裸 id 原样；接在 `normalizeAnnotationComment`（`id` / `replyToId`）、`normalizeWorkflowSyncResponse`（records / annotationComments 的 id）与 `reviewTaskGetHistory` 上。
  - 验证：`reviewApi.test.ts` 新增 6 例（含 by-annotation → delete 的 fetch 级往返、history 解包）54/54；本机 gen-model `:8031`（0.1.27，`PLANT_REVIEW_ALLOW_EPHEMERAL_STORE=1`）真机：经前端 `reviewCommentGetByAnnotation` 取回的 id 与建评论回执逐字相同，再删 200；改前同一路径拿列表 id 删是 404。

- **Quicktest 模型加载离线化与聚焦修复** (2026-06-09)
  - DuckDB-WASM 初始化后统一设置 `custom_extension_repository` 到同源 `/duckdb/extensions`，`parquet_scan()` 不再访问公网 `extensions.duckdb.org` 下载 `parquet.duckdb_extension.wasm`
  - Vite 构建复制 `wasm_eh` / `wasm_mvp` / `wasm_threads` 三份 parquet extension 到 `dist/duckdb/extensions/v1.5.3/...`，开发服务器也支持同路径本地返回
  - DTX 模型自动聚焦新增鲁棒包围盒：当少量远端对象把全量 AABB 撑大时，按主体对象聚焦，不隐藏或删除模型数据
  - 验证：`npm run build` 通过；阻断 `https://extensions.duckdb.org/**` 后，`show_dbnum=250160` 仍加载 625/625 个对象并正常聚焦

- **零尺寸 BOX 无模型诊断与缓存状态修正** (2026-06-05)
  - `show_refno` 单模型加载路径在 `visible-insts` 为空或最终未绘制实例时，会查询 PDMS UI 属性并识别 `BOX` 的 `XLEN/YLEN/ZLEN` 是否全为 0。
  - 对零尺寸 `BOX` 在底部控制台输出明确原因：生成阶段不会写入 `inst_relate/geo_relate`，因此没有可绘制模型，避免只提示“可见实例为空”。
  - DTX loader 对 Parquet 无几何行的 refno 不再写入 `loadedRefnos` 缓存，避免后续点击误报“已存在于场景或缓存中”。
  - 验证：`npm run type-check` 通过；`show_refno=2013294900_6965` 页面控制台已显示零尺寸诊断。

- **外部 PMS 单据批注状态同步与启动健壮性增强（U011 整组）** (2026-05-19)
  - `useAnnotationReviewStateSync.ts` 新增 `pickLatestAnnotationStates`：同一批注的多轮记录按 `(reviewRound, updatedAt)` 去重，只应用最新一轮；避免上一轮的 `decision_status=rejected` 覆盖 SJ 二次处理后的 `fixed`
  - `ReviewPanel.vue` 的 `refreshAnnotationReviewStatesForCurrentTask` 与 `activeReviewFormId` watch 不再强依赖 `currentTask`：外部 form 聚焦时只凭 `activeReviewFormId` 也能按 `formId` 拉一次最新批注状态；`restoreConfirmedRecordsIntoScene` 与 `confirmCurrentData` 成功后追加一次主动刷新
  - `ReviewPanel.vue` 新增「外部 form 聚焦 + split 视图 + 仅 1 条作用域批注」自动展开 watch：解决 FORM-DE19AFADC087 默认折叠把 SJ 处理按钮（已修改 / 不需解决 / 提交处理结果）藏进卡片导致体感不可见的问题
  - `embedContextRestore.ts` PMS 嵌入打开 form-focused 单据时改为「`loadTaskByFormId` 直拉（8s 超时） + `loadReviewTasks` 后台 fire-and-forget」，并在 `resolveEmbedRestoreResult` 仍 missing 时回填 form-loader 命中结果；URL 已带可验证 form_id 时不再被「拉当前角色全量任务列表」阻塞
  - `useToolStore.ts` 把 `getReviewCommentThreadStore` / `getCommentsFromStore` / `liftAnnotationComment` 从运行时 lazy 引用重构为顶层 import + `_getThreadStore()` helper（符合项目 `no-inline-imports` 规则），让 `addCommentToAnnotation` 在 vitest 环境也能直接走共享 thread store
  - 新增 `useAnnotationReviewStateSync.test.ts` 1 条单测锁定多轮状态优先级；扩展 `useToolStore.persistence.test.ts` 1 条单测验证 `addCommentToAnnotation` 不依赖 runtime globals
  - 验证：`npm run type-check` 通过；6 个改动文件 `eslint` 0 error 0 warning；新增 + 扩展的两个测试 13/13 通过；双胞胎 4 套件 baseline 34 fail / 53 pass → after 34 fail / 53 pass（**0 新增 fail**，已对比 stash baseline）

- **JD/JH 可确认 SJ 已处理的驳回批注** (2026-05-18)
  - 外部 `form_id` 聚焦场景下，`ReviewPanel.vue` 同步批注处理状态改为按 `formId` 查询，不再强绑当前内部 `taskId`
  - 修复 SJ、JD、JH 在同一外部单据上恢复到不同内部 taskId 时，JD/JH 看不到 SJ 已提交的 `fixed/wont_fix`，导致“同意 / 驳回”被禁用的问题
  - 后端 `plant-model-gen` 已同步补充 `jh` 角色的 `agree/reject` 权限白名单，避免 JH token 被服务端拒绝
  - 验证：`npm run type-check` 通过；`ReviewCommentsTimeline.test.ts` 11/11 通过；`npm run build` 通过；后端本地 `cargo check` 因缺少 NASM 被环境阻断，线上部署后 `/api/health` 与 `/api/version` 均 HTTP 200

- **SJ 驳回单据批注处理确认入口恢复** (2026-05-18)
  - 修复 SJ 打开驳回/退回单据进入 `ReviewPanel` 后，评论线程调用 `buildCommentThreadKey()` 时报 `buildCommentThreadKey is not defined` 的运行时错误
  - `useToolStore.ts` 显式导入 `buildCommentThreadKey`，避免依赖 auto-import/global 类型声明导致类型层面通过但运行时未注入
  - 外部 SJ returned/rejected 场景保留 `designer-only` 时间线语义，恢复“已修改 / 不需解决 → 提交处理结果”入口，用于逐条确认批注已处理
  - 仍不开放校审侧“同意 / 驳回”动作，也不恢复新增批注/测量证据入口；“确认当前数据”继续只服务新增证据保存
  - 验证：`npm run type-check` 通过；`ReviewCommentsTimeline.test.ts` + `commentThread.test.ts` + `commentThreadStore.test.ts` 35/35 通过；`npm run build` 通过

- **SJ 外部单据仅在驳回/退回状态下进入校审面板** (2026-05-18)
  - 修正 `sj + 外部 form_id` 被无条件路由到 `ReviewPanel` 的问题：现在普通未驳回单据保持设计端落点，只有恢复到的任务确认为 canonical returned/rejected 时才显示校审面板
  - `embedRoleLanding.ts` 不再只凭 `sj + form_id` 把落点改为 reviewer；form_id 仍用于权限与批注 scope 判定
  - `embedContextRestore.ts` 新增 returned designer task panel 选择能力，供外部 SJ returned/rejected 场景路由到 `review`
  - `DockLayout.vue` 在任务恢复后结合 `isCanonicalReturnedTask()` 决定是否收敛到校审面板，避免未驳回单据也进入校审工作台
  - 验证：`embedRoleLanding.test.ts` + `embedContextRestore.test.ts` 35/35 通过；`npm run type-check` 通过；`git diff --check` 通过
  - 已知基线：面板大回归套件中 `ReviewPanel` / `DesignerCommentHandlingPanel` 仍有既有失败，本次聚焦落点逻辑未扩大修复范围

- **外部 form_id 收敛规则推广到任意 reviewer 角色（A2 升级）** (2026-05-18)
  - 产品规约：「不能跨 form_id 批注，看的就是对应单据的数据」。本次把 2026-05-18 早些只针对 SJ 的外部 form_id 收敛规则推广到任意 reviewer 角色（sj/jd/sh/pz）
  - `embedRoleLanding.ts` 新增 `isExternalFormFocusedMode(params)`，不再要求 `role === 'sj'`，只看 `isPassiveWorkflowMode + verifiedFormId`
  - `ReviewPanel.vue` 的 `scopedReviewerItems` form_id 过滤改用 `isExternalFormFocused`；原 `isExternalSjFormFocused` 保留用于 SJ 权限边界（`canCreateReviewEvidence` / `allow-review-actions`）
  - `DockLayout.vue` 的 `closeBlockedReviewPanels` 与 ribbon command 守卫（`panel.resubmissionTasks` / `designerCommentHandling` / `annotationTable`）改用更广义的 `inExternalFormFocusedMode`，保留 `inExternalSjFormFocusedMode` 用于 SJ 专用语义
  - `AnnotationOverlayBar` / `useDtxTools` 中按现有 `shouldUseDesignerPanel` 逻辑（DESIGNER 角色 + canonical returned task）对 jd/sh/pz 天然走 review 分支，无需额外升级
  - 新增 `ReviewPanel.test.ts` 用例：passive workflow + jd / sh 角色 + form_id → 表格按 form_id 收敛；原 manual workflow 用例改为「activeReviewFormId 为空时不过滤」更准确反映新规则
  - 回归差量：6 套件 33 fail / 67 pass（+1 pass，0 新增 fail）；type-check 0 error；ReviewPanel.vue + DockLayout.vue lint 0/0
  - 关键文件：`src/components/review/embedRoleLanding.ts`、`src/components/review/ReviewPanel.vue`、`src/components/DockLayout.vue`、`src/components/review/ReviewPanel.test.ts`

- **SJ 外部 form_id 入口全面收敛到 ReviewPanel** (2026-05-18)
  - SJ 经 PMS 外部流程打开带 form_id 的单据时，所有批注处理统一在审核侧 ReviewPanel 内完成，不再单独打开「批注处理」(DCH) / 「退回任务列表」/ 「发起编校审」/ 「待审核任务」面板
  - 新增 `isExternalSjFormFocusedMode()` helper，扩展 `closeBlockedReviewPanels`：SJ 外部 form_id 模式额外关闭 DCH/resubmissionTasks/initiateReview/reviewerTasks
  - Ribbon command `panel.resubmissionTasks` / `panel.designerCommentHandling` / `panel.annotationTable` 在 SJ 外部 form_id 模式下强制路由到 review
  - 重写 `DockLayout.test.ts` 中过时的「设计端被动恢复未匹配内部任务但 workflow/sync 有批注记录时仍进入批注处理」用例，改为锁定新策略「仍统一落到 review 面板，不再单独开 DCH」（转绿 1 条原 baseline fail）
  - 双胞胎 5 套件 + DockLayout 汇总：baseline 34 fail / 62 pass → after 33 fail / 66 pass（净 -1 fail / +4 pass，0 新增 fail）
  - 关键文件：`src/components/DockLayout.vue`、`src/components/DockLayout.test.ts`
  - 关联文档：`开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md` §13、`.plannotator/plan-sj-reject-ui.md` §2 / §5

- **审核面板批注表格 form_id 收敛** (2026-05-18)
  - SJ 经 PMS 外部流程打开被驳回单据并切到「批注表格」时，不再显示其它 form_id 的批注
  - `ReviewPanel.vue` 的 `annotationWorkspaceItems` 改为先构造全集再按 `isExternalSjFormFocused` + `activeReviewFormId` 过滤，行为与同文件 `allAnnotationItems`（卡片列表）严格对齐，复用 `scopeAnnotationWorkspaceItemsByFormId` helper
  - 新增 3 条 vitest 用例锁定 form_id scope 行为（SJ 外部聚焦 / manual workflow / passive workflow+jd 角色），双胞胎面板 5 套件 baseline 33 fail / 56 pass → after 33 fail / 59 pass（0 新增 fail）
  - 关键文件：`src/components/review/ReviewPanel.vue`、`src/components/review/ReviewPanel.test.ts`
  - 关联文档：`docs/plans/2026-05-18-reviewer-annotation-table-formid-scope-plan.md`、`开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md` §11、`.plannotator/plan-sj-reject-ui.md` §6

- **审核面板「批注表格」视图回填** (2026-05-17)
  - 恢复 reviewer 工作台（`ReviewPanel.vue`）的「卡片列表 ⇄ 批注表格」tab 切换；ribbon `panel.annotationTable` 按钮在校核面板上重新生效
  - 直接复用 `buildAnnotationWorkspaceItems` 构造 `AnnotationWorkspaceItem[]` 喂给 `AnnotationTableView`，无须新增适配器
  - 表格视图为只读浏览：行单击=选中、行双击=飞到 3D + 自动切回卡片列表、右键=复制 RefNo / 整行文本
  - 视图模式持久化到 localStorage，独立 key `plant3d-web-nav-state-reviewer-workbench-v1`，刷新后保持
  - 根因：ccb8d08（PR 8）落地的能力在某次反向 rebase 中被 028de56 之前的 ReviewPanel 版本整段覆盖；后续 merge `6ad374b` 巩固损坏
  - 关键文件：`src/components/review/ReviewPanel.vue`
  - 关联文档：`docs/plans/2026-05-17-reviewer-annotation-table-restore-plan.md` + `开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md`

- **测量清空修复** (2026-04-29)
  - 修复顶部菜单“测量 → 清空”只按当前测量模式清理，导致画面上已有测量标签残留的问题
  - 统一清理普通测量、xeokit 测量、未完成测量草稿，以及测量模式生成的管-墙/柱距离标注
  - 保留普通“尺寸标注”，避免误删用户手动创建的尺寸内容

- **PMS 模拟器驳回流程修复** (2026-04-27)
  - 修复 `openWorkflowDialog` 和 `executeWorkflowAction` 中 `shouldUseSyncOnlyWorkflowAction` 使用过期的 `state.sidePanelMode` 导致 SH 节点无法执行 agree 操作的问题
  - 根因：`openIframe` 异步加载诊断数据（`refreshDiagnosticsSnapshot`）后才更新 `sidePanelMode`，但 `openWorkflowDialog` 在诊断加载完成前就读取了旧值 `'readonly'`，导致 `shouldUseSyncOnlyWorkflowAction` 返回 `false`，阻止了外部流程模式下的 workflow/sync 操作
  - 修复方式：在 `openWorkflowDialog` 和 `executeWorkflowAction` 中使用 `deriveSidePanelMode()` 实时计算最新的面板模式，取代可能过期的 `state.sidePanelMode`
  - 影响范围：PMS 模拟器中的三维校审驳回（return）流程，特别是 SH→PZ→SJ 的驳回链路
  - 验证：`PMS_SIMULATOR_CASE=return` 场景 17/17 断言全部通过
