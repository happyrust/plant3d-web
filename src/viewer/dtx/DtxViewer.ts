import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  CanvasTexture,
  Color,
  CubeTexture,
  DirectionalLight,
  Object3D,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ViewportGizmo } from 'three-viewport-gizmo';

import { resolveDynamicCameraNear, shouldUpdateCameraNear } from '@/viewer/camera/clipPlanes';

export type FlyToOptions = {
  duration?: number; // ms
};

export type DtxViewerOptions = {
  canvas: HTMLCanvasElement;
  background?: number | string;
  debug?: boolean;
  gizmo?: boolean | ViewportGizmoOptions;
  /** 天空盒十字形展开图 URL（可选，设置后自动加载） */
  skybox?: string;
};

export type ViewportGizmoOptions = {
  enabled?: boolean;
  placement?:
  | 'top-left'
  | 'top-right'
  | 'top-center'
  | 'center-right'
  | 'center-left'
  | 'center-center'
  | 'bottom-left'
  | 'bottom-right'
  | 'bottom-center';
  size?: number;
  offset?: { left?: number; top?: number; right?: number; bottom?: number };
};

/**
 * Class the ViewportGizmo's DOM hit area carries (the library creates a
 * `size × size` div at the placement inside the canvas's parent), so hosts
 * can find its screen rectangle without reaching into the library.
 */
export const DTX_VIEWPORT_GIZMO_CLASS = 'dtx-viewport-gizmo';

/**
 * 画布像素比上限 2：E3D 外观管线的离屏图（颜色 4× MSAA、法线深度和 HLR 2×2 超采样、全分辨率 AO）
 * 都按像素比放大，DPR 3 的屏上像素量是 DPR 2 的 2.25 倍，观感差别却很小。与 e3dLookDemo 一致。
 */
export function clampViewerPixelRatio(devicePixelRatio: number | undefined): number {
  return Math.min(2, Math.max(1, devicePixelRatio || 1));
}

export class DtxViewer {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly gizmo: ViewportGizmo | null;

  private _rafId: number | null = null;
  private _sceneBaseNear = 0.5;
  private readonly _onControlsChangeForNear = () => {
    this.syncDynamicNearPlane();
  };
  /**
   * 在途 `flyTo` 动画的 raf 句柄。两次 `flyTo` 并发时两个 step 循环会各写各的插值，
   * 最后一帧谁先谁赢（看起来就是「晚落地的那笔把相机从用户最新那一下上拽走」）。
   * 起新动画前必须先撤旧的。
   */
  private _flyRafId: number | null = null;
  private _debug: boolean;
  private _gizmoEnabled: boolean;

  constructor(options: DtxViewerOptions) {
    this.canvas = options.canvas;
    this._debug = options.debug === true;

    // 全局使用 Z-up（与 E3D/DTX 坐标系一致；ViewportGizmo 也会参考 DEFAULT_UP 做坐标转换）
    try {
      Object3D.DEFAULT_UP.set(0, 0, 1);
    } catch {
      // ignore
    }

    // 画布不开 MSAA：主场景都先画进离屏图再贴上来——E3D 外观走 SglLookPipeline（颜色图自带 4× MSAA），
    // 其它样式走选中描边的 EffectComposer（离屏图 + FXAA）——画布这层的多重采样一直用不上，只白占显存带宽。
    // 直接画在画布上的只剩尺寸叠层（自带羽化）、ViewportGizmo，以及软渲染下分屏对比的直出那一路。
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: true,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('需要 WebGL2（canvas.getContext("webgl2") 失败）');
    }

    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      context: gl,
      antialias: false,
      alpha: false,
      logarithmicDepthBuffer: true,
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.3;
    this.renderer.setPixelRatio(clampViewerPixelRatio(window.devicePixelRatio));

    this.scene = new Scene();
    this.scene.background = new Color(options.background ?? 0xe5e7eb);

    // CAD 弱透视：降低 FOV，减少近大远小夸张感
    this.camera = new PerspectiveCamera(30, 1, 0.5, 500_000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(-37.1, 13.0, 58.5);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(-21.93, 1.35, 29.45);
    this.controls.addEventListener('change', this._onControlsChangeForNear);
    this.controls.update();

    // 解析 gizmo 配置
    const gizmoConfig = this._parseGizmoOptions(options.gizmo);
    this._gizmoEnabled = gizmoConfig.enabled;

    // 初始化 ViewportGizmo
    if (this._gizmoEnabled) {
      this.gizmo = new ViewportGizmo(this.camera, this.renderer, {
        container: this.canvas.parentElement ?? this.canvas,
        placement: gizmoConfig.placement,
        size: gizmoConfig.size,
        offset: gizmoConfig.offset,
        className: DTX_VIEWPORT_GIZMO_CLASS,
      });
      this.gizmo.target = this.controls.target;
      // 与 OrbitControls 协作（库内部会处理交互状态/同步更新）
      this.gizmo.attachControls(this.controls);
    } else {
      this.gizmo = null;
    }

    this._setupDefaultLights();

    // 如果配置了天空盒，自动加载
    if (options.skybox) {
      this.loadCrossSkybox(options.skybox);
    }
  }

