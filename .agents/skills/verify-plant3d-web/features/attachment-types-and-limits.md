# 附件类型与上限

设计人员在发起面板的「模型附件」区上传文件。除了 PDF 和 Word，DWG、DXF、Excel 和图片也能上传。一张单最多 10 个文件，单个文件不超过 50 MB，超出的在页面上就被拒掉，不发上传请求。

## Sub-features

- `attach-other-types` DWG、DXF、Excel、PNG、JPG 上传成功，并能按附件地址取回原文件。
- `attach-count-limit` 第 11 个文件被拒，页面提示已达到最大文件数量限制。
- `attach-remove` 移除一个已上传的文件，后端的附件一起删除。
- `attach-size-limit` 超过 50 MB 的文件被拒，页面提示文件大小超过限制。
- `attach-saved-with-form` 保存单据后，附件随单据一起保存。

## How to get to it (user POV)

- 设计人员从 PMS 打开新单，从 Ribbon「校审 → 发起编校审」打开发起面板，在「模型附件」区点选或拖入文件。文件选中后立即上传。
- 每个文件右侧的移除按钮删掉这个文件。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 用例会建一张单并上传附件，命令必须带 `--allow-writes`。

- **整条跑。** 执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive supplement attachments --allow-writes`。输出里 A1 到 A5 都是 VERIFIED，汇总行的 NOT VERIFIED 为 0，退出码 0。本机约 1 分钟。
- **A1 其余类型。** 选 DWG、DXF、XLSX、PNG、JPG 各一个。五次 `POST /api/review/attachments` 都返回 200。再按返回的附件地址取文件，字节数与原文件一致。
- **A2 个数上限。** 再选 6 个 CSV。前 5 个上传，第 6 个不上传，页面提示「已达到最大文件数量限制（10 个）」并点名这个文件。
- **A3 移除。** 点最后一个文件的移除按钮。`DELETE /api/review/attachments/{id}` 返回 200，列表剩 9 个。
- **A4 大小上限。** 选一个 51 MB 的 PDF。没有上传请求，列表里这个文件标「文件大小超过 50MB 限制」。
- **A5 随单保存。** 移除超限文件，填包名，保存。`workflow/sync` 的 `query` 读回 9 个附件。
- **证明。** 证据在 `<序号>-supplement-attachments/`：`result.json` 列出每个验证点的结论和明细，另有 `stdout.log` 和四张截图。

## Gotchas

- 超限的文件不是不进列表，而是以出错条目留在列表里。不移除它，保存会被「附件尚未就绪」拦住。
- 上传是并发的，接口返回的顺序和选择的顺序无关。脚本按附件名对照字节数。
- 个数和大小上限是在页面上拦的。后端有没有同样的限制，这条配方没有验证。
- 测试文件是各格式的最小合法文件，由脚本生成在证据目录的 `fixtures/` 下。51 MB 的那个用完就删。
- 新单不会自动弹出发起面板，脚本等页面稳定后从 Ribbon 打开，不等 60 秒。
