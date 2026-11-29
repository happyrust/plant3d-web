# Repository Guidelines

## 项目结构与模块组织

- `src/`：主要业务代码（Vue 3 + TypeScript），入口 `src/main.ts`，根组件 `src/App.vue`  
- `src/components/`：页面与面板组件；`src/composables/`：组合式逻辑（以 `useXxx` 命名）  
- `src/utils/`、`src/viewer/`：通用工具与 3D/渲染相关逻辑；`src/assets/`：样式与静态资源（含 Tailwind）  
- `public/`：构建时原样拷贝的静态文件；`scripts/`：本地脚本；`docs/`：说明与工作文档  
- `e2e/`：Playwright 端到端测试；构建产物输出到 `dist/`

## 构建、测试与本地开发命令

建议使用 Node.js 20+；包管理器统一用 `npm`，锁文件只有 `package-lock.json`（CI 使用 `npm ci`）。

- `npm install`：安装依赖  
- `npm run dev`：启动 Vite 开发服务器（HMR）  
- `npm run build`：先 `type-check` 再 `vite build` 产出 `dist/`  
- `npm run preview`：本地预览生产构建  
- `npm run lint`：运行 ESLint 并自动修复可修复问题（对全仓改写文件；合并前的检查改为对改动的文件跑 eslint，见「提交与 Pull Request 规范」）  
- `npm run type-check`：真·类型检查（`vue-tsc --build --force`，不产出文件）并与 `scripts/type-check-baseline.txt` 比对，**只对基线之外的新增错误报红**（既有六百多条错误另立计划消化）；修掉一批既有错误后用 `npm run type-check:update-baseline` 收紧基线——不得为放行新错误改基线。脚本：`scripts/type-check.mjs`  
- `npm test` / `npm run test:watch`：运行 Vitest（一次性/监听）  
- `npm run test:e2e`：运行 Playwright（默认使用 `http://127.0.0.1:3101` 的 `webServer` 配置）

## 代码搜索（默认 tgrep）

