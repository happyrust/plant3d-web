# 三维尺寸标注 API 使用指南

本文说明 `src/dimension/` 下当前三维尺寸标注系统的接入、创建、编辑、持久化、外部尺寸、导出与故障处理方式。系统通过一个透明 Canvas 2D 覆盖层，将设计空间中的三维尺寸投影为始终可读的屏幕尺寸标注。

> 当前状态（2026-07-20）
>
> - 项目级统一入口是 `@/dimension`，它是仓库内部 API，不是独立发布的 npm 包。
> - 当前实现是新的文档/视口分离系统；`docs/notes/solvespace-dimension-dataflow.md` 等旧文档描述的 `store.dimensions` 链路不再是接入依据。
> - `DIMENSION_V2_CUTOVER` 默认开启，但 `createDimensionSystem()` 本身不读取功能开关；是否创建系统由宿主页面决定。
> - 尺寸几何一律使用设计空间“米”。DTX 模型通常以毫米为源坐标，必须通过查看器适配器完成换算。
> - 用户尺寸可编辑、可持久化；MBD 和 BRAN 净距等外部尺寸只读，只能整体替换、选择或临时隐藏。
> - 当前没有独立的“尺寸 HTTP 接口”；网络持久化通过 `DimensionDocumentRepository` 抽象，校审场景复用 review record API。
> - 默认字体从 `/fonts/unicode.lff.bin` 加载，浏览器必须支持 `fetch` 和 `DecompressionStream('gzip')`。

## 快速开始

### 准备两个重合的 Canvas

尺寸系统需要：

1. `inputCanvas`：查看器原有 Canvas，负责接收指针事件。
2. `overlayCanvas`：透明覆盖 Canvas，只负责绘制尺寸。

```html
<div class="viewer-shell">
  <canvas id="viewer-canvas" class="viewer-canvas"></canvas>
  <canvas id="dimension-canvas" class="dimension-canvas" aria-hidden="true"></canvas>
</div>
```

```css
.viewer-shell {
  position: relative;
  width: 100%;
  height: 100%;
}

.viewer-canvas,
.dimension-canvas {
  width: 100%;
  height: 100%;
}

.dimension-canvas {
  position: absolute;
  inset: 0;
  z-index: 10;
  pointer-events: none;
}
```

`overlayCanvas` 必须与 `inputCanvas` 的 CSS 尺寸和位置完全一致。不要给覆盖层开启指针事件；尺寸系统会在 `inputCanvas` 的捕获阶段自动注册指针监听器。

### 创建 DTX 尺寸系统

下面示例使用项目现有的 DTX 适配器、本地文档仓库和本地崩溃恢复日志。`measurementTools.queryDimensionSnapCandidates()` 代表当前测量模块提供的捕捉候选查询函数。

```typescript
import { Vector3 } from 'three';

import {
  createDimensionSystem,
  createDtxDimensionViewerAdapter,
  DtxDimensionSnapPort,
  LocalStorageDimensionCommandJournal,
  LocalStorageDimensionDocumentRepository,
  localDimensionDocumentId,
  type DimensionSystem,
  type Vec3,
} from '@/dimension';

const inputCanvas = document.querySelector<HTMLCanvasElement>('#viewer-canvas')!;
const overlayCanvas = document.querySelector<HTMLCanvasElement>('#dimension-canvas')!;
const container = inputCanvas.parentElement!;

const scope = 'project=aps|db=250160';
const repository = new LocalStorageDimensionDocumentRepository(
  window.localStorage,
  scope,
);

const viewerAdapter = createDtxDimensionViewerAdapter({
  getCamera: () => dtxViewer.camera,
  getMillimetresToScene: () => dtxLayer.getGlobalModelMatrix(),
  getContainer: () => container,
});

const sceneWorldToDesignMetres = (point: Vec3): Vec3 => {
  const inverse = viewerAdapter.getDesignToWorld().clone().invert();
  const design = new Vector3(...point).applyMatrix4(inverse);
  return [design.x, design.y, design.z];
};

const snapPort = new DtxDimensionSnapPort({
  queryMeasurementCandidates: screen =>
    measurementTools.queryDimensionSnapCandidates(inputCanvas, screen),
  sceneWorldToDesignMetres,
});

const created = await createDimensionSystem({
  overlayCanvas,
  inputCanvas,
  viewer: viewerAdapter,
  journal: new LocalStorageDimensionCommandJournal(window.localStorage),
  context: {
    documentId: localDimensionDocumentId(scope),
  },
  repository,
  snapPort,
  requestFrame: callback => window.requestAnimationFrame(callback),
  cancelFrame: id => window.cancelAnimationFrame(id),
});

if (!created.ok) {
  const message = created.error instanceof Error
    ? created.error.message
    : String(created.error);
  throw new Error(`尺寸系统初始化失败（${created.stage}）：${message}`);
}

let dimensionSystem: DimensionSystem | null = created.system;
dimensionSystem.notifyViewerChanged();
```

`createDimensionSystem()` 会并行加载字体和文档。任何一项失败都会返回带阶段信息的失败结果，并且不会挂载半工作状态的画布或事件监听器。

### 启动交互式尺寸创建

```typescript
import {
  createAngularEditSession,
  createLinearEditSession,
  createProjectedEditSession,
  createRadialEditSession,
  type DimensionKind,
} from '@/dimension';

const actor = {
  actorId: currentUser.id,
  actorRole: String(currentUser.role),
};

const uniqueId = (prefix: string): string =>
  typeof crypto.randomUUID === 'function'
    ? `${prefix}-${crypto.randomUUID()}`
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

function startDimensionCreation(kind: DimensionKind): void {
  const system = dimensionSystem;
  const activeSnapPort = system?.snapPort;
  if (!system || !activeSnapPort) {
    throw new Error('尺寸系统或捕捉端口尚未就绪');
  }
  if (system.hasPendingRecovery()) {
    throw new Error('请先恢复或放弃未保存的尺寸修改');
  }

  const input = {
    snapPort: activeSnapPort,
    actor,
    createDimensionId: () => uniqueId('dimension'),
    createCommandId: () => uniqueId('dimension-command'),
    now: Date.now,
    onPreview: (preview: Parameters<typeof system.viewport.setPreview>[0]) => {
      system.viewport.setPreview(preview);
    },
  };

  const edit = kind === 'linear'
    ? createLinearEditSession(input)
    : kind === 'projected'
      ? createProjectedEditSession(input)
      : kind === 'angular'
        ? createAngularEditSession(input)
        : createRadialEditSession(input);
  system.pointer.start(edit);
}

startDimensionCreation('linear');
```

系统在编辑会话进入 `ready` 后，于下一次 `inputCanvas` 的 `pointerup` 自动生成命令并写入文档。使用 `system.pointer` 时，不要再手工调用 `edit.commit()`。

每条尺寸和命令都必须有唯一 ID。下文为突出 API 结构而直接使用 `crypto.randomUUID()`；部署在不提供该函数的非安全 HTTP 环境时，应改用上面的兼容工厂或项目统一 ID 服务。

### 响应查看器变化并释放资源

相机、容器尺寸、设备像素比或模型矩阵变化后，必须通知尺寸系统：

```typescript
const notifyDimensionViewerChanged = (): void => {
  dimensionSystem?.notifyViewerChanged();
};

dtxViewer.controls.addEventListener('change', notifyDimensionViewerChanged);

const resizeObserver = new ResizeObserver(notifyDimensionViewerChanged);
resizeObserver.observe(container);

function disposeDimensionIntegration(): void {
  resizeObserver.disconnect();
  dtxViewer.controls.removeEventListener(
    'change',
    notifyDimensionViewerChanged,
  );
  dimensionSystem?.dispose();
  dimensionSystem = null;
}
```

