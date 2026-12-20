import type { Vec3 } from './types';

export type ViewportProjector = {
  readonly layoutCacheKey?: object;
  readonly widthCssPx: number;
  readonly heightCssPx: number;
  readonly dpr: number;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
  clipDepth?(from: Vec3, to: Vec3): [number, number] | null;
  project(point: Vec3): Readonly<{ x: number; y: number; depth: number }>;
  unproject(point: Readonly<{ x: number; y: number; depth: number }>): Vec3;
  worldPerPixelAt(point: Vec3): number;
}
