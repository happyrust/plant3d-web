# AMS 历史回放验证

## 输入

AvevaMarineSample，MDB /ALL，数据库 8000，SITE 24384_22399。数据库副本 ams8000_0001 的 SHA-256 为 1BD6E82AB43B163C9D1DA0C624D95C9A144DDA940E98F97083675892A3C02C28。绑定 5 个项目、71 个数据库声明。所有数据副本与测试产物仅保存在本机非系统盘。

## 复测

1. 设定隔离的 DB_OPTION_FILE、AIOS_E3D_SCHEMA_ROOT、PLANT_ASSET_ROOT、AIOS_DIRECT_INDEX_DIR 和 GEN_MODEL_RUN_DIR。以 RocksDB 配置运行。REPLAY_EVIDENCE 指向空的证据目录。Windows 上将 TEMP、TMP、TMPDIR 和缓存目录指向已核对的非 C 盘路径。
2. 后端运行 `forge test -p aios-database --test ams_history_replay ams_capture_frames -- --ignored --nocapture`。保留版本表、每帧清单、实例与管段记录、几何摘要和统计。可指定 AMS_REPLAY_NODE、AMS_REPLAY_SESSIONS。按项目实际数据重新取数。
3. 将仅属性会话也加入导出序列。将 AMS_REPLAY_CAPTURE 指向完整导出，再用 `forge test -p aios-database --lib verify_ams_members_from_original_records -- --ignored --nocapture` 从原始数据库逐会话核对所有单元和属主。
4. 前端设置 AMS_REPLAY_CAPTURE、AMS_REPLAY_MESHES 和可选的 AMS_REPLAY_ATTRIBUTES（节点属性历史 JSON），运行 `node node_modules/@playwright/test/cli.js test e2e/ams-history-playback.spec.ts --workers=1 --config=playwright.novideo.config.ts`。默认逐帧核对构件集合，AMS_REPLAY_CONTINUOUS=1 测自动播放，AMS_REPLAY_SOAK_MS=605000 延长至十分钟，AMS_REPLAY_SCRUB=1 测拖动、切换、分屏、分享和返回。
5. 单独运行 `e2e/history-playback.spec.ts`。该测试用固定接口数据验证慢帧、失败重试和状态恢复。

## 判定边界

Rust 集成测试直接读取真实 AMS 数据库和模式文件。浏览器测试使用本次导出的清单、几何与网格，通过 Playwright 路由重放，并为非目标接口提供测试响应。此测试不证明新服务已在 HTTP 端口部署。旧版 RocksDB 服务的只读查询只用于交叉核对。

## 前后端直连复测

用本机回环地址上的新服务和独立 RocksDB 测试库。启动前确认健康接口返回期望的工程、MDB 和构建标识，且 `in_memory_db=false`。浏览器与测试读取同一个后端。`e2e/ams-history-http.spec.ts` 不拦截请求，也不写 E3D 工程。

1. 在已检查过的非系统盘工作目录中准备 Playwright、缓存和输出目录。将 `AMS_REPLAY_LIVE_URL` 设为本机后端的 origin，不含 `/api/v1`。
2. 使用原始 AMS 样本时，运行 `node node_modules/@playwright/test/cli.js test e2e/ams-history-http.spec.ts --workers=1 --config=playwright.novideo.config.ts --grep-invert TTY`。检查 643 和 645 的分页成员、失效版本、几何缓存、空视口进入、拖动、分屏、返回与退出。原样本若已被重建，须重新确认删除构件与会话号。
3. 验证专用 TTY 样本时，另外设置 `AMS_REPLAY_SITE` 和 `AMS_REPLAY_SESSIONS`。后者按创建底座、加柱、东移、复位填入四个实际发生变更的会话号，用逗号分隔。设置 `AMS_REPLAY_SITE_NAME=AIOS-PT-RPL6C51` 时还会核对模型树入口和回放链接。可用 `-g TTY` 单独运行这两项，或不加筛选运行全部四项。
4. 测试先检查已显示会话，再读取渲染层构件和三维坐标，核对分屏两侧、反向跳转、播放至末尾及退出清理。保存四帧截图、分屏截图和 `tty-history.json`。

### TTY 样本的核对依据

在 AMS 库 8000 的独立副本上，样本 SITE 为 `24384_26731`，EQUI 为 `24384_26733`。几何校验使用设计坐标，单位为毫米。

| 会话 | 预期变化 | 立柱中心 X |
| --- | --- | ---: |
| 1215 | 只有 5000 × 2000 × 400 的底座 | 无 |
| 1217 | 增加 800 × 800 × 2400 的立柱 | 498500 |
| 1219 | 立柱向东平移 3000 | 501500 |
| 1221 | 立柱恢复到初始位置 | 498500 |

四帧底座中心均为 `(500000, 500000, 200)`。立柱中心 Y、Z 固定为 `500000` 和 `1600`。只使用真实变更会话，排除退出记账会话。换工程或副本后，按 TTY 回读结果确认参照号及会话号，不能仅凭编号认定同一对象。此记录只证明该副本的历史，不能据此认定原工程已写入。

Node 26 若未提供全局存储对象，在测试进程中将 `--no-experimental-webstorage` 加入 `NODE_OPTIONS`，使用测试环境的浏览器存储实现。

### 完整直连播放验证

使用生产构建和同一份 AMS 副本，从 SITE `24384_22399` 的会话 5 播放至 1214。按会话号合并节点版本和属性历史，去重、排序后得到 498 个时间点。通过 DOM 的 `data-displayed` 逐一确认实际显示顺序，记录活动图层及构件数，退出后确认图层已释放。会话 643 与 645 间的可见构件减少 9 个。此项检查不涵盖每个历史构件的全量属性核验。