`notifyViewerChanged()` 只同步投影器并触发尺寸覆盖层自己的按需渲染，不要求宿主额外调用尺寸绘制函数。`dispose()` 可重复调用，并会移除指针监听器、取消待处理帧、清空 Canvas 和释放订阅。

## 理解系统边界

```mermaid
flowchart LR
  Host[宿主 Viewer / Vue 页面] --> Facade[createDimensionSystem]
  Facade --> Document[DimensionDocumentSession]
  Facade --> Viewport[DimensionViewport]
  Facade --> Pointer[DimensionPointerController]
  Repository[DocumentRepository] --> Document
  Journal[CommandJournal] --> Document
  Snap[DimensionSnapPort] --> Pointer
  Resolver[AnchorResolver] --> Document
  Document -->|用户尺寸状态| Viewport
  External[ExternalDimensionRegistry] -->|只读外部尺寸| Viewport
  Pointer -->|意图命令| Document
  Viewer[Camera / Matrix / Size] --> Viewport
  Viewport --> Canvas[透明 Canvas 2D]
```

各层职责如下：

| 层 | 职责 | 不负责 |
| --- | --- | --- |
| `DimensionDocumentSession` | 用户尺寸状态、命令、撤销/重做、脏状态、日志 | 相机、绘制、外部尺寸 |
| `DimensionViewport` | 三维投影、布局、命中、预览、选择、Canvas 绘制 | 业务持久化、用户权限来源 |
| `DimensionPointerController` | 指针分发、编辑会话提交、事件消费 | 自行构造捕捉数据 |
| `ExternalDimensionRegistry` | MBD/净距等只读尺寸的分源替换和隐藏 | 写入用户文档 |
| `DimensionDocumentRepository` | 加载和保存完整尺寸文档 | 本地崩溃日志 |
| `DimensionCommandJournal` | 保存尚未成功持久化的用户命令 | 自动决定是否恢复 |

尺寸标注与“测量”是两个独立子系统。尺寸标注用于形成可编辑、可审阅或来自 MBD 的工程尺寸；距离、角度、高程等测量工具仍使用各自的测量 API。

## 尺寸类型和交互顺序

| 类型 | `kind` | 捕捉顺序 | `flipActiveSession()` |
| --- | --- | --- | --- |
| 线性尺寸 | `linear` | 点 A → 点 B | 翻转尺寸线所在侧 |
| 投影尺寸 | `projected` | 点 A → 点 B → 方向，或选择 X/Y/Z | 翻转尺寸线所在侧 |
| 角度尺寸 | `angular` | 顶点 → 射线 A 上一点 → 射线 B 上一点 | 切换小角/大角 |
| 半径/直径 | `radial` | 优先一次捕捉圆/圆弧；否则中心 → 圆周点 → 法向 | 切换半径/直径显示 |

常用控制：

```typescript
dimensionSystem?.pointer.selectDesignAxis('x');
dimensionSystem?.pointer.flipActiveSession();
dimensionSystem?.pointer.pointerCancel();

window.addEventListener('keydown', (event) => {
  const result = dimensionSystem?.pointer.keyDown(event);
  if (result?.consumed) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
});
```

注意：

- 选择投影轴或径向法向的 X/Y/Z 后，会话进入 `ready`；随后在查看器 Canvas 上单击并释放即可提交。
- `Escape` 只会取消活动编辑会话，普通按键返回 `{ consumed: false }`。
- `pointer.start(newSession)` 会先取消旧会话。
- 创建和重新绑定默认捕捉阈值是 18 CSS 像素。
- 指针控制器默认命中容差是 6 CSS 像素。

### 使用现有 Vue 命令总线

仓库内置的 `DimensionToolbar.vue` 通过 `emitCommand()` 发出以下命令，`ViewerPanel.vue` 负责转发到尺寸 API：

| 命令 ID | 行为 |
| --- | --- |
| `panel.dimension` | 打开/激活尺寸标注面板，由 `DockLayout.vue` 处理 |
| `dimension.create.linear` | 启动线性尺寸创建 |
| `dimension.create.projected` | 启动投影尺寸创建 |
| `dimension.create.angular` | 启动角度尺寸创建 |
| `dimension.create.radial` | 启动半径/直径尺寸创建 |
| `dimension.axis.x/y/z` | 给当前会话选择设计轴 |
| `dimension.flip` | 翻转当前会话意图 |
| `dimension.undo` | 撤销上一条用户尺寸命令 |
| `dimension.redo` | 重做上一条用户尺寸命令 |
| `dimension.cancel` | 取消当前编辑会话 |

SVG 导出按钮当前不是全局命令：`DimensionToolbar.vue` 发出组件事件 `export-svg`，由 `DimensionPanelDock.vue` 直接调用 `system.exportSvg()`。

## 接入查看器、坐标和捕捉

### 实现查看器适配器

通用 Three.js 查看器可以直接实现 `DimensionViewerAdapter`：

```typescript
import { Matrix4, type Camera } from 'three';

import type { DimensionViewerAdapter } from '@/dimension';

const designToWorld = new Matrix4();

const viewer: DimensionViewerAdapter = {
  getCamera(): Camera | null {
    return threeCamera;
  },
  getDesignToWorld(): Matrix4 {
    return designToWorld.clone();
  },
  getSize() {
    const rect = container.getBoundingClientRect();
    return {
      widthCssPx: rect.width,
      heightCssPx: rect.height,
      dpr: window.devicePixelRatio || 1,
    };
  },
};
```

`getDesignToWorld()` 的含义是“设计空间米 → Three.js 场景世界坐标”。如果场景世界坐标本来就是米且没有额外模型变换，可返回单位矩阵。

DTX 的全局模型矩阵表示“模型毫米 → 场景世界”。`createDtxDimensionViewerAdapter()` 会在它后面乘以 `scale(1000)`，从而得到“设计米 → 场景世界”。不要再对该适配器额外乘一次 1000。

方向向量不能直接按点坐标做含平移的矩阵变换。当前接线采用“变换原点和端点后相减”：

```typescript
const sceneDirectionToDesign = (direction: Vec3): Vec3 => {
  const origin = sceneWorldToDesignMetres([0, 0, 0]);
  const endpoint = sceneWorldToDesignMetres(direction);
  return [
    endpoint[0] - origin[0],
    endpoint[1] - origin[1],
    endpoint[2] - origin[2],
  ];
};
```

### 提供捕捉端口

`DimensionSnapPort` 是交互创建和重新绑定锚点的唯一几何入口：

```typescript
type DimensionSnapPort = {
  query(input: {
    screen: { x: number; y: number };
    capabilities: readonly ('point' | 'direction' | 'circle' | 'arc')[];
    thresholdPx: number;
  }): readonly SnapCandidate[];
};
```

候选必须按优先级从高到低返回，编辑会话始终选第一个。`DtxDimensionSnapPort` 会自动：

- 丢弃超过阈值或距离不是有限数的候选；
- 将场景世界坐标转换为设计空间米；
- 按捕捉来源优先级、屏幕距离、候选 ID 稳定排序；
- 将 `ptset` 映射为精确 `p-point`；
- 将实例位置映射为精确 `instance-origin`；
- 将基本体关键点映射为精确 `primitive-key-point`；
- 将网格拾取点映射为近似 `model-surface`；
- 在上游候选提供相应几何时生成 `direction`、`circle` 和 `arc` 能力。

自定义端口返回的每个候选至少应包含：