  /**
   * The gizmo's DOM hit area — the screen footprint of the overlay in the
   * corner of the viewport (null when the gizmo is disabled). Overlays that
   * must not be covered (dimension tags) read their rectangle from it.
   */
  getGizmoElement(): HTMLElement | null {
    if (!this.gizmo) return null;
    const container = this.canvas.parentElement ?? this.canvas;
    return container.querySelector<HTMLElement>(`.${DTX_VIEWPORT_GIZMO_CLASS}`);
  }

  private _parseGizmoOptions(
    gizmoOption?: boolean | ViewportGizmoOptions,
  ): Omit<ViewportGizmoOptions, 'enabled'> & { enabled: boolean } {
    if (gizmoOption === false) {
      return { enabled: false, placement: 'top-right', size: 100, offset: {} };
    }
    if (gizmoOption === true || gizmoOption === undefined) {
      return { enabled: true, placement: 'top-right', size: 100, offset: {} };
    }
    return {
      enabled: gizmoOption.enabled !== false,
      placement: gizmoOption.placement ?? 'top-right',
      size: gizmoOption.size ?? 100,
      offset: gizmoOption.offset ?? {},
    };
  }

  private _setupDefaultLights(): void {
    // E3D 风格读色优先：压低环境光避免整体发灰，主光从上方给出形体，
    // 冷色补光保持背光面的色相可辨（参数依据 docs 中 E3D 配色调研结论）。
    const ambient = new AmbientLight(0xffffff, 0.26);
    ambient.name = 'DtxAmbientLight';
    this.scene.add(ambient);

    const dir0 = new DirectionalLight(0xffffff, 1.15);
    dir0.position.set(0.7, 1.05, 1.5);
    dir0.name = 'DtxDirectionalLight0';
    this.scene.add(dir0);

    const dir1 = new DirectionalLight(0xd7e3f4, 0.5);
    dir1.position.set(-0.9, -0.55, 0.5);
    dir1.name = 'DtxDirectionalLight1';
    this.scene.add(dir1);

    this._defaultLights = { ambient, dir0, dir1 };
  }

  private _defaultLights: {
    ambient: AmbientLight;
    dir0: DirectionalLight;
    dir1: DirectionalLight;
  } | null = null;

  /** 调整默认三灯强度（绘制样式预设用）；DTXLayer 每帧把场景灯同步进 shader */
  setDefaultLightLevels(levels: { ambient?: number; dir0?: number; dir1?: number }): void {
    const lights = this._defaultLights;
    if (!lights) return;
    if (typeof levels.ambient === 'number' && Number.isFinite(levels.ambient)) {
      lights.ambient.intensity = Math.max(0, levels.ambient);
    }
    if (typeof levels.dir0 === 'number' && Number.isFinite(levels.dir0)) {
      lights.dir0.intensity = Math.max(0, levels.dir0);
    }
    if (typeof levels.dir1 === 'number' && Number.isFinite(levels.dir1)) {
      lights.dir1.intensity = Math.max(0, levels.dir1);
    }
  }

  setSize(cssWidth: number, cssHeight: number): void {
    const w = Math.max(1, Math.floor(cssWidth));
    const h = Math.max(1, Math.floor(cssHeight));
    this.renderer.setPixelRatio(clampViewerPixelRatio(window.devicePixelRatio));
    this.renderer.setSize(w, h, false);

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    try {
      this.gizmo?.update();
    } catch {
      // ignore
    }
  }

  start(): void {
    if (this._rafId !== null) return;

    const tick = () => {
      this._rafId = window.requestAnimationFrame(tick);
      this.controls.update();
      this.syncDynamicNearPlane();
      this.renderer.render(this.scene, this.camera);
      // 渲染 gizmo（如果启用）
      if (this.gizmo) {
        this.gizmo.render();
      }
    };

    this._rafId = window.requestAnimationFrame(tick);
  }

