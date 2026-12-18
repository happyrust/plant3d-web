import { afterEach, describe, expect, it, vi } from 'vitest';

import { PerspectiveCamera, OrthographicCamera, Matrix4 } from 'three';

import { DEFAULT_DIMENSION_FORMAT } from '../kernel/format';
import { segmentLengthInsideRect, segmentsCross } from '../kernel/geometry/obstacleGeometry';
import { createTestFont, createTestProjector } from '../kernel/testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../kernel/theme';

import { DimensionViewport } from './dimensionViewport';
import { ThreeViewportProjector } from './threeViewportProjector';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { ExplicitLayoutInput } from '../kernel/types';

function record(id: string, subject: string, y = 0, extra: Partial<ExplicitLayoutInput> = {}): ExternalDimensionRecord {
  return {
    id, source: 'mbd', role: 'external', sourceLabel: id, mbdSubjectRefno: subject,
    layout: {
      id, pipe3d: 'dimension', labelPinned: true, role: 'external', formattedLabel: '1000',
      lines: [], arrowLines: [], labelAnchor: [0, y, 0], lod: { tier: 'primary', hideShort: true },
      dimension3d: { from: [-0.5, y, 0], to: [0.5, y, 0], direction: [0, 1, 0], surfaceM: 0.05, row: 0 },
      ...extra,
    },
  };
}

const active: DimensionViewport[] = [];
function setup(records: ExternalDimensionRecord[], px = 100) {
  const queue: FrameRequestCallback[] = [];
  const viewport = new DimensionViewport({
    font: createTestFont(), theme: SOLVESPACE_DIMENSION_THEME, format: DEFAULT_DIMENSION_FORMAT,
    requestFrame: fn => queue.push(fn), cancelFrame: () => {}, requestRender: () => {},
  });
  active.push(viewport);
  const flush = () => { while (queue.length) queue.shift()!(performance.now()); };
  const zoom = (scale: number) => {
    viewport.setProjector(createTestProjector(scale));
    viewport.flushProjection();
    flush();
  };
  const ids = () => viewport.getLayouts().filter(l => l.primitives.length).map(l => l.dimensionId);
  const registry = viewport.externalRegistry;
  registry.replaceSource('mbd', records);
  zoom(px);
  return { viewport, flush, registry, zoom, ids };
}
afterEach(() => {
  active.splice(0).forEach(v => v.dispose());
  vi.useRealTimers();
});