```typescript
const candidate = {
  id: 'candidate-42',
  capability: 'point' as const,
  anchor: {
    snapshot: [1.2, 0.4, 3.5] as const,
    accuracy: 'exact' as const,
    semanticRef: {
      source: 'p-point' as const,
      refno: '2013286704/476',
      candidateId: 'candidate-42',
    },
  },
  label: 'P1',
  distancePx: 3.2,
};
```

`snapshot` 使尺寸在语义数据暂时不可用时仍有最后一次几何快照；`semanticRef` 使模型重新加载后可以重新解析锚点。

### 指针事件仲裁

系统在 `inputCanvas` 的捕获阶段监听：

- `pointerdown`
- `pointermove`
- `pointerup`
- `pointercancel`
- `pointerleave`

尺寸层消费事件时调用 `preventDefault()` 和 `stopImmediatePropagation()`。宿主无需再次转发指针事件。

- 右键平移、中键缩放，创建尺寸时也能操作相机，不会拾点或提交。
- 导航态下，在只读标注上按住左键可旋转相机。指针移动始终不超过 3 CSS 像素时，抬起才选中该标注。再次单击管道尺寸会返回支管。
- 在可编辑的标签、尺寸线、角弧和引线上按下左键可立即开始拖动。工具模式及分屏对比保留原有的按下选中行为。
- 接入相机拖动时，用 `pointer.setCameraDragGate` 指定可旋转的场景。相机要收到完整的按下和抬起事件。宿主在 `pointerup` 处理里检查 `pointer.ownsClick(event)`，避免点选穿透到模型。长按设置旋转中心时跳过 `pointer.hasPendingClick` 的手势。

## 创建和管理用户尺寸

### 直接通过命令创建

不需要鼠标交互时，可直接构造领域记录并调用 `document.apply()`：

```typescript
import type { UserDimensionRecord } from '@/dimension';

const at = Date.now();
const record: UserDimensionRecord = {
  id: crypto.randomUUID(),
  kind: 'linear',
  a: {
    snapshot: [0, 0, 0],
    accuracy: 'exact',
  },
  b: {
    snapshot: [1.25, 0, 0],
    accuracy: 'exact',
  },
  placement: {
    offsetM: 0.15,
    labelT: 0.5,
    side: 1,
  },
  authorId: currentUser.id,
  authorRole: String(currentUser.role),
  createdAt: at,
  updatedAt: at,
  validity: 'valid',
};

const applied = dimensionSystem!.document.apply({
  type: 'create',
  commandId: crypto.randomUUID(),
  actorId: currentUser.id,
  actorRole: String(currentUser.role),
  at,
  record,
});

if (!applied.ok) {
  throw new Error(`创建尺寸失败：${applied.reason}`);
}
```

该记录表示 1.25 米的线性尺寸，默认格式下显示为 `1250.00`。用户尺寸不能携带权威文本；显示值必须由几何和格式策略统一推导。

### 选择和监听状态

```typescript
const offDocument = dimensionSystem!.document.subscribe((state) => {
  console.log('尺寸记录已更新', state.records);
});

const offSelection = dimensionSystem!.viewport.subscribeSelection((id) => {
  console.log('当前尺寸选择', id);
});

dimensionSystem!.viewport.setSelection(record.id);
const selectedId = dimensionSystem!.viewport.getSelection();

// 组件卸载时调用
offDocument();
offSelection();
```

`document.subscribe()` 和 `viewport.subscribeSelection()` 不会立即回调；订阅前应先读取一次 `document.state` 或 `viewport.getSelection()`。

### 拖动尺寸位置

给指针控制器注册编辑工厂后，点击尺寸文字、尺寸线、角弧或引线即可启动位置编辑：

```typescript
import {
  canEditUserDimension,
  createPlacementEditSession,
} from '@/dimension';

dimensionSystem!.pointer.setEditSessionFactory((target) => {
  if (!['label', 'dimension', 'arc', 'leader'].includes(target.part)) {
    return null;
  }

  const system = dimensionSystem!;
  const item = system.document.state.records.find(
    record => record.id === target.dimensionId,
  );
  if (
    !item
    || !canEditUserDimension(
      { id: currentUser.id, role: String(currentUser.role) },
      item,
    )
  ) {
    return null;
  }

  return createPlacementEditSession({
    record: item,
    actor: {
      actorId: currentUser.id,
      actorRole: String(currentUser.role),
    },
    createCommandId: () => crypto.randomUUID(),
    now: Date.now,
    onPreview: preview => system.viewport.setPreview(preview),
    placementAt: screen => system.viewport.placementAtScreen(item, screen),
  });
});
```

当前权限规则是：只有尺寸作者或角色名不区分大小写等于 `admin` 的用户可修改用户尺寸。外部尺寸不会进入编辑工厂。

### 重新绑定锚点

```typescript
import { createRebindEditSession } from '@/dimension';

const system = dimensionSystem!;
const edit = createRebindEditSession({
  record,
  anchorSlot: 'a',
  snapPort: system.snapPort!,
  actor: {
    actorId: currentUser.id,
    actorRole: String(currentUser.role),
  },
  createCommandId: () => crypto.randomUUID(),
  now: Date.now,
  onPreview: preview => system.viewport.setPreview(preview),
});

if (edit) {
  system.pointer.start(edit);
}
```

合法锚点槽位：

| 尺寸类型 | 槽位 |
| --- | --- |
| `linear`、`projected` | `a`、`b` |
| `angular` | `vertex`、`rayA`、`rayB` |
| `radial` | `center`、`rim` |

### 删除、切换角弧和半径显示

所有修改都通过带完整操作者元数据的命令提交：

```typescript
const metadata = {
  commandId: crypto.randomUUID(),
  actorId: currentUser.id,
  actorRole: String(currentUser.role),
  at: Date.now(),
};

dimensionSystem!.document.apply({
  ...metadata,
  type: 'delete',
  dimensionId: record.id,
});

dimensionSystem!.document.apply({
  ...metadata,
  commandId: crypto.randomUUID(),
  type: 'set-angle-arc',
  dimensionId: angularRecord.id,
  arcChoice: 'major',
});

dimensionSystem!.document.apply({
  ...metadata,
  commandId: crypto.randomUUID(),
  type: 'set-radial-display',
  dimensionId: radialRecord.id,
  display: 'diameter',
});
```

不要复用 `commandId`。同一会话检测到重复命令 ID 时返回 `invalid-command`。

### 撤销和重做

```typescript
const actor = {
  actorId: currentUser.id,
  actorRole: String(currentUser.role),
};

if (dimensionSystem!.document.canUndo) {
  dimensionSystem!.document.undo(
    actor,
    Date.now(),
    crypto.randomUUID(),
  );
}

if (dimensionSystem!.document.canRedo) {
  dimensionSystem!.document.redo(
    actor,
    Date.now(),
    crypto.randomUUID(),
  );
}
```

撤销和重做本身也是新命令，会写入恢复日志。默认成功持久化或接受重放状态后会清空内存撤销栈；调用 `persistDocument({ preserveHistory: true })` 可保留当前页面内的撤销/重做历史。

## 持久化、冲突和崩溃恢复

### 选择文档仓库

`repository` 是可选项，但 `journal` 是必选项：

| 配置 | 加载行为 | `persistDocument()` |
| --- | --- | --- |
| 不传 `repository` | 使用 `context` 创建空文档 | 返回 `null` |
| `LocalStorageDimensionDocumentRepository` | 按 scope 加载本地文档 | 乐观版本保存到 `localStorage` |
| `ReviewDimensionRepository` | 从校审记录加载最新尺寸文档 | 创建带尺寸快照的新校审记录 |
| 自定义 `DimensionDocumentRepository` | 由实现决定 | 必须返回统一的保存结果 |