  stop(): void {
    if (this._rafId === null) return;
    window.cancelAnimationFrame(this._rafId);
    this._rafId = null;
  }

  dispose(): void {
    this.stop();
    this.cancelFlyTo();
    try {
      this.controls.removeEventListener('change', this._onControlsChangeForNear);
      this.controls.dispose();
    } catch {
      // ignore
    }
    try {
      this.gizmo?.dispose();
    } catch {
      // ignore
    }
    try {
      this.renderer.dispose();
    } catch {
      // ignore
    }
  }

  /**
   * 根据场景 AABB 自适应相机 near/far，提升对数深度缓冲精度，缓解 z-fighting。
   *
   * 经验配比：near = max(0.05, diag * 0.0005)，far = max(diag * 5, 5_000)
   * - far 给 5x diag 缓冲，避免相机在场景外漫游时远剪裁
   * - near 取 5e-4 * diag 防止极近物体被裁
   * - diag 不可用（空场景或 NaN）时保持现值，不强制覆盖
   *
   * 见 docs/issues/dtx-model-z-fighting-flicker-2026-04-29.md Tier 2.1。
   */
  /** 记录外部或场景包围盒决定的基础 near 分档上限，并在推进靠近时按当前距离动态收缩 near（#191）。 */
  setBaseNearPlane(baseNear: number): void {
    if (Number.isFinite(baseNear) && baseNear > 0) {
      this._sceneBaseNear = baseNear;
    }
  }

  /** 按相机到旋转中心距离收缩近裁剪面（#191），返回投影矩阵是否已更新。 */
  syncDynamicNearPlane(baseNearOverride?: number): boolean {
    if (baseNearOverride !== undefined && Number.isFinite(baseNearOverride) && baseNearOverride > 0) {
      this._sceneBaseNear = baseNearOverride;
    }
    const dist = this.camera.position.distanceTo(this.controls.target);
    const nextNear = resolveDynamicCameraNear(this._sceneBaseNear, dist);
    if (!shouldUpdateCameraNear(this.camera.near, nextNear)) {
      return false;
    }
    this.camera.near = nextNear;
    this.camera.updateProjectionMatrix();
    return true;
  }

  fitClipPlanesToBox(box: Box3): void {
    if (!box || box.isEmpty()) return;
    const size = new Vector3();
    box.getSize(size);
    const diag = Math.hypot(size.x, size.y, size.z);
    if (!Number.isFinite(diag) || diag <= 0) return;
    const baseNear = Math.max(0.05, diag * 0.0005);
    this._sceneBaseNear = baseNear;
    const dist = this.camera.position.distanceTo(this.controls.target);
    const nextNear = resolveDynamicCameraNear(baseNear, dist);
    const nextFar = Math.max(diag * 5, 5_000);
    if (!shouldUpdateCameraNear(this.camera.near, nextNear) && Math.abs(this.camera.far - nextFar) < 1e-3) {
      return;
    }
    this.camera.near = nextNear;
    this.camera.far = nextFar;
    this.camera.updateProjectionMatrix();
    if (this._debug) {
      console.log('[DtxViewer] fitClipPlanesToBox', { diag, baseNear, near: nextNear, far: nextFar });
    }
  }

  /**
   * 撤掉在途的 `flyTo` 动画（相机停在当前这一帧，不回退也不跳到目标）。
   * 相机意图收口（`supersedeCameraIntents`）与显式取消都走这里。
   */
  cancelFlyTo(): void {
    if (this._flyRafId === null) return;
    window.cancelAnimationFrame(this._flyRafId);
    this._flyRafId = null;
  }

  flyTo(position: Vector3, target: Vector3, options: FlyToOptions = {}): void {
    // 起新动画先撤旧的：否则两个 step 循环同时 lerp 同一台相机，结果由最后一帧的先后决定
    this.cancelFlyTo();
    const duration = Math.max(0, options.duration ?? 800);
    if (duration === 0) {
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }

    const fromPos = this.camera.position.clone();
    const fromTarget = this.controls.target.clone();
    const toPos = position.clone();
    const toTarget = target.clone();

    const start = performance.now();
    const easeInOut = (t: number) =>
      t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

    const step = () => {
      const now = performance.now();
      const t = Math.min(1, (now - start) / duration);
      const k = easeInOut(t);
      this.camera.position.lerpVectors(fromPos, toPos, k);
      this.controls.target.lerpVectors(fromTarget, toTarget, k);
      this.controls.update();
      if (t < 1) {
        this._flyRafId = window.requestAnimationFrame(step);
      } else {
        this._flyRafId = null;
        if (this._debug) {
          console.log('[DtxViewer] flyTo done', { duration });
        }
      }
    };

    this._flyRafId = window.requestAnimationFrame(step);
  }