describe('管道视距与聚焦', () => {
  it('远景整包隐藏，含无标记辅助线，保留其他专业和来源数据', () => {
    const aid = record('aid', 'p', 0, { pipe3d: undefined, dimension3d: undefined,
      formattedLabel: '', lines: [{ from: [-1, 0, 0], to: [1, 0, 0], part: 'dimension' }] });
    const { viewport, ids, registry } = setup([record('main', 'p'), aid,
      record('other', 'wall', -1, { pipe3d: undefined, dimension3d: undefined })], 55);
    expect(ids()).toEqual(['other']);
    expect(viewport.hitTest([200, 200], 0)).toBeNull();
    expect(viewport.getLayouts().slice(0, 2).every(l => !l.hitRegions.length && !l.scenePrimitives.length)).toBe(true);
    expect(registry.snapshot.visibleRecords).toHaveLength(3);
  });

  it('以 CSS 像素作 90/70 双门槛，越过远景门槛退出单段', () => {
    const { viewport, zoom, ids, flush } = setup([record('a', 'a')], 80);
    expect(ids()).toEqual([]);
    zoom(91);
    expect(ids()).toEqual(['a']);
    viewport.setSelection('a');
    flush();
    zoom(78);
    expect(ids()).toEqual(['a']);
    zoom(69);
    expect(ids()).toEqual([]);
    expect(viewport.getSelection()).toBeNull();
    zoom(89);
    expect(ids()).toEqual([]);
  });

  it('只聚焦一支，选中一段后恢复该支，尊重隔离及手动隐藏', () => {
    const { viewport, ids, registry, flush } = setup([
      record('a', 'left'), record('b', 'right', 0.8), record('c', 'right', -0.8),
    ]);
    expect(ids()).toEqual(['a']);
    viewport.setSelection('b');
    flush();
    expect(ids()).toEqual(['b']);
    viewport.setSelection(null);
    flush();
    expect(ids()).toEqual(['b', 'c']);
    registry.isolatePipe('right');
    registry.setHidden('b', true);
    flush();
    expect(ids()).toEqual(['c']);
    expect(registry.snapshot.hiddenIds.has('b')).toBe(true);
  });

  it('平移后新目标连续占优 250 ms 才切换，静止时也能完成切换', () => {
    vi.useFakeTimers();
    const { viewport, ids, flush } = setup([record('a', 'a'), record('b', 'b', 1)]);
    const p = createTestProjector();
    viewport.setProjector({ ...p, project: ([x, y, z]) => p.project([x, y - 1, z]),
      unproject: point => { const [x, y, z] = p.unproject(point); return [x, y + 1, z]; } });
    viewport.flushProjection();
    flush();
    expect(ids()).toEqual(['a']);
    vi.advanceTimersByTime(249);
    flush();
    expect(ids()).toEqual(['a']);
    vi.advanceTimersByTime(2);
    flush();
    expect(ids()).toEqual(['b']);
  });

  it('退出单段后允许重新聚焦，手动隔离则继续生效', () => {
    vi.useFakeTimers();
    const { viewport, flush, ids, registry } = setup([record('a', 'a'), record('b', 'b', 1)]);
    viewport.activateDimension('a');
    flush();
    viewport.leavePipeSegment();
    flush();
    expect(ids()).toEqual(['a']);
    const p = createTestProjector();
    viewport.setProjector({ ...p, project: ([x, y, z]) => p.project([x, y - 1, z]),
      unproject: point => { const [x, y, z] = p.unproject(point); return [x, y + 1, z]; } });
    viewport.flushProjection();
    flush();
    vi.advanceTimersByTime(251);
    flush();
    expect(ids()).toEqual(['b']);
    registry.isolatePipe('a');
    flush();
    vi.advanceTimersByTime(500);
    flush();
    expect(ids()).toEqual(['a']);
  });

  it('显式筛选不依赖主长度，近景显示所有匹配组，退出单项恢复筛选', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({
      ...record('a' + i, 'p', i * 0.3 - 1, {
        dimension3d: undefined, pipe3d: 'slope', textHeightM: 0.002,
        lod: { tier: 'detail' as const }, formattedLabel: i + '%',
        lines: [{ from: [-0.4, i * 0.3 - 1, 0], to: [0.4, i * 0.3 - 1, 0], part: 'dimension' }],
      }), pipeFiltered: true,
    }));
    const { viewport, ids, flush, zoom, registry } = setup(items, 120);
    expect(ids()).toEqual(items.map(item => item.id));
    viewport.activateDimension('a2');
    flush();
    expect(ids()).toEqual(['a2']);
    viewport.leavePipeSegment();
    flush();
    expect(ids()).toHaveLength(8);
    registry.setHidden('a4', true);
    flush();
    expect(ids()).not.toContain('a4');
    zoom(55);
    expect(ids()).toEqual([]);
    zoom(125);
    expect(ids()).toHaveLength(7);
  });

  it('保留穿越画布的筛选辅助线，区分画外、过远与手动隐藏', () => {
    const item = { ...record('flow', 'p', 0, {
      pipe3d: undefined, dimension3d: undefined, formattedLabel: '', labelAnchor: [8, 0, 0],
      lines: [{ from: [-5, 0, 0], to: [5, 0, 0], part: 'dimension' }],
    }), pipeFiltered: true, pipeAuxiliary: true };
    const { viewport, ids, registry, flush, zoom } = setup([item], 120);
    expect(ids()).toEqual(['flow']);
    zoom(50);
    expect(viewport.getPipeFocus()?.reason).toBe('distance');
    registry.replaceSource('mbd', [record('off', 'p', 20)]);
    zoom(120);
    expect(viewport.getPipeFocus()?.reason).toBe('outside');
    registry.setHidden('off', true);
    flush();
    expect(ids()).toEqual([]);
  });

  it('单选焊口、流向及坡度时保留同支管关联项，手动隐藏仍优先', () => {
    const member = (id: string, subject: string, y: number): ExternalDimensionRecord => ({
      ...record(id, subject, y, { pipe3d: undefined, dimension3d: undefined, formattedLabel: '',
        lines: [{ from: [-0.4, y, 0], to: [0.4, y, 0], part: 'dimension' }],
        lod: { tier: 'detail' }, textHeightM: 0.001 }),
      pipeInfo: { kind: '流向', group: 'arrow' },
    });
    const { viewport, flush, registry, ids } = setup([
      record('main', 'p'), member('a', 'p', 0), member('b', 'p', 0.1), member('c', 'p', 0.2),
      record('other', 'q', 1), member('d', 'q', 0.3),
    ]);
    viewport.activateDimension('b');
    flush();
    expect(ids()).toEqual(['a', 'b', 'c']);
    registry.setHidden('a', true);
    flush();
    expect(ids()).toEqual(['b', 'c']);
    viewport.leavePipeSegment();
    flush();
    expect(ids()).toEqual(['main']);
  });

  it('细节只占用近景空余名额，不挤掉主长度', () => {
    const detail = Array.from({ length: 8 }, (_, i): ExternalDimensionRecord => ({
      ...record('s'+i, 'p', 0.3+i*0.16, { pipe3d: 'slope', dimension3d: undefined,
        formattedLabel: i+'%', textHeightM: 0.001, lod: { tier: 'detail' },
        lines: [{ from: [0, 0.3+i*0.16, 0], to: [0.2, 0.3+i*0.16, 0], part: 'dimension' }] }),
      pipeInfo: { kind: '坡度' },
    }));
    const { ids, zoom } = setup([record('main', 'p', -0.5), ...detail], 120);
    expect(ids()).toEqual(['main']);
    zoom(190);
    expect(ids()).toContain('main');
    expect(ids().length).toBeGreaterThan(1);
    expect(ids().length).toBeLessThanOrEqual(6);
  });

  it('仅保留辅助线的管道包在远景仍不可见', () => {
    const auxiliary = { ...record('aid', 'p', 0, {
      pipe3d: undefined, dimension3d: undefined, formattedLabel: '',
      lines: [{ from: [-1, 0, 0], to: [1, 0, 0], part: 'dimension' }],
    }), pipeAuxiliary: true };
    const { viewport, ids } = setup([auxiliary], 30);
    expect(ids()).toEqual([]);
    expect(viewport.hitTest([200, 200], 0)).toBeNull();
  });

  it('选中后快速拉远或换源均不恢复旧标注', () => {
    const { viewport, registry, flush, ids } = setup([record('old', 'a')]);
    viewport.activateDimension('old');
    viewport.setProjector(createTestProjector(35));
    flush();
    expect(ids()).toEqual([]);
    expect(viewport.getSelection()).toBeNull();
    registry.replaceSource('mbd', [record('new', 'b')]);
    viewport.setProjector(createTestProjector(180));
    viewport.flushProjection();
    flush();
    expect(ids()).toEqual(['new']);
    expect(viewport.getPipeFocus()?.subject).toBe('b');
  });

  it('仅在深度近景显示次级尺寸，纯支架包可独立显示', () => {
    const secondary = { lod: { tier: 'secondary' as const } };
    const { ids, zoom, flush, registry } = setup([record('a', 'p'), record('b', 'p', 0.7, secondary)]);
    expect(ids()).toEqual(['a']);
    zoom(190);
    expect(ids()).toEqual(['a', 'b']);
    registry.replaceSource('mbd', [record('atta', 'q', 0, { ...secondary, pipeAttaOnly: true })]);
    zoom(110);
    flush();
    expect(ids()).toEqual(['atta']);
  });
});

