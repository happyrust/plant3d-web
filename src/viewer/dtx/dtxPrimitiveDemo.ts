import { BoxGeometry, Color, CylinderGeometry, Matrix4, SphereGeometry } from 'three';

import type { DTXLayer } from '@/utils/three/dtx';

export type DtxPrimitiveDemoOptions = {
  objectCount?: number
  /** 相邻基本体中心间距，单位为米。 */
  spacing?: number
}

/**
 * DTX 基本体 Demo：模拟 xeokit-sdk 常见“基础体加载显示”的使用方式
 * - 与工程模型一致，原始坐标用毫米，场景用米，测量与定位共用全局变换
 * - 支持快速生成 1000+ objects 做性能验证
 */
export function loadDtxPrimitiveDemo(dtxLayer: DTXLayer, options: DtxPrimitiveDemoOptions = {}): void {
  const objectCount = Math.max(1, Math.floor(options.objectCount ?? 1000));
  const spacingInput = options.spacing;
  const spacing = typeof spacingInput === 'number' && Number.isFinite(spacingInput) ? Math.max(0.1, spacingInput) : 2.5;

  const geoBox = new BoxGeometry(1000, 1000, 1000);
  const geoSphere = new SphereGeometry(600, 18, 12);
  const geoCyl = new CylinderGeometry(500, 500, 1200, 18, 1);

  dtxLayer.addGeometry('demo:box', geoBox);
  dtxLayer.addGeometry('demo:sphere', geoSphere);
  dtxLayer.addGeometry('demo:cylinder', geoCyl);

  const side = Math.max(1, Math.ceil(Math.sqrt(objectCount)));
  const spacingMm = spacing * 1000;
  const half = (side - 1) * 0.5 * spacingMm;

  const mat = new Matrix4();
  const color = new Color();

  for (let i = 0; i < objectCount; i++) {
    const ix = i % side;
    const iy = Math.floor(i / side);

    const x = ix * spacingMm - half;
    const y = iy * spacingMm - half;
    const z = 0;

    mat.identity();
    mat.setPosition(x, y, z);

    const geoHash = i % 3 === 0 ? 'demo:box' : i % 3 === 1 ? 'demo:sphere' : 'demo:cylinder';
    color.setHSL((i % 360) / 360, 0.65, 0.55);

    dtxLayer.addObject(`demo:${i}`, geoHash, mat, color, { metalness: 0.0, roughness: 1.0 });
  }

  dtxLayer.setGlobalModelMatrix(new Matrix4().makeScale(0.001, 0.001, 0.001));
  dtxLayer.compile();
}
