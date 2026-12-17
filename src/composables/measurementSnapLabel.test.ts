import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetMeasurementSnapNounCacheForTest,
  formatMeasurementSnapLabel,
  measurementDisplayLabel,
  getCachedNounForRefno,
  requestNounForRefno,
} from './measurementSnapLabel';

const treeNode = vi.hoisted(() => vi.fn(async (refno: string) => {
  if (refno === '24381_145018') {
    return { success: true, node: { refno, name: '/100-A', noun: 'VALVE' } };
  }
  if (refno === 'boom') throw new Error('network');
  return { success: true, node: null };
}));

vi.mock('@/model-source', () => ({
  getModelSource: () => ({ tree: { node: treeNode } }),
}));

describe('formatMeasurementSnapLabel', () => {
  it('noun + label 组合成 E3D Snap 目标名', () => {
    expect(formatMeasurementSnapLabel({ label: '100-A', noun: 'VALVE' }))
      .toBe('VALVE 100-A');
  });

  it('无 noun 时回落点源标签，再回落 formatPdmsRef', () => {
    expect(formatMeasurementSnapLabel({ label: 'P-Point #3', refno: '24381_145018' }))
      .toBe('P-Point #3');
    expect(formatMeasurementSnapLabel({ refno: '24381_145018' }))
      .toBe('24381/145018');
  });

  it('只有 noun 时带 refno 展示', () => {
    expect(formatMeasurementSnapLabel({ noun: 'VALVE', refno: '24381_145018' }))
      .toBe('VALVE 24381/145018');
    expect(formatMeasurementSnapLabel({ noun: 'VALVE' })).toBe('VALVE');
  });

  it('全部缺失返回空串', () => {
    expect(formatMeasurementSnapLabel({})).toBe('');
  });
});

describe('测量界面标签', () => {
  it.each([
    ['VALVE P-Point #3 · Snap', '阀门 连接点 3 · 就近捕捉'],
    ['TUBI 轴线（BEND P-Point #1 → BEND P-Point #2） · Snap（线）', '直管轴线（线）'],
    ['轴线（ELBO P-Point #2 → ELBO P-Point #1） · Snap', '直管轴线'],
    ['TUBI 轴线 · Mid-Point', '直管轴线 · 中点'],
    ['TUBI 轴线工程 A', 'TUBI 轴线工程 A'],
    ['PTSET #2 圆面垂足', '连接点 2 圆面垂足'],
    ['Item 原点 24381_121', '构件原点 24381_121'],
    ['Graphics 边 · SCTN 24381/177330（线）', '网格边 · 型钢 24381/177330（线）'],
    ['PLINE TOP 起点 · Fraction[3]', '型材线 TOP 起点 · 3 等分'],
    ['PLINE AX1 · Distance[-1.5]', '型材线 AX1 · 定距 -1.5 mm'],
    ['Mesh Pick Point（点）', '模型表面点（点）'],
    ['100-A/Snap-Fraction[3]', '100-A/Snap-Fraction[3]'],
    ['BRAN Item 原点 8000_121', '管道分支 构件原点 8000_121'],
    ['WALL Mesh Pick Point', '墙体 模型表面点'],
    ['PIPE 100-P-101-A', 'PIPE 100-P-101-A'],
    ['SCTN 设备梁', 'SCTN 设备梁'],
    ['泵组 Snap 辅助面', '泵组 Snap 辅助面'],
    ['PLINE 手工放样 1', 'PLINE 手工放样 1'],
    ['PLINE 设备边界 Snap', 'PLINE 设备边界 Snap'],
    ['24381/177330', '24381/177330'],
  ])('显示 %s 时保留工程信息', (raw, expected) => {
    expect(measurementDisplayLabel(raw)).toBe(expected);
  });
});

describe('noun 缓存', () => {
  beforeEach(() => {
    __resetMeasurementSnapNounCacheForTest();
  });

  it('异步查询后可同步读取 noun；失败缓存 null 不再重复请求', async () => {
    expect(getCachedNounForRefno('24381_145018')).toBeNull();
    requestNounForRefno('24381_145018');
    requestNounForRefno('boom');
    await vi.waitFor(() => {
      expect(getCachedNounForRefno('24381_145018')).toBe('VALVE');
    });
    expect(getCachedNounForRefno('boom')).toBeNull();

    const callsBefore = treeNode.mock.calls.length;
    requestNounForRefno('24381_145018');
    requestNounForRefno('boom');
    expect(treeNode.mock.calls.length).toBe(callsBefore);
  });
});