describe('近景标注排版', () => {
  it('已摆好的同级读数为后续长度保留净空', () => {
    const pipe = record('main', 'p');
    const { viewport, registry, flush } = setup([pipe], 160);
    const frame = viewport.getDisplayFrame()!;
    const b = frame.layouts[0]!.labelBounds;
    const at = frame.projector.unproject({ x: b.x + b.width / 2, y: b.y + b.height / 2, depth: 0 });
    const label = { ...record('value', 'p', 0, {
      pipe3d: 'slope', dimension3d: undefined, labelAnchor: at,
      lines: [], formattedLabel: '89.71°',
    }), pipeFiltered: true };
    registry.replaceSource('mbd', [{ ...pipe, pipeFiltered: true }, label]);
    flush();
    const [length, caption] = viewport.getLayouts();
    expect(length!.primitives.length).toBeGreaterThan(0);
    expect(caption!.primitives.length).toBeGreaterThan(0);
    const a = length!.labelBounds, c = caption!.labelBounds;
    expect(a.x + a.width <= c.x || c.x + c.width <= a.x
      || a.y + a.height <= c.y || c.y + c.height <= a.y).toBe(true);
    for (const item of [length!, caption!]) {
      const r = item.labelBounds;
      expect(viewport.hitTest([r.x + r.width / 2, r.y + r.height / 2], 1)?.dimensionId).toBe(item.dimensionId);
    }
  });

  it('连续短段对齐同侧，过滤拥挤标注，选中项目能再次取消', () => {
    const rows = Array.from({ length: 9 }, (_, i) => {
      const x = (i - 4.5) * 0.4;
      return { ...record('d' + i, 'p', 0, { dimension3d: {
        from: [x, 0, 0], to: [x + 0.4, 0, 0], direction: [0, i % 2 ? 1 : -1, 0], surfaceM: 0.02, row: i,
      }, formattedLabel: '400' }), chainId: 'c', chainSeq: i };
    });
    const { viewport, ids, flush } = setup(rows, 150);
    expect(ids().length).toBeLessThanOrEqual(6);
    expect(ids().length).toBeGreaterThanOrEqual(3);
    const shown = viewport.getLayouts().filter(l => l.primitives.length);
    expect(new Set(shown.map(l => Math.round(l.labelBounds.y))).size).toBe(1);
    for (const row of shown) {
      const glyph = row.primitives.find(p => p.kind === 'glyph-run')!;
      expect(glyph.capHeightPx).toBeGreaterThanOrEqual(16);
      expect(glyph.capHeightPx).toBeLessThanOrEqual(18);
    }
    viewport.activateDimension(ids()[0]!);
    flush();
    expect(ids()).toHaveLength(1);
    expect(viewport.getLayouts().find(l => l.primitives.length)!.primitives.find(p => p.kind === 'glyph-run')!.capHeightPx)
      .toBeGreaterThanOrEqual(20);
    viewport.activateDimension(ids()[0]!);
    flush();
    expect(ids().length).toBeGreaterThan(1);
  });

  it('近看大管径时读数仍留在屏内，测量端点保持不变', () => {
    const spec = { from: [-0.13, 0, 0], to: [0.13, 0, 0], direction: [0, 1, 0], surfaceM: 0.94, row: 0 } as const;
    const { viewport, ids, flush } = setup([record('wide', 'p', 0, {
      dimension3d: spec, formattedLabel: '260',
    })], 720);
    viewport.setSelection('wide');
    flush();
    expect(ids()).toEqual(['wide']);
    const row = viewport.getLayouts()[0]!;
    expect(row.scenePrimitives[0]).toMatchObject({ from: { anchor: spec.from }, to: { anchor: spec.to } });
    expect(row.primitives.filter(p => p.kind === 'marker' && p.part === 'pipe-endpoint')).toHaveLength(2);
    const b = row.labelBounds;
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height).toBeLessThanOrEqual(400);
    expect(viewport.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe('wide');
  });

  it('长立管两端都在屏外时，读数位于可见跨度且保持原始测点', () => {
    const spec = { from: [0, -25, 0], to: [0, 3, 0], direction: [1, 0, 0], surfaceM: 0.02, row: 0 } as const;
    const { viewport, ids, flush } = setup([record('vertical', 'a', 0, {
      dimension3d: spec, formattedLabel: '28000',
    })], 140);
    for (const id of [null, 'vertical']) {
      viewport.setSelection(id);
      flush();
      expect(ids()).toEqual(['vertical']);
      const row = viewport.getLayouts()[0]!;
      const box = row.labelBounds;
      expect(box.y + box.height / 2).toBeCloseTo(200);
      expect(row.derived.formattedLabel).toBe('28000');
      expect(row.scenePrimitives[0]).toMatchObject({ from: { anchor: spec.from }, to: { anchor: spec.to } });
    }
  });

  it('用构件和拾取位置切换管段，共用测点不猜所属段', () => {
    const a = { ...record('first', 'a'), pipeNodes: ['2_9'] };
    const b = { ...record('second', 'a', 0.5), pipeNodes: ['2_9'] };
    const { viewport, ids, flush } = setup([a, b]);
    expect(viewport.pickPipe('2_9', [200, 150])).toBe(true);
    flush();
    expect(ids()).toEqual(['second']);
    expect(viewport.pickPipe('2_9', [200, 200])).toBe(true);
    flush();
    expect(ids()).toEqual(['first']);
    expect(viewport.pickPipe('2_9', [200, 200])).toBe(true);
    flush();
    expect(ids()).toHaveLength(2);
    expect(viewport.pickPipe('unknown', [200, 200])).toBe(false);
    expect(viewport.pickPipe('2_9', [200, 175])).toBe(true);
    flush();
    expect(viewport.getPipeFocus()?.mode).toBe('branch');
  });

  it('保留可信端点参考，关闭分级时绕过焦点筛选', () => {
    const ref = record('tip', 'p', 0, {
      pipe3d: 'tag', dimension3d: undefined, tag: { style: 'card', pipeReference: true,
        target: [0, 0, 0], lines: [{ text: '400' }] },
    });
    const { ids, zoom, registry, flush } = setup([ref]);
    expect(ids()).toEqual(['tip']);
    zoom(50);
    expect(ids()).toEqual([]);
    registry.replaceSource('mbd', [{ ...ref, pipeUnrestricted: true }]);
    flush();
    expect(ids()).toEqual(['tip']);
  });
});