自定义仓库接口：

```typescript
type DimensionDocumentRepository = {
  load(context: {
    taskId?: string;
    formId?: string;
  }): Promise<DimensionDocumentState>;

  save(
    state: DimensionDocumentState,
  ): Promise<
    | { ok: true; state: DimensionDocumentState }
    | { ok: false; reason: 'conflict'; latest: DimensionDocumentState }
    | {
        ok: false;
        reason: 'network' | 'forbidden' | 'invalid';
        message: string;
      }
  >;
};
```

保存成功时，仓库返回的 `state.baseVersion` 应是服务端确认后的新版本。当前系统使用完整文档快照，不向仓库发送增量命令。

持久化快照 `SnapshotDimensionDocument` 只包含 `schemaVersion`、`documentId` 和 `records`；`taskId`、`formId` 与 `baseVersion` 属于仓库上下文。当前 `ReviewDimensionRepository` 保存时发送 `dimensionDocumentBaseVersion`，并从返回记录的 `dimensionDocumentVersion` 恢复新 `baseVersion`；包含最新尺寸文档的 HTTP 409 会映射为统一的 `conflict` 结果。

### 显式保存和处理冲突

```typescript
const saved = await dimensionSystem!.persistDocument({
  preserveHistory: true,
});

if (saved && !saved.ok) {
  if (saved.reason === 'conflict') {
    const preview = dimensionSystem!.stageRecovery(saved.latest);
    console.warn('尺寸保存冲突', {
      canApply: preview?.applied.length ?? 0,
      rejected: preview?.rejected.length ?? 0,
    });
  } else {
    console.error('尺寸保存失败', saved.message);
  }
}
```

用户确认保留本地命令时：

```typescript
const accepted = dimensionSystem!.acceptRecovery();
console.info('已重放命令', accepted?.applied.length ?? 0);
console.warn('未能重放命令', accepted?.rejected ?? []);
```

用户决定采用远端最新文档时：

```typescript
dimensionSystem!.discardRecovery();
```

`persistDocument()` 会隔离保存开始时的命令。如果保存期间又产生新命令，系统会把这些后续命令重放到仓库返回的新状态上；重放失败时返回 `invalid`，不会静默丢失修改。

### 启动时恢复未保存命令

`LocalStorageDimensionCommandJournal` 的键格式为：

```text
plant3d-web-dimension-journal-v1:<documentId>
```

创建系统时若发现日志命令：

- `pendingRecoveryCommands` 保存原始命令；
- `hasPendingRecovery()` 返回 `true`；
- 命令不会自动应用到文档；
- `getRecoveryPreview()` 返回可应用和被拒绝的命令；
- 宿主必须让用户调用 `acceptRecovery()` 或 `discardRecovery()`。

这是有意的安全行为，避免在加载了更新版本的文档后自动覆盖他人修改。日志最多保存 500 条命令；超过上限会抛出 `DimensionCommandJournalOverflowError`。

### 实现本地自动保存

尺寸系统不内置自动保存策略。宿主可监听文档并做防抖保存：

```typescript
let autosaveTimer: number | null = null;

const offAutosave = dimensionSystem!.document.subscribe(() => {
  if (autosaveTimer !== null) window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(async () => {
    const system = dimensionSystem;
    if (!system?.document.dirty || system.hasPendingRecovery()) return;

    const result = await system.persistDocument({ preserveHistory: true });
    if (result && !result.ok && result.reason === 'conflict') {
      system.stageRecovery(result.latest);
    }
  }, 400);
});
```

组件卸载时应取消计时器并调用 `offAutosave()`。

### 迁移旧 V5/V6 本地数据

`createDimensionSystem()` 和本地仓库不会自行扫描旧键。当前 `ViewerPanel.vue` 的仓库包装层只在新文档为空时执行一次迁移：

```typescript
import {
  loadArchivedDimensionArchives,
  migrateLegacyDimensionArchives,
} from '@/dimension';

const archives = loadArchivedDimensionArchives(
  window.localStorage,
  scope,
);

if (archives.length > 0) {
  const migration = migrateLegacyDimensionArchives(archives, {
    documentId: localDimensionDocumentId(scope),
    actorId: currentUser.id,
    actorRole: String(currentUser.role),
  });

  console.warn('旧尺寸迁移诊断', migration.diagnostics);
  const saved = await repository.save(migration.state);
  console.info('旧尺寸迁移保存结果', saved);
}
```

迁移器当前支持旧线性和角度尺寸。仅有旧世界坐标、结构损坏或无法解析的记录会产生诊断并可能成为无效尺寸；旧文字覆盖和旧参考标志会被明确忽略。应保留并检查 `diagnostics`，不要把无诊断视为迁移成功的唯一条件。

## 接入只读外部尺寸

### 自动标注管线和支管

打开模型时默认跟随 `show_refno` 和模型树中已显示的管线（PIPE）、支管（BRAN）。整条管线只展开一级支管，按编号去重，自动分批取标注。撤下管线或停用跟随时会中止对应的支管列表读取。切换来源后，迟到的回复不会覆盖新标注。打开或关闭尺寸面板不改变标注来源。

| 地址参数 | 标注范围 |
| --- | --- |
| `?show_refno=24381_145310` | 自动取该管线下的支管。已有其他可见管线和支管时一起标注。 |
| `?mbd_refno=24381_145311,24381_145337` | 只按指定列表取标注，默认首批最多 32 个对象。该列表优先于自动跟随设置。 |
| `?mbd_auto=0` 或 `?mbd_refno=` | 停用自动跟随。清空面板中的标注列表也会停用。 |
| `?mbd_limit=16` 或 `?mbd_limit=all` | 显式限制输入数或加载全部。自动跟随默认处理全部支管。 |

自动跟随时，单支或整批标注读取超过 15 秒，等待 1 秒后只重试该请求一次。切换来源会取消等待。某批读取失败时仍保留其他批的成功结果，逐支读取失败时只记录该支的错误。手动列表保留原有超时行为。

从「视图」打开「尺寸标注」，点击「跟随模型自动标注」可恢复跟随，并清除手动列表和数量限制。展开「支管明细」可按编号、读数或标牌搜索。点击某行会定位到对应测点或目标，临时展开因视距或密度收纳的读数。手动隐藏的项目需要先恢复。多支管可点「只看这支」临时隔离标注，点「恢复全部」返回总览。隔离不会覆盖单项显隐设置。

### 查找和复核工程标注

打开「尺寸标注」的「支管明细」，输入支管号、构件号、直段、读数或工程类别。搜索「角度」可找到安装角和带有角度值的弯头或弯管。绕轴转角和对管轴的倾角按来源区分。同值时用构件号或直段号辨认。悬停或键盘聚焦可以预亮已加载的构件，点击后定位。

- 在「MBD 图元类别」中先保留需要的类别，再取消其他类别。显式筛选在近景独立排版，保留支管隔离、手动隐藏、画面裁剪和碰撞避让。退出单项后仍按原筛选显示。
- 选中安装角后可点「正对角度平面」，再点「返回原视角」。切换标注、模型变换或关闭查看器会使旧恢复操作失效。
- 焊口号和焊点、同一流向箭头、坡度三角形和斜管分量可成组定位。筛选或手动隐藏会限制组内显示。绘图、点选和 SVG 使用同一帧的可见内容。
- 左键短按只读标注可选中。导航时从读数上拖动仍可旋转，中键和右键保留相机操作。目标在画面外时点击「回到支管」。