本仓库默认用 `tgrep`（[microsoft/tgrep](https://github.com/microsoft/tgrep)）做代码搜索，优先于 `rg`、`grep` 和编辑器内置的文本搜索工具。

- 基本用法：`tgrep -n "pattern" src/`（ripgrep 兼容参数；递归是默认行为，不需要 `-r`）
- 常用过滤：`-i` 忽略大小写、`-g '*.ts'`、`-t ts`、`-l` 只列文件名、`-C 3` 上下文、`--json`
- 索引：`.tgrep/` 是本机索引（已忽略，不入库）。常驻服务用 `tgrep serve .` 保持索引实时更新，`tgrep status` 查看状态
- 服务未运行、或需要搜索刚新增/改名的文件时，先 `tgrep index`，或直接 `tgrep --no-index "pattern" src/`
- 默认跳过隐藏文件/目录（`.` 开头的路径）；需要时加 `-.`（含隐藏）或 `-uu`

## 关键配置文件

- `vite.config.ts`：开发代理、构建与别名等配置  
- `tsconfig*.json`：TypeScript 工程配置（含 `vue-tsc` 类型检查）  
- `tailwind.config.ts`、`postcss.config.cjs`：样式与构建管线  
- `eslint.config.js`：代码规范与导入顺序规则（提交前对改动的文件跑 `npx eslint`）

## 编码风格与命名约定

- 缩进 2 空格；单引号；必须分号（由 `eslint.config.js` 强制）  
- 导入顺序使用 ESLint 规则自动约束；路径别名 `@/*` → `src/*`  
- Vue 组件文件用 PascalCase（如 `ModelTreePanel.vue`）；composable 用 `useXxx.ts`  

## 测试指南

- 单元/集成：Vitest（`happy-dom`），匹配 `src/**/*.{test,spec}.{js,ts}`  
- E2E：Playwright，测试文件放在 `e2e/**/*.spec.ts`  
- 三维校审的活体验证（启动应用、按用户路径驱动、留证据）照 `.agents/skills/verify-plant3d-web/SKILL.md` 做，每个功能的配方在同目录的 `features/` 下
- 默认优先使用 CLI + 真实命令 + 真实/样例数据做验证，尤其是跨仓联调、接口契约和 dashboard/workbench 这类功能；验证结果应记录具体命令、输入数据与返回结果
- 非必要不要为一次性联调验证新增独立 `*.test.ts` / `*.spec.ts` / Rust `#[cfg(test)]` 测试；只有当 CLI 验证无法覆盖关键逻辑，且已先沟通确认时，才补最小测试
- **联调验证的后端一律 rocksdb 档，默认不要开 mem 档**：mem 没有持久数据（房间归属边、生成记录全空，联调现象失真），且实测出现过生成后空闲 OOM 崩溃。做法：先起 SurrealDB（`gen-model/scripts/Start-Surreal8009.ps1`，库在 `gen-model/.surreal/ams-8009`，2.1.x fork 二进制），再 `AIOS_STORE_MODE=rocksdb` 起 `aios-database.exe`（部署包 `Start-AMS.ps1 -StoreMode rocksdb`，8022）。不想动真实库时把 `.surreal/ams-8009` 整目录拷一份再指过去。大生成场景建议加 `AIOS_MODEL_GENERATION_INPUT_MAX_DBNUMS=1`、`AIOS_MODEL_ELEMENT_CACHE_MAX_ENTRIES=60000` 控内存。

## 提交与 Pull Request 规范

- 提交信息建议遵循 Conventional Commits：`feat(scope): ...`、`fix(scope): ...`、`chore(scope): ...`（scope 示例：`mbd`、`review`、`ci`、`lint`、`dtx`）  
- PR 需写清楚“做了什么/为什么/如何验证”，涉及 UI 或 3D 交互请附截图或录屏  
- 合并前本地至少跑：`npm run type-check`、对改动的文件跑 eslint（`npx eslint <改动的文件>`）、`npm test`；改动 E2E 相关时再跑 `npm run test:e2e`。不跑 `npm run lint`：它带自动修复，会对全仓改写文件，共用的检出里常有别人还没提交的改动，不要在那里跑（与 2026-11-08 落地计划的做法一致）
- 任何改动 `src/components/review/ReviewPanel.vue` 或 `DesignerCommentHandlingPanel.vue` 的 PR，**本地必须**额外跑下列 5 套测试做"双胞胎面板"回归守护（防止 rebase / cherry-pick 整段消失式回归，参见 `开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md`）：

  ```bash
  npx vitest run \
    src/components/review/ReviewPanel.test.ts \
    src/components/review/DesignerCommentHandlingPanel.test.ts \
    src/components/review/AnnotationTableView.test.ts \
    src/components/review/AnnotationSheetWorkspace.test.ts \
    src/components/review/ReviewCommentsTimeline.test.ts
  ```

  PR 描述中应记录 baseline vs after 的 pass/fail 数差量，确保**不新增** fail。

## 环境叫法

- **联调后端**：本机上多个会话共用的那台 gen-model 后端（rocksdb 档，端口 8022）。联调、全量扫描和页面验证都对着它；它的配置（标注类型判定规则、后端更新范围等）是这台机器自己的，不代表服务器。
- **服务器**：从发布分支 `publish` 部署出去的那一份后端（前端另由部署工作流手工部署）。只有换它才算上线。
- 不再用「现网」：本仓的票、验证记录和计划里它一直指本机的联调后端，而服务器的后端也在 8022 端口，读的人容易当成生产环境。本机那台写「联调后端」，服务器写「服务器」；换联调后端叫「换版」，不叫「上线」。

## 后端发布主线

- `gen-model` 后端的默认主线是 `refactor`；收口后合入常驻发布分支 `publish`——推送 `publish` 即触发 `linux-binary.yml` 构建并部署到 Ubuntu 服务器，记录提交 SHA 并核对二进制 `version --json`。功能分支与未提交改动的构建仅用于验证。
- 后端工作区有未提交改动时，用独立 worktree 处理 `refactor`，保留原工作区现场。
- 范围查询默认以「房间 → 专业 → 最小交付单元」展示；`rooms=` 只负责显式收窄范围，未选房间时保留全部命中，未归属构件进入「未归属房间」。

## 配置与安全

- 环境变量参考 `.env.example`；不要提交包含密钥的 `.env.*` 文件  
- 不要提交构建产物（如 `dist/`、`coverage/`、`test-results/`），除非 PR 明确说明用途  
- 如需复现线上问题，请在 PR 描述中注明对应环境与复现步骤（URL、数据样例、浏览器版本）

## PowerPMS 联调 / 自动化测试账号（内部）

用于 `http://pms.powerpms.net:1801/sysin.html` 登录及 `npm run test:pms:cdp` / `test:e2e:pms`：

- **用户名（大写简写）**：`SJ`、`JH`、`SH`、`PZ`（多角色可用 `PMS_E2E_ROLES=SJ,JH,SH,PZ`）
- **密码**：向管理员索取，只通过环境变量 `PMS_E2E_PASSWORD` 传入。**不要写进仓库任何文件**（本仓是公开的；2026-10-26 之前曾明文入库，已清除并要求轮换，见 `docs/investigation/repo-health-audit-2026-10-26.md` P0-3）。

自动化示例：`export PMS_E2E_PASSWORD='<向管理员索取>'`；勿将含密码的命令写入公开 PR 描述或文档。

发起编校审 CDP/E2E 默认注入测试 BRAN **`24381_145018`**（与 PMS 数据界面 RefNo 一致，便于核对同步）；覆盖方式：`PMS_TARGET_BRAN_REFNO=…`。

**端到端（PMS 入口 → 编校审 → PMS 可见 → JH 校核）**：`npm run test:pms:cdp:extended`（需 `PMS_E2E_PASSWORD`、`PMS_EMBEDDED_SITE_SUBSTRING`）。脚本顺序为 SJ 全流程发起编校审 → 回到「三维校审单」等待列表出现包名 → `clearCookies` 后以 **`PMS_CHECKER_USERNAME`（默认 `JH`）** 登录 → 尝试双击含包名行打开三维 → 在 plant3d 校核区点击「提交…」主按钮。可选：`PMS_MOCK_PACKAGE_NAME`（固定包名便于人工核对）、`PMS_INITIATE_CHECKER_SUBSTRING`（校核下拉按文案匹配，extended 未设时与 `JH` 同步）。详见 `docs/verification/pms-3d-review-integration-e2e.md`。

**用本机 Chrome + DevTools（CDP 附加，便于看 Network/断点）**：终端 1 执行 `chmod +x scripts/launch-chrome-cdp.sh && ./scripts/launch-chrome-cdp.sh`；终端 2 在设好 `PMS_E2E_PASSWORD`、`PMS_EMBEDDED_SITE_SUBSTRING` 后运行 `npm run test:pms:cdp:attach:full` 或 `test:pms:cdp:attach:extended`（已内置 `CHROME_CDP_URL=http://127.0.0.1:9222`）。非默认端口时用 `CHROME_DEBUG_PORT=9333` 启动 Chrome，并对 npm 命令设置 `CHROME_CDP_URL=http://127.0.0.1:9333`。

**PMS 数据接口可见性（默认开）**：`test:pms:cdp:full` 在 plant3d「编校审单创建成功」后，会再次进入「三维校审单」并监听 **PMS 域名** 上 `xhr`/`fetch` 的 **JSON** 响应，确认其中出现本次 **编校审包名** 或 **测试 BRAN**（`24381_145018` 及斜杠形式）。不需要时用 `PMS_CDP_VERIFY_PMS_API=0` 关闭；列表接口路径固定时可设 `PMS_API_URL_SUBSTRING` 缩小匹配范围。

<!-- SPECKIT START -->
当前没有进行中的 Spec Kit feature。`specs/004-model-version-timeline/` 已于 2026-09-18 废弃（release 线放弃，只作史料）；
版本对比 / 节点版本查看的现行依据见 `docs/adr/0066-compare-any-node-by-a-scope-toggle-and-fold-subtree-geometry-by-delivery-unit-summary-first.md` 与 `docs/guides/MODEL_VERSION_VIEW_TUTORIAL.md`。
<!-- SPECKIT END -->

<!-- code-review-graph MCP tools -->
## MCP Tools: code-review-graph

**IMPORTANT: This project has a knowledge graph. ALWAYS use the
code-review-graph MCP tools BEFORE using Grep/Glob/Read to explore
the codebase.** The graph is faster, cheaper (fewer tokens), and gives
you structural context (callers, dependents, test coverage) that file
scanning cannot.

### When to use graph tools FIRST

- **Exploring code**: `semantic_search_nodes_tool` or `query_graph_tool` instead of Grep
- **Understanding impact**: `get_impact_radius_tool` instead of manually tracing imports
- **Code review**: `detect_changes_tool` + `get_review_context_tool` instead of reading entire files
- **Finding relationships**: `query_graph_tool` with callers_of/callees_of/imports_of/tests_for
- **Architecture questions**: `get_architecture_overview_tool` + `list_communities_tool`

Fall back to Grep/Glob/Read **only** when the graph doesn't cover what you need.

### Key Tools

| Tool | Use when |
| ------ | ---------- |
| `detect_changes_tool` | Reviewing code changes — gives risk-scored analysis |
| `get_review_context_tool` | Need source snippets for review — token-efficient |
| `get_impact_radius_tool` | Understanding blast radius of a change |
| `get_affected_flows_tool` | Finding which execution paths are impacted |
| `query_graph_tool` | Tracing callers, callees, imports, tests, dependencies |
| `semantic_search_nodes_tool` | Finding functions/classes by name or keyword |
| `get_architecture_overview_tool` | Understanding high-level codebase structure |
| `refactor_tool` | Planning renames, finding dead code |

### Workflow

1. The graph auto-updates on file changes through the MCP server's `--auto-watch` mode.
2. Use `detect_changes_tool` for code review.
3. Use `get_affected_flows_tool` to understand impact.
4. Use `query_graph_tool` pattern="tests_for" to check coverage.
