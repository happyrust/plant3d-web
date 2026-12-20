import { describe, expect, it, vi } from 'vitest';

import { Matrix4 } from 'three';

import { applyReplayTransforms } from './replayTransforms';

import type { BrowseFrameDetail } from './modelUnitCompareController';
import type { DTXLayer } from '@/utils/three/dtx';

function frame(n: number, hash = '1'): BrowseFrameDetail {
  const rows = ['1_2','1_3'].map((id, i) => [id, [{ geo_hash: i ? hash : '1', geo_index: 0,
    matrix: new Matrix4().makeTranslation(n, 0, 0).toArray(), uniforms: { refno:id } }]] as const);
  return { dbnum: 8000, sesno: n, sessionTime: null, units: [
    { unitRefno: '1_1', geometryKey: String(n), entries: new Map(rows) as unknown as BrowseFrameDetail['units'][number]['entries'] },
  ] };
}

describe('回放位置增量', () => {
  const mock = () => ({
    getAllObjectIds: () => ['unit-browse:replay:1_2:0','unit-browse:replay:1_3:1'],
    getObjectMatrix: (_id: string, m: Matrix4) => m.makeTranslation(5,0,0),
    setObjectMatrix: vi.fn(),
  });
  it('位置更新验证完所有对象才写入，网格变化时整帧重建', () => {
    const layer = mock();
    expect(applyReplayTransforms(layer as unknown as DTXLayer, frame(5), frame(6,'2'))).toBe(false);
    expect(layer.setObjectMatrix).not.toHaveBeenCalled();
    expect(applyReplayTransforms(layer as unknown as DTXLayer, frame(5), frame(6))).toBe(true);
    expect(layer.setObjectMatrix).toHaveBeenCalledTimes(2);
    expect(layer.setObjectMatrix.mock.calls[0]?.[1].elements[12]).toBe(6);
  });
  it('重复 ID 或视口矩阵与基准不符时绝不更新', () => {
    const layer = mock();
    expect(applyReplayTransforms(layer as unknown as DTXLayer, frame(4), frame(6))).toBe(false);
    layer.getAllObjectIds = () => ['unit-browse:replay:1_2:0','unit-browse:replay:1_2:1'];
    expect(applyReplayTransforms(layer as unknown as DTXLayer, frame(5), frame(6))).toBe(false);
    expect(layer.setObjectMatrix).not.toHaveBeenCalled();
  });
});