连排截面、局部夹角和结构精算的判读条件见[施工定位说明](../features/pipe-section-and-structure-readings.md)。

### 三维管道的视距和焦点

- 远景保留已装载的标注包。管道标注在画面、点选索引和 SVG 中同步隐藏。视距按测点处每米占用的 CSS 像素计算，达到 90 px/m 进入近景，低于 70 px/m 退出。浏览器像素比不改变门槛。
- 近景 B 模式自动聚焦一支。优先采用手动隔离、明确选中或定位的支管，再比较画面中心距离、可见跨度和遮挡。新候选保持优势 250 ms 后切换。主尺寸优先，默认最多六条，180 px/m 起允许次级尺寸。仅有支架定位尺寸的包也可以独立显示。
- 单段 C 模式可通过点选尺寸、能可靠匹配的模型管段或明细定位进入。同一测点关联多段且无法区分时，只聚焦已确认的支管。再次点选、点击空白、按 Esc 或使用「返回支管」退出。手动隔离和隐藏状态保留。若局部放大后看不到支管主尺寸，返回时重新取景。
- 明细保留因视距、聚焦和排版暂时收纳的条目。坐标牌、坡度、角度等按需定位。分级关闭（`mbd_lod=0`）恢复完整显示调试路径。平贴（`mbd_3d=0`）不应用三维聚焦规则。

如果整包没有线性尺寸，只有来源为毫米、首尾连接标牌与命名引线能唯一配对、端点可信时才显示「端点直距」或「首尾重合」。直距取首尾两点的空间距离，不能当作沿管长度、下料长度或轴向尺寸。端点未设、配对有歧义或整包为空时，查看面板诊断，前端不推算尺寸。

### 在尺寸面板查看 MBD 标注

单击尺寸只选中这一段。带有 `chain_id` 的线性尺寸可点「查看尺寸链」，再点某段的「定位」调整相机。按 Esc 关闭并返回入口。面板按 `chain_seq` 升序排列，缺失或重复时注明原因并沿用来源顺序。各段保留来源读数，不推算总长。

「临时隐藏整链」只影响同一归属对象、同一链的尺寸段。若部分段已隐藏，点击会隐藏剩余段，再点「临时显示整链」恢复全部段。三维模式下，方向文字和调整焊附加长度随主尺寸隐藏。恢复主尺寸时，单独隐藏过的小字仍保持隐藏。平贴模式（`mbd_3d=0`）保留各图元的独立显隐。

多输入时，面板按标注包的 `subject.refno` 区分归属对象和直段。同一对象的诊断、缺失类别和跳过图元只计一次。点击「查看归并去向」可查各输入对应的归属对象，失败项保留自己的原因。旧包未声明归属对象时按输入区分。分批加载的进度按处理过的输入数计算。

### 管道三维标注避让

聚焦后的相邻同向直段优先共用基线。尺寸按视口两侧空白、模型包围盒、控件、当前文字和引线试排。短段可将数字放在端点外侧。很长的管段按可见跨度安排读数，保持原始测点和来源长度。空间不足时收纳低优先级项目，可在明细定位。普通管道读数采用深蓝色，选中时采用深青色。主附文字成组保留现有避让和显隐规则。

聚焦着色只作用于可靠关联且已装载的管件，既有颜色覆盖、显隐和选择优先。方向投影完全重合时可旋转视角检查。完整显示调试路径仍保留原有密集标牌排版。

坡度文字可以避开读数，箭头保留在管段上。角度值和方向字可一起移开，角弧与两条界线保持原位。若最小字高使组内文字相碰，优先保留角度值的位置，在原方向一侧拉开方向字间距。整组都能放下才调整。若安装角或方向字仍在屏外或被固定控件挡住，会在剩余空白处按角度和方向分行排布，用引线连回原角弧。

位号确定位置后，斜管分量文字和整组角度文字会避开实际画出的引线。若仍有冲突，位号会在屏内重新选位，优先保留文字和箭头周围的空隙，并避开固定控件。两条引线交叉时，尝试调整标牌位置或成对换位，保留各自的真实目标。锚点在屏外且只有一个候选位置能容纳标签时，还会沿画布边缘寻找空位。

两块标牌都无法换位时，交叉处优先在较长引线上留出小段空白，便于辨认引线各自的走向。共用端点或过于靠近两条线端时保留原线。

若仍有线段穿过文字，内核只断开尺寸线、尺寸界线或引线的内部区间。斜视时，尺寸界线也会避开本段读数。位号引线端点若在字间空白处，按实际笔画计算缺口，两端都能留出可见线段时才断开。端点、箭头和不能安全断开的短线保留。避让不改求解器给出的测点、标值、链序或选择对象。相机运动期间，命中和 SVG 沿用画面已经绘出的线段，排版完成后再一起更新。

可从 `viewport.getLayouts()` 的 `derived.pipeConflicts` 查看保留的冲突对象 ID。它按文字外框检测，结果可能包含实际笔画之间的空隙。验收时配合截图和 SVG 核对。运行 `e2e/mbd-label-overlap.spec.ts` 可按视距导出对应的 `pipeConflicts` 和画面标注层。

当求解器报告 `linear.segment_spans_kink` 时，先检查断口两侧的端口和测点。若出现 `isodim.axis_span_collapsed`，先核对提示的实体管方向与直段轴。两种情况均保留有效尺寸，前端不使用空间直距补写轴向标值。

### 按来源替换

应用内的 MBD 装载由 `createMbdExternalSync` 处理，负责逐包校验、归并、诊断和多来源 ID 限定。以下示例仅演示独立接入一个 V2 标注包。默认严格处理无效图元，出错时撤下本次来源并向调用方报告原因。

```typescript
import { mbdV2ToExternalRecords, parseMbdV2PipeData, type DimensionSystem } from '@/dimension';

function replaceMbd(system: DimensionSystem, payload: unknown) {
  const parsed = parseMbdV2PipeData(payload);
  if (!parsed.ok) {
    system.replaceExternalSource('mbd', []);
    throw new Error(parsed.error);
  }
  const mapped = mbdV2ToExternalRecords(parsed.data);
  if (mapped.skipped.length > 0) {
    system.replaceExternalSource('mbd', []);
    throw new Error(mapped.skipped.map(item => item.reason).join('、'));
  }
  system.replaceExternalSource('mbd', mapped.records);
  return parsed.data.issues;
}
```

`meta.geometry_space` 为 `design_m` 时直接使用设计坐标，为 `source_mm` 时按 `source_to_design` 转换。尺寸读数采用上游标签。清空 MBD 可调用 `system.replaceExternalSource('mbd', [])`，其他来源保持不变。

### BRAN 净距结果

```typescript
import { branClearanceToExternalDimensions } from '@/dimension';

const mapped = branClearanceToExternalDimensions(
  clearanceCandidates,
  sceneWorldToDesignMetres,
);

dimensionSystem!.replaceExternalSource(
  'bran-clearance',
  mapped.records,
);
```

若输入提供有限的 `label_mm`，适配器将它作为权威标签，例如 `250mm`；否则由转换后的几何推导显示值。

### 选择和隐藏外部尺寸

```typescript
const registry = dimensionSystem!.externalRegistry;

registry.setHidden('mbd:beam:42', true);
registry.setHidden('mbd:beam:42', false);

const snapshot = registry.snapshot;
console.log(snapshot.records);
console.log(snapshot.visibleRecords);
console.log(snapshot.hiddenIds);
console.log(snapshot.hiddenByParentIds);
```