describe('AMS 管道判读回归', () => {
  const small = (id: string, x: number, width: number, y = 0) => record(id, 'p', y, {
    formattedLabel: '6.55',
    dimension3d: { from: [x, y, 0], to: [x + width, y, 0], direction: [0, 1, 0], surfaceM: 0.02, row: 0 },
  });

  it('所有测点跨度都小于 20 CSS 像素时，只给中心一条可选的单引线', () => {
    const { viewport, ids, flush, zoom } = setup([small('far', 0.5, 0.08), small('near', 0, 0.03)]);
    expect(ids()).toEqual(['near']);
    const [far, near] = viewport.getLayouts();
    expect(far!.derived.lodHidden).toBe('short-line');
    expect(far!.hitRegions).toHaveLength(0);
    expect(near!.primitives.filter(s => s.kind === 'line' && s.part === 'leader')).toHaveLength(1);
    expect(near!.primitives.filter(s => s.kind === 'line' && s.part === 'extension')).toHaveLength(0);
    const b = near!.labelBounds;
    expect(viewport.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe('near');
    viewport.activateDimension('far');
    flush();
    expect(ids()).toEqual(['far']);
    viewport.leavePipeSegment();
    flush();
    zoom(260);
    expect(ids()).toEqual(['far']);
    zoom(32);
    expect(ids()).toEqual([]);
  });

  it('完全轴视时保留真实测量值，测点重合也不伪造两支箭头', () => {
    const spec = { from: [0, 0, -0.4], to: [0, 0, 0.4], direction: [0, 1, 0], surfaceM: 0.02, row: 0 } as const;
    const { viewport, ids } = setup([record('axis', 'a', 0, { dimension3d: spec, formattedLabel: '800' })]);
    expect(ids()).toEqual(['axis']);
    const layout = viewport.getLayouts()[0]!;
    expect(layout.derived.formattedLabel).toBe('800');
    expect(layout.scenePrimitives.filter(s => s.kind === 'scene-triangle')).toHaveLength(1);
    const glyph = layout.primitives.find(s => s.kind === 'glyph-run');
    expect(glyph?.text).toBe('800');
    expect(glyph?.rotationRad ?? 0).toBe(0);
  });

  it('裁剪穿过近远平面的长管，双端出屏保留整段标记和来源读数', () => {
    const spec = { from: [0, -9, -2], to: [0, 9, 2], direction: [1, 0, 0], surfaceM: 0.03, row: 0 } as const;
    const { viewport, ids } = setup([record('tall', 'a', 0, { dimension3d: spec, formattedLabel: '18439.09' })]);
    expect(ids()).toEqual(['tall']);
    const row = viewport.getLayouts()[0]!;
    expect(row.derived.formattedLabel).toBe('18439.09');
    expect(row.primitives.filter(s => s.kind === 'glyph-run').map(s => s.text)).toEqual(['18439.09', '整段']);
    expect(row.scenePrimitives.some(s => s.kind === 'scene-triangle')).toBe(false);
    expect(row.labelBounds.y + row.labelBounds.height / 2).toBeCloseTo(200);
  });

  it('优先保证无遮挡的主尺寸，交叉且不能错层时收起低优先级尺寸', () => {
    const { viewport } = setup([small('a', -1, 2), record('b', 'p', 0, {
      dimension3d: { from: [0, -1, 0], to: [0, 1, 0], direction: [1, 0, 0], surfaceM: 0.05, row: 0 },
    })]);
    const lines = viewport.getLayouts().map(l => l.primitives.filter(p => p.kind === 'line'));
    expect(lines[0]!.length).toBeGreaterThan(0);
    expect(lines[0]!.some(a => a.part !== 'arrow' && lines[1]!.some(b => b.part !== 'arrow' && segmentsCross(a, b)))).toBe(false);
  });
});

it.each([1, 2])('三维投影裁剪相机背后的端点，DPR %s 下同一段仍能定位', dpr => {
  const spec = { from: [0, 0, 2], to: [0.5, 0, -3], direction: [0, 1, 0], surfaceM: 0.03, row: 0 } as const;
  const { viewport, ids, flush } = setup([record('crossing', 'pipe', 0, { dimension3d: spec })]);
  for (const camera of [new PerspectiveCamera(30, 1, 0.01, 50), new OrthographicCamera(-1, 1, 1, -1, 0.01, 50)]) {
    viewport.setProjector(new ThreeViewportProjector({
      camera, widthCssPx: 400, heightCssPx: 400, designToWorld: new Matrix4(), dpr,
    }));
    viewport.flushProjection();
    flush();
    expect(ids()).toEqual(['crossing']);
    const layout = viewport.getLayouts()[0]!;
    expect(layout.scenePrimitives.filter(s => s.kind === 'scene-triangle')).toHaveLength(1);
    const b = layout.labelBounds;
    expect(viewport.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe('crossing');
  }
});

it('收起短段不修改手动显隐，转回侧视后恢复可见链，并且视野外没有可点选的图元', () => {
  const a = record('main', 'b');
  const b = record('second', 'b', 0.5);
  const c = record('third', 'b', -0.5);
  const { registry, ids, viewport, flush, zoom } = setup([a, b, c], 150);
  registry.setHidden('third', true);
  flush();
  const p = createTestProjector(150);
  viewport.setProjector({ ...p, project: ([x, y, z]) => p.project([x / 100, y, z]) });
  viewport.flushProjection();
  flush();
  expect(ids()).toEqual(['main']);
  expect(viewport.getLayouts().find(l => l.dimensionId === 'second')?.derived.lodHidden).toBe('short-line');
  zoom(150);
  expect(ids()).toEqual(['main', 'second']);
  expect(registry.snapshot.hiddenIds.has('third')).toBe(true);
  viewport.setProjector({ ...p, project: ([x, y, z]) => p.project([x + 20, y, z]) });
  viewport.flushProjection();
  flush();
  expect(ids()).toEqual([]);
  expect(viewport.getLayouts().every(l => l.derived.lodHidden === 'pipe-outside'
    && l.hitRegions.length === 0 && !l.scenePrimitives.length)).toBe(true);
});

it('一条完整且够长的主尺寸优先于中心短段，收纳项仍可逐项选中', () => {
  const tiny = record('tiny', 'p', 0, {
    formattedLabel: '6.55',
    dimension3d: { from: [0, 0, 0], to: [0.00655, 0, 0], direction: [0, 1, 0], surfaceM: 0.02, row: 0 },
  });
  const { ids, viewport, flush } = setup([tiny, record('long', 'p', 0.6)]);
  expect(ids()).toEqual(['long']);
  viewport.activateDimension('tiny');
  flush();
  expect(ids()).toEqual(['tiny']);
  expect(viewport.getLayouts()[0]?.derived.formattedLabel).toBe('6.55');
  expect(viewport.getLayouts()[0]?.primitives.filter(g => g.kind === 'line' && g.part === 'leader')).toHaveLength(1);
  viewport.leavePipeSegment();
  flush();
  expect(ids()).toEqual(['long']);
});

describe('管道自动排版和工程明细共存', () => {
  const length = (id: string, y: number, filtered = false) => ({
    ...record(id, 'pipe', y, {
      formattedLabel: '6.55',
      dimension3d: { from: [0, y, 0], to: [0.00655, y, 0], direction: [0, 1, 0], surfaceM: 0.01, row: 0 },
    }), pipeFiltered: filtered,
  });
  const elbow: ExternalDimensionRecord = {
    ...record('elbow', 'pipe', 0, {
      pipe3d: 'tag', dimension3d: undefined, formattedLabel: '45°',
      tag: { style: 'card', target: [0, 0, 0], lines: [{ text: '45°' }] },
    }),
    pipeInfo: { kind: '弯头' },
  };

  it('全部为极短尺寸时优先留一条引线，仍可主动查看弯头并退出', () => {
    const { ids, viewport, flush } = setup([elbow, length('short', 0)], 300);
    expect(ids()).toEqual(['short']);
    viewport.activateDimension('elbow');
    flush();
    expect(ids()).toEqual(['elbow']);
    viewport.leavePipeSegment();
    flush();
    expect(ids()).toEqual(['short']);
  });

  it('显式选择多条极短尺寸时，各自有独立的引线和命中区域', () => {
    const { ids, viewport } = setup([length('a', 0, true), length('b', 0.6, true)], 200);
    expect(ids()).toEqual(['a', 'b']);
    for (const l of viewport.getLayouts()) {
      expect(l.primitives.some(p => p.kind === 'line' && p.part === 'leader')).toBe(true);
      const b = l.labelBounds;
      expect(viewport.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(l.dimensionId);
    }
  });

  it('给近景标牌留出独立的空间，主尺寸和标牌都可定位', () => {
    const { ids, viewport } = setup([record('main', 'pipe'), elbow], 200);
    expect(ids()).toContain('main');
    expect(ids()).toContain('elbow');
    const [main, card] = viewport.getLayouts();
    const b = card!.labelBounds;
    for (const p of main!.primitives) {
      if (p.kind === 'line') expect(segmentLengthInsideRect(p, b)).toBe(0);
    }
    expect(viewport.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe('elbow');
  });
});

it('近景细节遮挡最后一条主尺寸时，自动让出位置并保留手动查看入口', () => {
  const detail: ExternalDimensionRecord = {
    ...record('slope-in-view', 'p', 0, {
      pipe3d: 'slope', dimension3d: undefined, formattedLabel: 'slope 1%',
      lines: [{ from: [-0.1, 0, 0], to: [0.1, 0, 0], part: 'dimension' }],
    }),
    pipeInfo: { kind: '坡度' },
  };
  const { viewport, ids, flush } = setup([record('main', 'p'), detail], 210);
  expect(ids()).toContain('main');
  viewport.activateDimension('slope-in-view');
  flush();
  expect(ids()).toEqual(['slope-in-view']);
  viewport.leavePipeSegment();
  flush();
  expect(ids()).toContain('main');
});
