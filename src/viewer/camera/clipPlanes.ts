/**
 * 视口透视相机近/远裁剪面分档与外部标注外伸保护（#139）。
 *
 * 配合 `logarithmicDepthBuffer`，默认按模型包围盒对角线分档收紧 `near / far` 以保证深度精度；
 * 当已加载的 MBD 外部标注跨度远超模型本体（例如本体 `< 1 m` 而原点偏转角跨度 `16–19 m` 的复制设备）
 * 以致 `combinedDiagM * 10` 超出模型原档 `far` 时，按合并跨度扩展 `far`，并在 `far / near <= 2e4`
 * 深度比上限内尽量保持模型原有的 `near` 不变，避免小模型表面出现深度闪烁。
 */

export const MAX_CLIP_PLANE_RATIO = 2e4;

/** 近距离抵近检查时的近裁剪面下限（2 mm = 0.002 m），保证距表面 1 cm 漫游/旋转时仍留有充足余量（#191）。 */
export const MIN_DYNAMIC_NEAR_M = 0.002;

/** 按相机到旋转中心距离动态收缩 near 的比例（1 / 500）：
 * - 远景/全景时 `cameraDistanceM * 0.002 >= baseNear`，保持场景分档 `baseNear` 不变（零深度精度回退）；
 * - 推进靠近时（包括旋转中心仍在数米深的大罐中心、相机贴近外壁 1–2 cm 的情形）平滑收缩至 `>= 2 mm`。 */
export const NEAR_TARGET_DISTANCE_RATIO = 0.002;

export type ClipPlanes = Readonly<{
  near: number;
  far: number;
}>;

/**
 * 在场景分档 `baseNear` 基础上，按当前相机到目标点距离收缩近裁剪面（#191）。
 * 只缩不放：相机拉远时上限仍受 `baseNear` 约束，不改变远景分档与 #139 远裁剪保护。
 */
export function resolveDynamicCameraNear(
  baseNear: number,
  cameraDistanceM?: number | null,
): number {
  const safeBase = Math.max(MIN_DYNAMIC_NEAR_M, Number(baseNear) || 0.1);
  if (cameraDistanceM === null || cameraDistanceM === undefined || !Number.isFinite(cameraDistanceM) || cameraDistanceM <= 0) {
    return safeBase;
  }
  const byDist = Math.max(MIN_DYNAMIC_NEAR_M, cameraDistanceM * NEAR_TARGET_DISTANCE_RATIO);
  return Math.min(safeBase, byDist);
}

/** 相对死区（5%），避免阻尼尾帧微小浮点抖动反复重建投影矩阵。 */
export function shouldUpdateCameraNear(currentNear: number, nextNear: number): boolean {
  if (!Number.isFinite(currentNear) || currentNear <= 0) return true;
  return Math.abs(currentNear - nextNear) > Math.max(1e-4, currentNear * 0.05);
}

export function computeClipPlanesByDiag(diag: number): ClipPlanes {
  const d = Math.max(0, Number(diag) || 0);
  if (d <= 1) return { near: 0.01, far: 20 };
  if (d <= 10) return { near: 0.05, far: 100 };
  if (d <= 100) return { near: 0.1, far: 1000 };
  if (d <= 1000) return { near: 1, far: 10000 };
  return { near: 5, far: Math.min(100000, Math.max(20000, d * 20)) };
}

function clampClipPlaneRatio(planes: ClipPlanes): ClipPlanes {
  let near = planes.near;
  let far = planes.far;
  if (far / near > MAX_CLIP_PLANE_RATIO) {
    near = Math.max(near, far / MAX_CLIP_PLANE_RATIO);
  }
  if (far <= near * 1.01) {
    far = near * 100;
  }
  return { near, far };
}

export function computeSceneClipPlanes(input: Readonly<{
  /** 模型几何包围盒对角线（米）；无模型几何时传 `0`。 */
  modelDiagM: number;
  /** 模型几何与已装外部尺寸标注合并后的包围盒对角线（米）；无外部标注时缺省或传 `null`。 */
  combinedDiagM?: number | null;
  /** 可选：当前相机到旋转中心距离（米），传入时在分档 `near` 基础上按近距保护收缩（#191）。 */
  cameraDistanceM?: number | null;
}>): ClipPlanes {
  const modelDiag = Math.max(0, Number(input.modelDiagM) || 0);
  const combinedDiag = Math.max(modelDiag, Number(input.combinedDiagM) || 0);

  let planes: ClipPlanes;
  if (modelDiag <= 0) {
    planes = clampClipPlaneRatio(computeClipPlanesByDiag(combinedDiag));
  } else {
    const base = computeClipPlanesByDiag(modelDiag);
    if (combinedDiag <= modelDiag) {
      planes = clampClipPlaneRatio(base);
    } else {
      const combinedBucket = computeClipPlanesByDiag(combinedDiag);
      const requiredFar = Math.min(combinedBucket.far, Math.ceil(combinedDiag * 10));
      const far = Math.max(base.far, requiredFar);
      planes = clampClipPlaneRatio({ near: base.near, far });
    }
  }

  if (input.cameraDistanceM !== undefined && input.cameraDistanceM !== null) {
    return {
      near: resolveDynamicCameraNear(planes.near, input.cameraDistanceM),
      far: planes.far,
    };
  }
  return planes;
}