隐藏状态只存在于当前注册表实例中，不写入用户尺寸文档。面板和视口共用该注册表。`hiddenIds` 包含随主尺寸隐藏的小字，`hiddenByParentIds` 仅列出随主尺寸隐藏的图元。替换来源后，已移除或归属已变的图元不再继承原隐藏选择。所有来源的外部尺寸 ID 必须全局唯一，且记录的 `source` 必须与 `replaceExternalSource()` 参数一致，否则会抛错。

## 刷新语义锚点

模型重新加载、版本切换或候选几何更新后，可重新解析用户尺寸的语义锚点：

```typescript
const report = await dimensionSystem!.refreshAnchors();

console.log({
  skipped: report.skipped,
  records: report.records,
  invalidated: report.invalidated,
});
```

创建 DTX 解析器：

```typescript
import { DtxDimensionAnchorResolver } from '@/dimension';

const anchorResolver = new DtxDimensionAnchorResolver({
  loadCandidates: async (refno) => {
    const values = await measurementTools.loadDimensionAnchorCandidates(refno);
    return values.map(value => ({
      id: value.id,
      point: sceneWorldToDesignMetres(value.sceneWorld),
      accuracy: value.source === 'mesh_pick_point'
        ? 'approximate' as const
        : 'exact' as const,
      ...(value.direction
        ? { direction: sceneDirectionToDesign(value.direction) }
        : {}),
    }));
  },
});
```

将 `anchorResolver` 传给 `createDimensionSystem()`。需要恢复圆或圆弧尺寸时，候选还应提供设计空间中的 `circle`/`arc`：

```typescript
{
  circle: {
    center: [0, 0, 0],
    rim: [0.5, 0, 0],
    normal: [0, 0, 1],
  },
}
```

当前 DTX 解析器的限制：

- 需要 `semanticRef.refno` 和 `semanticRef.candidateId`；
- `model-surface` 无法稳定重解析，返回 `source-unavailable`；
- 无候选返回 `not-found`；
- 同 ID 出现多个候选返回 `ambiguous`；
- 任一必需锚点解析失败会把整条尺寸标为 `invalid`；
- 解析失败时保留已有几何快照，因此通常仍可用 `STALE` 样式显示。

锚点刷新是可重算的系统事件：它不会写入命令日志、不会改变脏状态，也不会清除撤销/重做栈。

## 格式、主题和导出

### 修改显示格式

默认策略：

```typescript
{
  lengthUnit: 'mm',
  lengthDecimals: 2,
  angleDecimals: 2,
  approximatePrefix: '~',
  stalePrefix: 'STALE ',
}
```

默认长度标签不附加单位后缀；角度附加 `°`，径向尺寸附加 `R` 或 `⌀`。显示单位只属于视口格式，不写入尺寸文档。

初始化时传入：

```typescript
const created = await createDimensionSystem({
  // 其余参数同前
  format: {
    lengthUnit: 'mm',
    lengthDecimals: 1,
    angleDecimals: 1,
    approximatePrefix: '约 ',
    stalePrefix: '失效 ',
  },
});
```

运行时修改：

```typescript
dimensionSystem!.viewport.setFormat({
  lengthUnit: 'cm',
  lengthDecimals: 2,
  angleDecimals: 2,
  approximatePrefix: '~',
  stalePrefix: 'STALE ',
});
```

### 修改主题

使用 `@/dimension` 导出的默认主题，按需覆盖颜色和线宽。

```typescript
import { SOLVESPACE_DIMENSION_THEME } from '@/dimension';

dimensionSystem!.viewport.setTheme({
  ...SOLVESPACE_DIMENSION_THEME,
  textHeightPx: 13,
  dimensionStrokeWidthPx: 1.5,
  colors: {
    ...SOLVESPACE_DIMENSION_THEME.colors,
    normal: '#00e5ff',
    selected: '#ff3b30',
  },
});
```

主题颜色必须覆盖 `normal`、`hovered`、`selected`、`invalid`、`approximate`、`external` 和 `external-reference`。

### 导出 SVG

```typescript
const svg = dimensionSystem!.exportSvg();
const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
const url = URL.createObjectURL(blob);

const link = document.createElement('a');
link.href = url;
link.download = `dimensions-${Date.now()}.svg`;
link.click();
URL.revokeObjectURL(url);
```

拾取和 SVG 使用当前已发布的几何与相机投影。来源切换或分帧绘制时，导出仍对应上一次完整画面。第一次发布前导出为空图。需要等待新包时，在替换前用 `viewport.subscribeLayouts` 订阅，收到目标布局后取消订阅。单个动画帧不足以保证大批量绘制完成。文字采用 LFF 矢量路径，避免接收端字体差异。

检视模式会在 SVG 的每组尺寸上保留画面的不透明度，默认可见尺寸为 65%，被遮挡的尺寸为 35%。工程模式保持不透明。导出元数据记录已发布的显示模式、格式、视口尺寸和时间。`exportSvg(exportedAt)` 可传固定时间戳，以便复测。

### 合成 PNG 或截图

```typescript
import { composeViewerCanvases } from '@/dimension';

const webglCanvas = inputCanvas;
const dimensionCanvas = dimensionSystem!.viewport.getCanvas();

const composed = composeViewerCanvases({
  webgl: webglCanvas,
  dimensions: dimensionCanvas,
  width: webglCanvas.width,
  height: webglCanvas.height,
});

composed.toBlob((blob) => {
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `viewer-with-dimensions-${Date.now()}.png`;
  link.click();
  URL.revokeObjectURL(url);
}, 'image/png');
```

`composeViewerCanvases()` 先绘制 WebGL 画布，再绘制尺寸覆盖层。宽高必须是有限正数，否则抛出 `RangeError`。

## API 参考

### `createDimensionSystem(input)`

返回：

```typescript
type CreateDimensionSystemResult =
  | { ok: true; system: DimensionSystem }
  | {
      ok: false;
      stage: 'font' | 'document';
      error: unknown;
    };
```

输入项：

| 字段 | 必需 | 说明 |
| --- | --- | --- |
| `overlayCanvas` | 是 | 尺寸画家独占的透明 Canvas |
| `inputCanvas` | 是 | 接收指针事件的查看器 Canvas |
| `viewer` | 是 | 相机、设计到世界矩阵和视口尺寸适配器 |
| `journal` | 是 | 尚未持久化命令的恢复日志 |
| `context.documentId` | 是 | 文档唯一 ID；应与仓库加载的文档保持一致 |
| `context.taskId` | 否 | 校审任务范围 |
| `context.formId` | 否 | 校审表单范围 |
| `repository` | 否 | 完整文档加载/保存端口 |
| `snapPort` | 否 | 创建和重新绑定所需的捕捉端口 |
| `anchorResolver` | 否 | 模型更新后的语义锚点解析器 |
| `requestFrame` | 是 | 通常传 `requestAnimationFrame` |
| `cancelFrame` | 是 | 通常传 `cancelAnimationFrame` |
| `theme` | 否 | 初始绘制主题，默认 SolveSpace 风格 |
| `format` | 否 | 初始格式策略，默认毫米和两位小数 |
| `loadFont` | 否 | 自定义字体加载函数，主要用于测试或自托管字体 |

### `DimensionSystem`