  /**
   * 设置垂直渐变背景（顶→底）
   * 使用 offscreen canvas 绘制线性渐变，生成 CanvasTexture 作为场景背景。
   */
  setGradientBackground(topColor: string, bottomColor: string): void {
    const w = 2;
    const h = 512;
    const cvs = document.createElement('canvas');
    cvs.width = w;
    cvs.height = h;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, topColor);
    grad.addColorStop(1, bottomColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const tex = new CanvasTexture(cvs);
    tex.needsUpdate = true;
    this.scene.background = tex;
    // 渐变模式下不使用环境映射
    this.scene.environment = null;
  }

  /**
   * 设置纯色背景
   */
  setSolidBackground(color: number | string): void {
    this.scene.background = new Color(color);
    this.scene.environment = null;
  }

  /**
   * 清除 skybox 背景和环境映射
   */
  clearSkybox(): void {
    this.scene.environment = null;
  }

  loadCrossSkybox(url: string): void {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      // 十字形展开图: 4列 x 3行
      const faceWidth = img.width / 4;
      const faceHeight = img.height / 3;

      // 定义6个面的位置 (列, 行)
      // Three.js CubeTexture 顺序: px, nx, py, ny, pz, nz
      const facePositions: Record<string, { col: number; row: number }> = {
        px: { col: 2, row: 1 }, // 右
        nx: { col: 0, row: 1 }, // 左
        py: { col: 1, row: 0 }, // 上
        ny: { col: 1, row: 2 }, // 下
        pz: { col: 1, row: 1 }, // 前
        nz: { col: 3, row: 1 }, // 后
      };

      const faceOrder = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
      const faceCanvases: HTMLCanvasElement[] = [];

      faceOrder.forEach((face) => {
        const canvas = document.createElement('canvas');
        canvas.width = faceWidth;
        canvas.height = faceHeight;
        const ctx = canvas.getContext('2d');

        if (ctx) {
          const pos = facePositions[face];
          if (!pos) return;
          ctx.drawImage(
            img,
            pos.col * faceWidth, // 源图 x
            pos.row * faceHeight, // 源图 y
            faceWidth, // 源图宽度
            faceHeight, // 源图高度
            0,
            0, // 目标位置
            faceWidth, // 目标宽度
            faceHeight // 目标高度
          );
        }

        faceCanvases.push(canvas);
      });

      // 创建 CubeTexture
      const cubeTexture = new CubeTexture(faceCanvases);
      cubeTexture.needsUpdate = true;

      // 设置为场景背景和环境映射（环境映射直接影响 PBR 材质的感官效果）
      this.scene.background = cubeTexture;
      this.scene.environment = cubeTexture;

      // 强制更新所有材质的环境关联
      this.scene.traverse((obj) => {
        if ((obj as any).isMesh && (obj as any).material) {
          (obj as any).material.needsUpdate = true;
        }
      });

      if (this._debug) {
         
        console.log('🌌 Skybox 加载完成，已应用到背景与环境映射');
      }
    };

    img.onerror = (err) => {
       
      console.warn('🌌 Skybox 纹理加载失败:', err);
    };

    img.src = url;
  }
}

export type BackgroundMode =
  | 'gradient_engineering_gray'
  | 'gradient_solidworks'
  | 'gradient_dark'
  | 'solid_light'
  | 'solid_dark'
  | 'skybox'

export type BackgroundPreset = {
  mode: BackgroundMode
  label: string
  topColor: string
  bottomColor: string
}

export const BACKGROUND_PRESETS: BackgroundPreset[] = [
  { mode: 'gradient_engineering_gray', label: '工程灰', topColor: '#d0d4d8', bottomColor: '#9ca3ab' },
  { mode: 'gradient_solidworks', label: 'SolidWorks', topColor: '#edf1f7', bottomColor: '#cfd7e6' },
  { mode: 'gradient_dark', label: '深色渐变', topColor: '#3a4a5c', bottomColor: '#1a202c' },
  { mode: 'solid_light', label: '浅灰纯色', topColor: '#e5e7eb', bottomColor: '#e5e7eb' },
  { mode: 'solid_dark', label: '深色纯色', topColor: '#1e293b', bottomColor: '#1e293b' },
  { mode: 'skybox', label: '天空盒', topColor: '#87ceeb', bottomColor: '#4682b4' },
];
