# E3D 专业色的构件规则

在网页的「设置 → 模型显示」中选择「E3D 专业色」。使用 E3D 外观时，先切换外观预设，再选专业色。预设初始会使用「E3D 出厂」的统一浅灰。

配色来自 rs-server 工单 ICVZ79、ICVZO1、IB9D2S、IB8S8I 和 IB8SNG 的六张截图。下表列出 [模型显示配置](../../public/config/model-display.config.json) 中的 sRGB 基色。屏幕像素还受光照、反射和透明度影响。

| 对象 | 代表类型 | PDMS 色名或编号 | 基色 |
| --- | --- | --- | --- |
| 管线与托盘 | TUBI、ELBO、BEND、FTUB、CTRAY | green | `#00BC00` |
| 支架及型钢 | SUPPO、SCTN、GENSEC | tan | `#BC8D7D` |
| 管夹 | PCLA | 229 | `#BC00BC` |
| 吊杆与吊架连接件 | HROD、HELE | royalblue | `#003EFF` |
| 面板 | PANE、PANEL | lightblue | `#AAD3FF` |
| 吊架和板件附件 | HANG、PFIT | orangered | `#FF7E00` |

- ICVZ79 和 ICVZO1 的支架、IB8S8I 和 IB8SNG 的未选中型钢都呈暖棕色。部分支架用 STRU 建模，按实际叶子类型区分。普通 STRU、BOX 和 CYLI 不套用支架色。只有 SCTN 或 GENSEC 时无法判断用途，同类型的普通型钢也使用暖棕色。
- ICVZO1 的板件呈蓝色，IB8S8I 的板件接近灰色。PANE 也可能是房间面板，网页沿用 45% 不透明度。IB8SNG 的橙色连接部位用于指导附件配色。
- IB9D2S 的管夹有选中轮廓。常态采用较深的紫红，避免与网页选中时的亮品红混淆。红框、测量线、定位红面和蓝色选中件不作为通用材质依据。

## 加载和切换

工程记录有时只返回叶子类型，缺少专业编号或上级类型。主题的 `routeDisciplineByNoun` 给这些管件指定备用的专业色，引用 `disciplineMaterials`，不修改模型的专业属性。已有的专业、上级配色和实例指定色优先于这项补色。阀门、法兰、仪表等仍用强调色，无效直管仍走告警材质。

更换配置后可运行 `npm test -- src/utils/three/dtx/e3dPalette.test.ts`，验证随包配置、专业与类型优先级、出厂灰、实例覆盖以及导出再加载。