| 成员 | 作用 |
| --- | --- |
| `document` | 用户尺寸文档会话 |
| `viewport` | 投影、布局、绘制、命中、选择和预览 |
| `pointer` | 指针与编辑会话控制器 |
| `snapPort` | 注入的捕捉端口；未配置时为 `null` |
| `externalRegistry` | 只读外部尺寸注册表 |
| `pendingRecoveryCommands` | 初始化时发现的日志命令快照 |
| `hasPendingRecovery()` | 是否仍需处理恢复决策 |
| `getRecoveryPreview()` | 预演当前恢复命令 |
| `stageRecovery(latest)` | 在最新文档上预演本地命令 |
| `acceptRecovery()` | 接受预演中可重放的命令 |
| `discardRecovery()` | 放弃日志命令并采用恢复基线 |
| `persistDocument(options?)` | 使用仓库保存当前用户文档 |
| `notifyViewerChanged()` | 同步相机、尺寸、DPR 和模型矩阵 |
| `focusExternalDimension(id)` | 请求查看器定位到未被临时隐藏的外部记录，无法定位时返回 `false` |
| `replaceExternalSource(source, records)` | 替换单一外部来源 |
| `exportSvg(exportedAt?)` | 导出当前布局的 SVG |
| `refreshAnchors(now?)` | 批量重新解析语义锚点 |
| `dispose()` | 幂等释放整个系统 |

### `DimensionDocumentSession`

| 成员 | 说明 |
| --- | --- |
| `state` | 当前不可变 `DimensionDocumentState` |
| `dirty` | 是否有未成功持久化命令 |
| `canUndo` / `canRedo` | 当前页面内是否可撤销/重做 |
| `pendingCommands` | 日志中的待持久化命令 |
| `subscribe(listener)` | 监听状态更新，返回取消订阅函数 |
| `apply(command)` | 校验并应用领域命令 |
| `undo(actor, at, commandId)` | 通过逆命令撤销 |
| `redo(actor, at, commandId)` | 通过逆命令重做 |
| `previewPendingCommands(latest)` | 在给定基线上预演日志命令 |
| `acceptReplayedState(preview, options?)` | 接受重放结果 |
| `acceptPersistedState(state, options?)` | 接受仓库确认状态并清日志 |
| `acceptRefreshedState(state)` | 接受锚点刷新状态，保留日志、脏状态和历史 |
| `acceptSavedState(state)` | `acceptPersistedState(state)` 的兼容别名 |
| `discardPendingCommands(latest)` | 丢弃本地日志并采用给定状态 |

`apply()`、`undo()` 和 `redo()` 的失败原因：

| 原因 | 含义 |
| --- | --- |
| `duplicate-id` | 创建的尺寸 ID 已存在 |
| `not-found` | 目标尺寸不存在 |
| `forbidden` | 当前操作者不是作者或管理员 |
| `kind-mismatch` | 命令、放置数据或锚点槽位与尺寸类型不符 |
| `invalid-command` | 元数据、几何、数值、命令 ID 或结构无效 |

### `DimensionViewport`

| 方法 | 说明 |
| --- | --- |
| `setDocument(state)` | 替换用户尺寸输入；通常由 facade 自动调用 |
| `setExternalDimensions(records)` | 全量替换所有外部来源。单一来源用 `system.replaceExternalSource` |
| `setProjector(projector)` | 更新投影器；通常通过 `notifyViewerChanged()` 调用 |
| `setTheme(theme)` | 运行时更新主题 |
| `setFormat(format)` | 运行时更新格式 |
| `setSelection(id)` / `getSelection()` | 更新/读取共享选择 |
| `subscribeSelection(listener)` | 监听选择变化 |
| `setHover(id)` | 更新悬停；通常由指针控制器调用 |
| `setPreview(input)` | 设置活动编辑预览 |
| `setExternalHidden(id, hidden)` | 通过共享注册表临时隐藏或恢复指定记录 |
| `isExternalHidden(id)` | 查询含主尺寸联动的临时隐藏状态 |
| `hitTest(point, tolerancePx)` | 对当前布局执行屏幕命中 |
| `getLayouts()` | 获取当前屏幕布局结果 |
| `subscribeLayouts(listener)` | 完整布局发布后通知，返回取消订阅函数 |
| `getCanvas()` | 获取尺寸覆盖 Canvas |
| `placementAtScreen(record, screen)` | 把屏幕拖动位置转换为领域放置意图 |
| `invalidate(reason)` | 请求按需重排/重绘 |
| `dispose()` | 释放视口；正常情况由 `system.dispose()` 调用 |

一般接入只需直接使用选择、主题、格式、Canvas 和 `placementAtScreen()`；文档、投影器、悬停和外部输入已经由 facade 接线。

### `DimensionPointerController`

| 方法 | 说明 |
| --- | --- |
| `start(session)` | 启动编辑会话并取消旧会话 |
| `setEditSessionFactory(factory)` | 为命中的现有尺寸创建编辑会话 |
| `setInteractionGate(gate)` | 控制悬停和选中，保留活动编辑会话 |
| `setCameraDragGate(gate)` | 允许在只读尺寸上拖动相机 |
| `ownsClick(event)` | 当前抬起事件是否已用于选中尺寸 |
| `hasPendingClick` | 是否有待判定的只读尺寸单击 |
| `setCommitResultHandler(handler)` | 统一处理提交失败或异常 |
| `pointerMove/Down/Up()` | 原生事件入口；facade 已自动绑定 |
| `pointerCancel()` | 取消活动会话 |
| `keyDown(event)` | 当前只处理 `Escape` |
| `flipActiveSession()` | 翻转当前会话的离散显示意图 |
| `selectDesignAxis(axis)` | 给支持的会话选择 X/Y/Z |
| `getLastCommitResult()` | 读取最近一次提交结果 |
| `hasActiveSession` | 是否存在活动会话 |
| `dispose()` | 取消会话并释放控制器；正常情况由 `system.dispose()` 调用 |

建议始终注册提交结果处理器：

```typescript
dimensionSystem!.pointer.setCommitResultHandler((outcome) => {
  if (outcome.ok) return;
  if (outcome.reason === 'exception') {
    console.error('尺寸提交异常', outcome.error);
  } else {
    console.warn('尺寸提交被拒绝', outcome.reason);
  }
});
```

### 编辑会话工厂

| 工厂 | 用途 | 特殊能力 |
| --- | --- | --- |
| `createLinearEditSession()` | 两点线性尺寸 | `flip()` 翻侧 |
| `createProjectedEditSession()` | 两点投影尺寸 | `selectDesignAxis()`、`flip()` |
| `createAngularEditSession()` | 三点角度尺寸 | `flip()` 切换小角/大角 |
| `createRadialEditSession()` | 圆、圆弧或中心/圆周点径向尺寸 | `selectDesignAxis()`、`flip()` |
| `createPlacementEditSession()` | 拖动现有尺寸的文字/尺寸线 | 使用 `viewport.placementAtScreen()` |
| `createRebindEditSession()` | 重新捕捉一个现有锚点 | 非法槽位返回 `null` |

所有会话都提供 `phase`、`pointerMove()`、`pointerDown()`、`flip()`、`commit()` 和 `cancel()`。由 `DimensionPointerController` 托管时，宿主通常只调用 `start()`、轴选择、翻转和取消。

### `ExternalDimensionRegistry`

| 成员 | 说明 |
| --- | --- |
| `snapshot` | 当前 `records`、`visibleRecords` 和只读 `hiddenIds` 快照 |
| `replaceSource(source, records)` | 原子替换一个来源并校验来源和 ID |
| `visibleRecord(id)` | 查找当前已注册且未被临时隐藏的记录 |
| `setHidden(id, hidden)` | 设置实例级临时隐藏 |
| `setHiddenMany(ids, hidden)` | 批量修改显隐，一次发布整组变化 |
| `isHidden(id)` | 查询临时隐藏状态 |
| `subscribe(listener)` | 订阅快照；注册时会立即回调一次 |
| `clear()` | 清空全部来源和隐藏状态 |

## 数据模型

### 文档和公共字段

```typescript
type DimensionDocumentState = {
  schemaVersion: 1;
  documentId: string;
  taskId?: string;
  formId?: string;
  baseVersion: number;
  records: readonly UserDimensionRecord[];
};
```

每条用户尺寸都有：

| 字段 | 含义 |
| --- | --- |
| `id` | 文档内唯一尺寸 ID |
| `kind` | `linear`、`projected`、`angular` 或 `radial` |
| `authorId` / `authorRole` | 权限判断和审计信息 |
| `createdAt` / `updatedAt` | 毫秒时间戳 |
| `validity` | `valid` 或 `invalid` |
| `placement` | 与视角无关的放置意图 |

### 锚点

```typescript
type DimensionAnchor = {
  snapshot: readonly [number, number, number] | null;
  accuracy: 'exact' | 'approximate';
  semanticRef?: {
    source:
      | 'p-point'
      | 'instance-origin'
      | 'primitive-key-point'
      | 'model-surface'
      | 'circle'
      | 'arc'
      | 'direction';
    refno?: string;
    candidateId?: string;
  };
};
```

- `snapshot` 使用设计空间米。
- 任一锚点为 `approximate` 时，整条用户尺寸使用近似语义样式和前缀。
- `snapshot: null` 的记录只能是无效记录，并且因缺少可布局几何可能不会显示。
- 投影轴和径向法向既可使用稳定的设计轴，也可使用带快照的语义方向。

### 放置意图

| 类型 | 字段 | 含义 |
| --- | --- | --- |
| 线性/投影 | `offsetM` | 尺寸线离基线的设计空间距离 |
| 线性/投影 | `labelT` | 文字沿尺寸线的位置，允许超出 0～1 |
| 线性/投影 | `side` | 尺寸线所在侧，`1` 或 `-1` |
| 角度 | `radiusM?` | 角弧半径；未设置时由布局决定 |
| 角度 | `labelT` | 文字沿角弧的位置 |
| 角度 | `arcChoice` | `minor` 或 `major` |
| 径向 | `leaderDirection` | 三维引线方向 |
| 径向 | `labelDistanceM` | 文字相对圆周的额外距离 |

所有距离必须是有限数；要求非负的字段传负数会导致 `invalid-command`。

### 命令类型

| 命令 | 用途 |
| --- | --- |
| `create` | 新建尺寸，操作者必须是记录作者 |
| `restore` | 恢复尺寸；管理员可恢复他人的记录 |
| `delete` | 删除用户尺寸 |
| `replace-placement` | 替换放置意图 |
| `set-angle-arc` | 切换小角/大角 |
| `set-radial-display` | 切换半径/直径 |
| `rebind-anchor` | 替换一个合法锚点槽位 |

每条命令必须包含非空 `commandId`、`actorId`、`actorRole` 和有限的 `at`。

## 功能开关

宿主可通过以下优先级控制是否挂载尺寸 UI：

1. `localStorage["dimension.flag.<NAME>"]`
2. Vite 环境变量 `VITE_<NAME>`
3. 开发环境查询参数 `?dimension_demo=1`，仅影响 `DIMENSION_V2_DEV`
4. 内置默认值

当前默认值：

| 开关 | 默认 | 用途 |
| --- | --- | --- |
| `DIMENSION_V2_DEV` | `false` | 开发/演示入口 |
| `DIMENSION_V2_CUTOVER` | `true` | 正式切换入口 |

可接受的布尔值包括 `1/0`、`true/false`、`yes/no` 和 `on/off`。

## 常见问题

### 初始化返回 `stage: 'font'`

检查：

- `/fonts/unicode.lff.bin` 是否能以 200 响应；
- 文件是否仍是 gzip 压缩的 LFF 二进制资源；
- 浏览器是否支持 `DecompressionStream`；
- 若需要兼容不支持该 API 的环境，是否通过 `loadFont` 注入了自定义加载器。

### 初始化返回 `stage: 'document'`

仓库的 `load()` 抛出了异常。检查网络、鉴权、快照结构、`schemaVersion`、`documentId` 和 `baseVersion`。加载失败时系统不会注册指针事件。

### 画布存在但没有尺寸

依次确认：

1. `viewer.getCamera()` 返回有效相机；
2. `getSize()` 的宽、高、DPR 都大于 0；
3. 初始化后调用过 `notifyViewerChanged()`；
4. 相机矩阵已更新；
5. 文档有记录或外部注册表有可见记录；
6. 锚点快照不是 `null`；
7. 导出或截图前已经等待至少一个渲染帧。

### 尺寸位置或数值相差 1000 倍

设计空间 API 使用米，而 DTX 源数据常用毫米。使用 `createDtxDimensionViewerAdapter()` 后，不要重复缩放；写入 `UserDimensionRecord` 时必须直接写米。

### 尺寸与模型在旋转或缩放后错位

相机、容器、DPR 或模型全局矩阵变化后没有调用 `notifyViewerChanged()`。只在普通 Vue 状态变化时重绘宿主页面不能替代该通知。

### 点击尺寸仍触发模型选择

确认模型选择监听器没有在更早的捕获阶段先处理事件。尺寸系统只有在命中当前已布局的尺寸时才消费事件；首次布局完成前不会命中。

### 外部尺寸替换时报重复 ID

外部 ID 在 `mbd` 和 `bran-clearance` 两个来源之间也必须唯一。给 ID 加稳定来源前缀，例如 `mbd:` 或 `bran-clearance:`。

### 保存返回冲突

不要直接重试覆盖。先调用 `stageRecovery(latest)` 展示重放预览，再由用户选择 `acceptRecovery()` 或 `discardRecovery()`。

### 尺寸显示为 `STALE`

记录已经标记为 `invalid`，常见原因是语义锚点在新模型中无法找到、候选不唯一或来源不可用。可使用 `createRebindEditSession()` 让用户重新选择锚点。

## 当前项目接线位置

| 用途 | 实现文件 |
| --- | --- |
| 统一导出入口 | [`../../src/dimension/index.ts`](../../src/dimension/index.ts) |
| 系统组合根和 facade | [`../../src/dimension/facade/createDimensionSystem.ts`](../../src/dimension/facade/createDimensionSystem.ts) |
| DTX 查看器、捕捉和锚点适配 | [`../../src/dimension/adapters/`](../../src/dimension/adapters/) |
| 用户尺寸命令和数据结构 | [`../../src/dimension/domain/`](../../src/dimension/domain/) |
| 编辑会话和指针控制 | [`../../src/dimension/interaction/`](../../src/dimension/interaction/) |
| 文档、日志和仓库 | [`../../src/dimension/services/`](../../src/dimension/services/) |
| Canvas 视口与导出 | [`../../src/dimension/viewport/`](../../src/dimension/viewport/) |
| 当前 DTX 页面完整接线 | [`../../src/components/dock_panels/ViewerPanel.vue`](../../src/components/dock_panels/ViewerPanel.vue) |
| 尺寸面板操作示例 | [`../../src/dimension/ui/DimensionPanelDock.vue`](../../src/dimension/ui/DimensionPanelDock.vue) |
| PNG 截图合成 | [`../../src/composables/useScreenshot.ts`](../../src/composables/useScreenshot.ts) |

## 验证命令

修改尺寸 API 或本文档中的接线方式后，至少运行：

```bash
npx vitest run \
  src/dimension/facade/createDimensionSystem.test.ts \
  src/dimension/interaction/editSession.test.ts \
  src/dimension/interaction/pointerController.test.ts \
  src/dimension/viewport/viewerBindings.test.ts \
  src/dimension/services/dimensionDocumentSession.test.ts
```

涉及类型或页面接线时再运行：

```bash
npm run type-check
```
