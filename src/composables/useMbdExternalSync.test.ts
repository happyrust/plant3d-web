import { describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import {
  MBD_FETCH_CONCURRENCY,
  MBD_INITIAL_BRAN_LIMIT,
  MBD_INITIAL_OBJECT_LIMIT,
  createMbdExternalSync,
  parseMbdObjectLimit,
} from './useMbdExternalSync';

import type {
  MbdDiagnosticsSnapshot,
  MbdDiagnosticsStore,
} from './useMbdDiagnosticsStore';
import type { MbdExternalSyncDeps } from './useMbdExternalSync';
import type { MbdV2ParseResult, MbdV2PipeData } from '@/dimension';

import { ExternalDimensionRegistry } from '@/dimension';

const IDENTITY = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
] as const;

function contractPayload(
  overrides: Partial<MbdV2PipeData> = {},
): MbdV2PipeData {
  return {
    version: 'v2',
    input_refno: 'fixture',
    branch_refno: 'fixture',
    primitives: [{
      kind: 'linear_dim',
      id: 'dim-1',
      start: [0, 0, 0],
      end: [1, 0, 0],
      text: '1000',
      extension_lines: [
        { from: [0, 0, 0], to: [0, 0.1, 0] },
        { from: [1, 0, 0], to: [1, 0.1, 0] },
      ],
      arrow_lines: [
        { from: [0, 0, 0], to: [0.1, 0.05, 0] },
        { from: [1, 0, 0], to: [0.9, 0.05, 0] },
      ],
      label_anchor: [0.5, 0.1, 0],
    }],
    meta: {
      geometry_space: 'source_mm',
      source_to_design: IDENTITY,
      notes: [],
    },
    issues: [],
    ...overrides,
  };
}

function createDiagnostics(): MbdDiagnosticsStore {
  return {
    snapshot: shallowRef<MbdDiagnosticsSnapshot>({
      loadedAt: null,
      channel: null,
      sourceId: null,
      issues: [],
      skipped: [],
      layoutMode: null,
      notes: [],
      sourceVersion: null,
      isolines: [],
      loadError: null,
      sources: [],
      deferredRefnos: [],
    }),
    set: vi.fn(),
    clear: vi.fn(),
  };
}

function createHarness(input: {
  search: string;
  fetchPipeData?: MbdExternalSyncDeps['fetchPipeData'];
}) {
  const diagnostics = createDiagnostics();
  const emitToast = vi.fn();
  const fetchPipeData = input.fetchPipeData
    ?? vi.fn(async () => ({
      ok: true as const,
      data: contractPayload(),
      diagnostics: [],
    }));
  const sync = createMbdExternalSync({
    fetchPipeData,
    diagnostics,
    getSearch: () => input.search,
    emitToast,
  });
  const target = { replaceExternalSource: vi.fn() };
  return {
    sync,
    target,
    diagnostics,
    emitToast,
    fetchPipeData,
  };
}

describe('createMbdExternalSync', () => {
  it('releases temporary pipe isolation on source changes without a mounted panel', async () => {
    const state = { search: '?mbd_refno=A,B' };
    const harness = createHarness(state);
    const isolatePipe = vi.fn();
    const target = { ...harness.target, externalRegistry: { isolatePipe } };
    await harness.sync.sync(target);
    state.search += '&mbd_lod=0';
    await harness.sync.sync(target);
    expect(isolatePipe).not.toHaveBeenCalled();
    state.search = '?mbd_refno=C,B';
    await harness.sync.sync(target);
    expect(isolatePipe).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('keeps endpoint diagnostics when a kind filter excludes the coordinate cards', async () => {
    const data = contractPayload({
      primitives: [
        { kind: 'label', id: 'p:tag:connection:Head', text: 'Head', position: [100, 0, 0] },
        { kind: 'leader_line', id: 'p:tag:connection:Head:leader', start: [100, 0, 0], end: [1, 0, 0] },
        { kind: 'label', id: 'p:tag:connection:Tail', text: 'Tail', position: [200, 0, 0] },
        { kind: 'leader_line', id: 'p:tag:connection:Tail:leader', start: [200, 0, 0], end: [1, 0, 12] },
      ],
    });
    const h = createHarness({
      search: '?show_refno=A&mbd_kinds=linear_dim',
      fetchPipeData: async () => ({ ok: true as const, data, diagnostics: [] }),
    });
    const registry = new ExternalDimensionRegistry();
    await h.sync.sync({ externalRegistry: registry, replaceExternalSource: registry.replaceSource.bind(registry) });
    expect(registry.snapshot.records.length).toBeGreaterThan(0);
    expect(registry.snapshot.listedRecords).toEqual([]);
    expect(h.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      sources: [expect.objectContaining({ empty: false, pipeReference: { kind: 'chord', distanceMm: 12 } })],
    }));
  });

  it('follows direct models until an explicit selection or hide, then resumes on reset', async () => {
    const input = { search: '?show_refno=24381/1,24381_1' };
    const h = createHarness(input);
    await h.sync.sync(h.target);
    expect(h.fetchPipeData).toHaveBeenCalledWith('24381_1', expect.anything());
    input.search += '&mbd_auto=0';
    await h.sync.sync(h.target);
    expect(h.target.replaceExternalSource).toHaveBeenLastCalledWith('mbd', []);
    input.search += '&mbd_refno=24381_2';
    await h.sync.sync(h.target);
    expect(h.fetchPipeData).toHaveBeenLastCalledWith('24381_2', expect.anything());
    input.search = '?show_refno=24381_3';
    await h.sync.sync(h.target);
    expect(h.fetchPipeData).toHaveBeenLastCalledWith('24381_3', expect.anything());
  });

  it('uses the API channel when mbd_refno is present', async () => {
    const harness = createHarness({ search: '?mbd_refno=24381_145712' });

    await harness.sync.sync(harness.target);

    expect(harness.fetchPipeData).toHaveBeenCalledWith(
      '24381_145712',
      expect.objectContaining({ partial: false, signal: expect.any(AbortSignal) }),
    );
    expect(harness.target.replaceExternalSource).toHaveBeenCalledTimes(1);
    const [source, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(source).toBe('mbd');
    expect(records.map((record: { id: string }) => record.id)).toEqual(['dim-1']);
    expect(harness.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'api',
      sourceId: '24381_145712',
    }));
  });

  it('clears the source when only show_dbnum is present (parquet channel retired)', async () => {
    const harness = createHarness({ search: '?show_dbnum=250160' });

    await harness.sync.sync(harness.target);

    expect(harness.fetchPipeData).not.toHaveBeenCalled();
    expect(harness.target.replaceExternalSource).toHaveBeenCalledWith('mbd', []);
    expect(harness.diagnostics.clear).toHaveBeenCalledTimes(1);
  });

  it('clears the source and diagnostics when no channel params exist', async () => {
    const harness = createHarness({ search: '' });

    await harness.sync.sync(harness.target);

    expect(harness.target.replaceExternalSource).toHaveBeenCalledWith('mbd', []);
    expect(harness.diagnostics.clear).toHaveBeenCalledTimes(1);
    expect(harness.diagnostics.set).not.toHaveBeenCalled();
  });

  it('discards stale results when a newer sync has started', async () => {
    let resolveFirst!: (value: Awaited<ReturnType<MbdExternalSyncDeps['fetchPipeData']>>) => void;
    let resolveSecond!: (value: Awaited<ReturnType<MbdExternalSyncDeps['fetchPipeData']>>) => void;
    const responses = [
      new Promise<Awaited<ReturnType<MbdExternalSyncDeps['fetchPipeData']>>>((resolve) => {
        resolveFirst = resolve;
      }),
      new Promise<Awaited<ReturnType<MbdExternalSyncDeps['fetchPipeData']>>>((resolve) => {
        resolveSecond = resolve;
      }),
    ];
    let call = 0;
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(() => responses[call++]!),
    });

    const first = harness.sync.sync(harness.target);
    const second = harness.sync.sync(harness.target);
    resolveSecond({
      ok: true,
      data: contractPayload({
        primitives: [{
          kind: 'linear_dim',
          id: 'dim-latest',
          start: [0, 0, 0],
          end: [2, 0, 0],
          text: '2000',
          extension_lines: [
            { from: [0, 0, 0], to: [0, 0.1, 0] },
            { from: [2, 0, 0], to: [2, 0.1, 0] },
          ],
          arrow_lines: [
            { from: [0, 0, 0], to: [0.1, 0.05, 0] },
            { from: [2, 0, 0], to: [1.9, 0.05, 0] },
          ],
          label_anchor: [1, 0.1, 0],
        }],
      }),
      diagnostics: [],
    });
    await second;
    resolveFirst({ ok: true, data: contractPayload(), diagnostics: [] });
    await first;

    expect(harness.target.replaceExternalSource).toHaveBeenCalledTimes(1);
    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(records.map((record: { id: string }) => record.id)).toEqual(['dim-latest']);
  });

  it('records channel failures in diagnostics instead of clearing them', async () => {
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => {
        throw new Error('MBD V2 API responded with status 404');
      }),
    });

    await harness.sync.sync(harness.target);

    expect(harness.target.replaceExternalSource).toHaveBeenCalledWith('mbd', []);
    expect(harness.diagnostics.clear).not.toHaveBeenCalled();
    expect(harness.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'api',
      sourceId: 'A',
      loadError: 'MBD V2 API responded with status 404',
    }));
  });

  it('drops results after invalidate() and honours host cancellation', async () => {
    const harness = createHarness({ search: '?mbd_refno=A' });

    const pending = harness.sync.sync(harness.target);
    harness.sync.invalidate();
    await pending;
    expect(harness.target.replaceExternalSource).not.toHaveBeenCalled();

    await harness.sync.sync(harness.target, { isCancelled: () => true });
    expect(harness.target.replaceExternalSource).not.toHaveBeenCalled();
  });

  /**
   * 2026-11-02 多 BRAN 语义变更：原子拒绝从「掀翻全局」改成「逐包生效」。
   * 单 refno 时唯一一包被拒，可观察结果仍是整屏清空 + `['mbd', []]`，
   * 所以本用例不用改断言；跨包互不清场的语义见下方新增用例。
   */
  it('rejects an API payload atomically when any primitive fails to map', async () => {
    const goodPayload = contractPayload();
    const duplicated = contractPayload({
      primitives: [goodPayload.primitives[0]!, goodPayload.primitives[0]!],
      issues: [{
        id: 'issue-1',
        severity: 'warning' as const,
        category: 'split' as const,
        message: 'upstream warning kept for diagnostics',
      }],
    });
    const responses = [
      { ok: true as const, data: goodPayload, diagnostics: [] },
      { ok: true as const, data: duplicated, diagnostics: [] },
    ];
    let call = 0;
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => responses[call++]!),
    });

    await harness.sync.sync(harness.target);
    await harness.sync.sync(harness.target);

    const replaceCalls = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls;
    expect(replaceCalls).toHaveLength(2);
    expect(replaceCalls[0]![1].map((record: { id: string }) => record.id))
      .toEqual(['dim-1']);
    expect(replaceCalls[1]!).toEqual(['mbd', []]);

    const lastDiagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)![0];
    expect(lastDiagnostics.loadError).toContain('整包拒绝');
    expect(lastDiagnostics.loadError).toContain('dim-1');
    expect(lastDiagnostics.skipped).toEqual([{
      id: 'dim-1',
      reason: 'Duplicate primitive id within MBD payload',
    }]);
    expect(lastDiagnostics.issues).toEqual(duplicated.issues);
  });

  it('mbd_kinds keeps only the listed kinds and records the filter in diagnostics', async () => {
    const payload = contractPayload({
      primitives: [
        contractPayload().primitives[0]!,
        { kind: 'label', id: 'tag-1', text: 'PIPE-1', position: [0.5, 0.2, 0] },
      ],
    });
    const harness = createHarness({
      search: '?mbd_refno=A&mbd_kinds=linear_dim',
      fetchPipeData: vi.fn(async () => ({ ok: true as const, data: payload, diagnostics: [] })),
    });

    const registry = new ExternalDimensionRegistry();
    await harness.sync.sync({ externalRegistry: registry, replaceExternalSource: registry.replaceSource.bind(registry) });
    expect(registry.snapshot.records.map(record => record.id)).toEqual(['dim-1', 'tag-1']);
    const records = registry.snapshot.visibleRecords;
    expect(records.map(record => record.id)).toEqual(['dim-1']);
    expect(records[0]?.pipeFiltered).toBe(true);
    const layout = records[0]!.layout;
    expect('lod' in layout && layout.lod?.tier).toBe('primary');
    expect(harness.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: [expect.stringContaining('mbd_kinds=linear_dim')],
    }));
  });

  it('关闭分级显示也撤销楼板局部收纳，保留房间的核对身份', async () => {
    const payload = contractPayload({
      annotation_type: 'arch', subject: { noun: 'FLOOR', refno: 'fixture' },
      primitives: [{ kind: 'label', id: 'fixture:room:0:0', text: 'R101',
        position: [0, 0, 0], function: '房间号' }],
    });
    for (const disabled of [false, true]) {
      const h = createHarness({search: '?mbd_refno=A' + (disabled ? '&mbd_lod=0' : ''),
        fetchPipeData: async () => ({ok:true as const, data:payload, diagnostics:[]})});
      await h.sync.sync(h.target);
      const record = h.target.replaceExternalSource.mock.calls[0]![1][0];
      expect(record.mbdInspection.roomPoint).toBe('fixture:room:0:0');
      expect(record.layout.floorLabel).toEqual(disabled ? undefined : {kind:'room',point:'fixture:room:0:0'});
    }
  });

  it('三维和平贴都保留调整焊的主尺寸，禁止跨越直段挂靠', async () => {
    const base = contractPayload();
    const dim = base.primitives[0]!;
    if (dim.kind !== 'linear_dim') throw Error('需要长度尺寸');
    const payload = contractPayload({annotation_type:'em4_pipe', primitives:[
      {...dim, isoline_idx:0},
      {kind:'aid_text',id:'pipe:isoline:0:adjustweld:1_1',function:'调整焊附加长度',text:' +50',isoline_idx:0,position:[0.5,0.1,0]},
      {kind:'aid_text',id:'pipe:isoline:1:adjustweld:1_2',function:'调整焊附加长度',text:' +30',isoline_idx:1,position:[0.5,0.1,0]},
    ]});
    for (const flat of [true,false]) {
      const h=createHarness({search:'?mbd_refno=A'+(flat?'&mbd_3d=0':''),
        fetchPipeData:async()=>({ok:true as const,data:payload,diagnostics:[]})});
      await h.sync.sync(h.target);
      const records=h.target.replaceExternalSource.mock.calls[0]![1];
      expect(records[1].adjustmentParent).toBe(records[0].id);
      expect(records[2].adjustmentParent).toBeUndefined();
    }
  });

  it('平贴管道关联焊点和编号，关闭分级或切回三维时取消平贴收纳', async () => {
    const payload = contractPayload({ annotation_type:'em9_pipe', primitives: [
      { kind:'label', id:'a:isoline:0:weld:number:9_1', function:'焊点', text:'M1', position:[0,0,0] },
      { kind:'weld_mark', id:'a:isoline:0:weld:mark:9_1', function:'焊点', weld_type:'field', position:[0,0,0] },
    ] as MbdV2PipeData['primitives'] });
    for (const flag of ['&mbd_3d=0','&mbd_lod=0&mbd_3d=0','']) {
      const h=createHarness({search:'?mbd_refno=A'+flag,
        fetchPipeData:async()=>({ok:true as const,data:payload,diagnostics:[]})});
      await h.sync.sync(h.target);
      const items=h.target.replaceExternalSource.mock.calls[0]![1];
      expect(items).toHaveLength(2);
      expect(items[0].layout.flatPipe?.key).toBe(flag==='&mbd_3d=0'?'a:isoline:0:weld:9_1':undefined);
      expect(items[0].layout.flatPipe).toEqual(items[1].layout.flatPipe);
    }
  });

  it('mbd_lod=0 strips the level-of-detail hints and says so in diagnostics', async () => {
    const withLod = createHarness({ search: '?mbd_refno=A' });
    await withLod.sync.sync(withLod.target);
    const [, kept] = (withLod.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(kept[0].layout.lod).toEqual({ tier: 'primary', hideShort: true });

    const disabled = createHarness({ search: '?mbd_refno=A&mbd_lod=0' });
    await disabled.sync.sync(disabled.target);
    const [, stripped] = (disabled.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(stripped.map((record: { id: string }) => record.id)).toEqual(['dim-1']);
    expect(stripped[0].layout.lod).toBeUndefined();
    expect(stripped[0].layout.labelAnchor).toEqual(kept[0].layout.labelAnchor);
    expect(disabled.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: [expect.stringContaining('mbd_lod=0')],
    }));
  });

  it('mbd_label=above opts into the above-the-line text and stays off by default', async () => {
    const payload = contractPayload({
      meta: { geometry_space: 'source_mm', source_to_design: IDENTITY, notes: [], cheight_mm: 27 },
    });
    const fetchPipeData = vi.fn(async () => ({ ok: true as const, data: payload, diagnostics: [] }));

    // Default: the field is absent, which is what keeps every existing
    // payload's pixels identical. Not `'interrupted'` — absent.
    const byDefault = createHarness({ search: '?mbd_refno=A', fetchPipeData });
    await byDefault.sync.sync(byDefault.target);
    const [, plain] = (byDefault.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(plain[0].layout.labelPresentation).toBeUndefined();
    expect(byDefault.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: expect.not.arrayContaining([expect.stringContaining('mbd_label')]),
    }));

    // Opt-in: the mode reaches the layout verbatim, and says so.
    const above = createHarness({ search: '?mbd_refno=A&mbd_label=above', fetchPipeData });
    await above.sync.sync(above.target);
    const [, opted] = (above.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(opted[0].layout.labelPresentation).toBe('above');
    // Only that one field moves; geometry and LOD hints are untouched.
    expect(opted[0].layout.lines).toEqual(plain[0].layout.lines);
    expect(opted[0].layout.lod).toEqual(plain[0].layout.lod);
    expect(opted[0].layout.labelAnchor).toEqual(plain[0].layout.labelAnchor);
    expect(above.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: [expect.stringContaining('mbd_label=above')],
    }));

    // Any other value is not the mode — `interrupted` stays the default.
    const bogus = createHarness({ search: '?mbd_refno=A&mbd_label=interrupted', fetchPipeData });
    await bogus.sync.sync(bogus.target);
    const [, other] = (bogus.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(other[0].layout.labelPresentation).toBeUndefined();
  });

  it('mbd_3d=0 strips the 3D presentation and falls back to the solver geometry', async () => {
    // The mapper only presents in 3D when the group declares a cheight.
    const payload = contractPayload({
      annotation_type: 'em4_pipe',
      meta: { geometry_space: 'source_mm', source_to_design: IDENTITY, notes: [], cheight_mm: 27 },
    });
    const fetchPipeData = vi.fn(async () => ({ ok: true as const, data: payload, diagnostics: [] }));

    const enabled = createHarness({ search: '?mbd_refno=A', fetchPipeData });
    await enabled.sync.sync(enabled.target);
    const [, kept] = (enabled.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(kept[0].layout.pipe3d).toBe('dimension');
    expect(kept[0].layout.dimension3d).toMatchObject({ from: [0, 0, 0], to: [1, 0, 0], row: 0 });

    const disabled = createHarness({ search: '?mbd_refno=A&mbd_3d=0', fetchPipeData });
    await disabled.sync.sync(disabled.target);
    const [, stripped] = (disabled.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(stripped.map((record: { id: string }) => record.id)).toEqual(['dim-1']);
    expect(stripped[0].layout.dimension3d).toBeUndefined();
    expect(stripped[0].layout.pipe3d).toBeUndefined();
    // Everything else (solver lines, LOD hints, cheight) is untouched.
    expect(stripped[0].layout.lines).toEqual(kept[0].layout.lines);
    expect(stripped[0].layout.lod).toEqual(kept[0].layout.lod);
    expect(stripped[0].layout.textHeightM).toEqual(kept[0].layout.textHeightM);
    expect(disabled.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: [expect.stringContaining('mbd_3d=0')],
    }));
  });

  it('mbd_3d=0 strips label3d: an angle with a text plane goes flat into its plane (CT-15)', async () => {
    const payload = contractPayload({
      primitives: [{
        kind: 'angle_dim',
        id: 'angle-1',
        text: '30°',
        center: [0, 0, 0],
        x_axis: [1, 0, 0],
        normal: [0, 0, 1],
        radius: 1,
        start_angle_deg: 0,
        sweep_angle_deg: 90,
        leg_lines: [],
        label_anchor: [0.7, 0.7, 0],
        text_dir: [1, 0, 0],
        text_up: [0, 1, 0],
      }, {
        kind: 'aid_text', id: 'pipe:isoline:0:skew:x-text', text: 'X:416', position: [0, 0, 0],
      }],
    });
    const fetchPipeData = vi.fn(async () => ({ ok: true as const, data: payload, diagnostics: [] }));
    const committed = async (search: string) => {
      const harness = createHarness({ search, fetchPipeData });
      await harness.sync.sync(harness.target);
      const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
        .mock.calls[0]!;
      return records;
    };

    // Default: the 3D run along the arc rides along with the flat label.
    const kept = await committed('?mbd_refno=A');
    expect(kept[0].layout.pipe3d).toBe('angle');
    expect(kept[1].layout.pipe3d).toBe('skew');
    expect(kept[0].layout.label3d.text).toBe('30°');
    expect(kept[0].layout.label3d.along[0]).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(kept[0].layout.label3d.along[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(kept[0].layout.labelAlong).toEqual([1, 0, 0]);

    const flat = await committed('?mbd_refno=A&mbd_3d=0');
    expect(flat[0].layout).not.toHaveProperty('label3d');
    expect(flat[0].layout.declutter).toEqual({ rank: 500, group: 'angle-1' });
    expect(flat[0].layout).not.toHaveProperty('pipe3d');
    expect(kept[0].layout.pipeSubject).toBe(payload.branch_refno);
    expect(kept[1].layout.pipeSubject).toBe(payload.branch_refno);
    expect(flat[0].layout).not.toHaveProperty('pipeSubject');
    expect(flat[1].layout).not.toHaveProperty('pipeSubject');
    const { pipe3d: _skew, pipeSubject: _skewSubject, ...flatSkew } = kept[1].layout;
    expect(flat[1].layout).toEqual(flatSkew);
    const { pipe3d: _pipe3d, pipeSubject: _angleSubject, label3d: _label3d, declutter: _declutter, ...flatPart } = kept[0].layout;
    expect(flat[0].layout).toEqual({
      ...flatPart,
      declutter: { rank: 500, group: 'angle-1' },
    });
  });

  it('mbd_polar=1 is retired: records match the switch-off ones in both presentations, only a note is added', async () => {
    // Same isoline on a linear_dim and a label, plus the isoline's od_mm:
    // every fact the retired front-end polar layer used to read.
    const payload = contractPayload({
      primitives: [
        {
          kind: 'linear_dim',
          id: 'dim-1',
          start: [0, 0, 0],
          end: [1, 0, 0],
          text: '1000',
          extension_lines: [
            { from: [0, 0, 0], to: [0, 0.1, 0] },
            { from: [1, 0, 0], to: [1, 0.1, 0] },
          ],
          arrow_lines: [],
          label_anchor: [0.5, 0.1, 0],
          isoline_idx: 0,
        },
        {
          kind: 'label',
          id: 'tag-1',
          text: 'X 1',
          position: [0.5, 0, 0],
          isoline_idx: 0,
        },
      ],
      meta: {
        geometry_space: 'source_mm',
        source_to_design: IDENTITY,
        notes: [],
        isolines: [{ index: 0, members: ['m'], cheight_mm: 13.5, od_mm: 0.5 }],
      },
    });
    const fetchPipeData = vi.fn(async () => ({ ok: true as const, data: payload, diagnostics: [] }));
    const run = async (search: string) => {
      const harness = createHarness({ search, fetchPipeData });
      await harness.sync.sync(harness.target);
      const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
        .mock.calls[0]!;
      return { records, diagnostics: harness.diagnostics };
    };

    const byDefault = await run('?mbd_refno=A');
    for (const record of byDefault.records) {
      expect(record.layout).not.toHaveProperty('polar');
      expect(record.layout).not.toHaveProperty('polarObstacle');
    }

    // 3D presentation: the label keeps its billboard `tag`.
    const in3d = await run('?mbd_refno=A&mbd_polar=1');
    expect(in3d.records).toEqual(byDefault.records);
    expect(in3d.records.find((record: { id: string }) => record.id === 'tag-1').layout.tag).toBeDefined();
    expect(in3d.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: [expect.stringContaining('mbd_polar=1 已退役')],
    }));

    // The flat presentation the retired layer used to act on.
    const flat = await run('?mbd_refno=A&mbd_3d=0');
    const flatPolar = await run('?mbd_refno=A&mbd_3d=0&mbd_polar=1');
    expect(flatPolar.records).toEqual(flat.records);
    expect(flatPolar.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      notes: expect.arrayContaining([expect.stringContaining('mbd_polar=1 已退役')]),
    }));

    // Any other value is not the switch: no note either.
    const bogus = await run('?mbd_refno=A&mbd_polar=0');
    expect(bogus.records).toEqual(byDefault.records);
    expect(bogus.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({ notes: [] }));
  });

  /**
   * W3-2 / W3-6 消费侧：`meta.source_version`（数据时点）与 `meta.isolines`（直段表）
   * 原样进诊断 store，面板据此显示 dbnum@sesno、按直段分组；缺省时分别是 null / []。
   */
  it('passes meta.source_version and meta.isolines through to diagnostics', async () => {
    const version = {
      dbnum: 24381,
      sesno: 145,
      databases: [{ dbnum: 24381, sesno: 145, db_type: 'DESI' }],
    };
    const isolines = [{ index: 0, members: ['24381_145018'], cheight_mm: 25, od_mm: 114.3 }];
    const declared = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload({
          meta: {
            geometry_space: 'source_mm',
            source_to_design: IDENTITY,
            notes: [],
            source_version: version,
            isolines,
            coverage: ['linear_dim', 'label'],
          },
        }),
        diagnostics: [],
      })),
    });
    await declared.sync.sync(declared.target);
    expect(declared.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      sourceVersion: version,
      isolines,
      sources: [expect.objectContaining({ refno: 'A', coverage: ['linear_dim', 'label'] })],
    }));

    const bare = createHarness({ search: '?mbd_refno=A' });
    await bare.sync.sync(bare.target);
    expect(bare.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      sourceVersion: null,
      isolines: [],
      sources: [expect.objectContaining({ refno: 'A', coverage: null })],
    }));
  });

  // 2026-11-02 起原子拒绝按包生效：单 refno 时唯一一包被拒仍走整屏清空分支。
  it('mbd_kinds does not bypass atomic rejection of a broken payload', async () => {
    const good = contractPayload().primitives[0]!;
    const harness = createHarness({
      search: '?mbd_refno=A&mbd_kinds=label',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload({ primitives: [good, good] }),
        diagnostics: [],
      })),
    });

    await harness.sync.sync(harness.target);

    expect(harness.target.replaceExternalSource).toHaveBeenCalledWith('mbd', []);
    const diagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)![0];
    expect(diagnostics.loadError).toContain('整包拒绝');
  });

  it('emits one error toast when backend issues contain error severity', async () => {
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload({
          issues: [
            {
              id: 'issue-1',
              severity: 'error' as const,
              category: 'data' as const,
              message: 'missing tubi geometry',
            },
            {
              id: 'issue-2',
              severity: 'warning' as const,
              category: 'avoidance' as const,
              message: 'lane overflow',
            },
          ],
        }),
        diagnostics: [],
      })),
    });

    await harness.sync.sync(harness.target);

    expect(harness.emitToast).toHaveBeenCalledTimes(1);
    expect(harness.emitToast).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error',
    }));
  });

  it('surfaces a failed sync as one error toast and dedupes repeats of the same refno', async () => {
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => {
        throw new Error('MBD V2 API responded with status 422');
      }),
    });

    await harness.sync.sync(harness.target);
    await harness.sync.sync(harness.target);
    await harness.sync.sync(harness.target);

    expect(harness.emitToast).toHaveBeenCalledTimes(1);
    expect(harness.emitToast).toHaveBeenCalledWith({
      message: 'MBD 标注装载失败：A — MBD V2 API responded with status 422',
      level: 'error',
    });
    // 去重只作用于弹窗：诊断每次都要照旧写入。
    expect(harness.diagnostics.set).toHaveBeenCalledTimes(3);
  });

  /**
   * A5（2026-10-29）：原子拒绝只留给「映射失败」。契约层的逐条诊断（A3 起是
   * 还不认识的图元 kind）不该让整条分支变空白——它们进 diagnostics.skipped
   * 与 notes，其余图元照常提交，也不弹错误 toast。
   */
  it('submits the rest when only the contract layer skipped units', async () => {
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload(),
        diagnostics: [{ id: 'future-1', reason: '还不认识的图元 kind：future_dim' }],
      })),
    });

    await harness.sync.sync(harness.target);

    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)!;
    expect(records.map((record: { id: string }) => record.id)).toEqual(['dim-1']);
    const diagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)![0];
    expect(diagnostics.loadError).toBeUndefined();
    expect(diagnostics.skipped).toEqual([
      { id: 'future-1', reason: '还不认识的图元 kind：future_dim' },
    ]);
    expect(diagnostics.notes).toEqual([expect.stringContaining('契约层跳过 1 个图元')]);
    expect(harness.emitToast).not.toHaveBeenCalled();
  });

  it('keeps the atomic rejection by default and submits everything with ?mbd_partial=1', async () => {
    const good = contractPayload().primitives[0]!;
    const broken = contractPayload({ primitives: [good, good] });
    const fetchPipeData = vi.fn(async () => ({
      ok: true as const,
      data: broken,
      diagnostics: [],
    }));

    // 缺省：一坏就整包不提交（ADR 0046）。
    const strict = createHarness({ search: '?mbd_refno=A', fetchPipeData });
    await strict.sync.sync(strict.target);
    expect(strict.target.replaceExternalSource).toHaveBeenLastCalledWith('mbd', []);
    expect((strict.diagnostics.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0].loadError)
      .toContain('整包拒绝');

    // mbd_partial=1：可映射的那条照常提交，跳过的进诊断与 notes，且不算装载失败。
    const partial = createHarness({ search: '?mbd_refno=A&mbd_partial=1', fetchPipeData });
    await partial.sync.sync(partial.target);
    const [, records] = (partial.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)!;
    expect(records.map((record: { id: string }) => record.id)).toEqual(['dim-1']);
    const diagnostics = (partial.diagnostics.set as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)![0];
    // 成功路径不写 loadError（测试桩的 set 不做缺省填充，故是 undefined）。
    expect(diagnostics.loadError).toBeUndefined();
    expect(diagnostics.skipped).toEqual([{
      id: 'dim-1',
      reason: 'Duplicate primitive id within MBD payload',
    }]);
    expect(diagnostics.notes).toEqual([expect.stringContaining('mbd_partial=1')]);
    // 部分显示不是失败，不该弹错误提示。
    expect(partial.emitToast).not.toHaveBeenCalled();
    // 部分显示必须一路传到契约解析层，否则「不认识的 kind」在解析阶段就已整包失败。
    expect(partial.fetchPipeData).toHaveBeenCalledWith(
      'A',
      expect.objectContaining({ partial: true, signal: expect.any(AbortSignal) }),
    );
  });

  it('re-arms the failure toast after a successful sync', async () => {
    let fail = true;
    const harness = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => {
        if (fail) throw new Error('boom');
        return { ok: true as const, data: contractPayload(), diagnostics: [] };
      }),
    });

    await harness.sync.sync(harness.target);
    expect(harness.emitToast).toHaveBeenCalledTimes(1);

    fail = false;
    await harness.sync.sync(harness.target);
    expect(harness.emitToast).toHaveBeenCalledTimes(1);

    fail = true;
    await harness.sync.sync(harness.target);
    expect(harness.emitToast).toHaveBeenCalledTimes(2);
  });

  /**
   * 2026-11-02 多 BRAN：`mbd_refno=A,B` 逐包取数、合并成**一次**
   * `replaceExternalSource`（整槽覆盖，逐包提交会互相顶掉）。两包图元
   * 同叫 `dim-1`：各包 id 编号空间独立，多包时按 `refno:` 前缀区分，
   * 否则 registry 的重复 id 校验会直接抛。
   */
  it('merges multiple refnos into a single replaceExternalSource call', async () => {
    const fetchPipeData = vi.fn(async (refno: string) => ({
      ok: true as const,
      data: contractPayload({ input_refno: refno, branch_refno: refno }),
      diagnostics: [],
    }));
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    await harness.sync.sync(harness.target);

    expect(fetchPipeData).toHaveBeenCalledWith(
      'A',
      expect.objectContaining({ partial: false, signal: expect.any(AbortSignal) }),
    );
    expect(fetchPipeData).toHaveBeenCalledWith(
      'B',
      expect.objectContaining({ partial: false, signal: expect.any(AbortSignal) }),
    );
    expect(harness.target.replaceExternalSource).toHaveBeenCalledTimes(1);
    const [source, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(source).toBe('mbd');
    expect(records.map((record: { id: string }) => record.id))
      .toEqual(['A:dim-1', 'B:dim-1']);
    expect(harness.diagnostics.set).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'api',
      sourceId: 'A,B',
    }));
  });

  /**
   * 真实后端的图元 id 本身已带 refno 前缀（`24381_145018:isoline:0:...`，见
   * `src/fixtures/mbd-v2/live-isodim-24381-145018.json`），跨 BRAN 天然不冲突。
   * 加前缀必须幂等：已带该 refno 的 id 原样保留，否则会得到
   * `24381_145018:24381_145018:isoline:...`，面板与 `sourceLabel` 里全是重复噪声。
   */
  it('does not double-prefix ids that already carry the refno', async () => {
    const fetchPipeData = vi.fn(async (refno: string) => ({
      ok: true as const,
      data: contractPayload({
        input_refno: refno,
        branch_refno: refno,
        primitives: [{
          ...contractPayload().primitives[0]!,
          id: `${refno}:isoline:0:main:Head--${refno}`,
        }],
      }),
      diagnostics: [],
    }));
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    await harness.sync.sync(harness.target);

    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(records.map((record: { id: string }) => record.id))
      .toEqual(['A:isoline:0:main:Head--A', 'B:isoline:0:main:Head--B']);
    expect(records[0].sourceLabel).toBe('MBD: A:isoline:0:main:Head--A');
  });

  /**
   * 去重分组键在每包里各自编号（安装角度 `ang-1` 与它的方向小字同组），
   * 多包时要和 id 一起加前缀，否则两个 BRAN 的同名组会被当成一组同进同退。
   */
  it('prefixes declutter groups per refno', async () => {
    const fetchPipeData = vi.fn(async (refno: string) => ({
      ok: true as const,
      data: contractPayload({
        input_refno: refno,
        branch_refno: refno,
        primitives: [
          { kind: 'aid_text', id: 'ang-1:dirtext1', text: '-X', position: [0, 0, 0] },
        ],
      }),
      diagnostics: [],
    }));
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    await harness.sync.sync(harness.target);

    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    const layoutOf = (id: string) => records.find((record: { id: string }) => record.id === id).layout;
    for (const refno of ['A', 'B']) {
      expect(layoutOf(`${refno}:ang-1:dirtext1`).declutter)
        .toEqual({ rank: 500, group: `${refno}:ang-1`, movable: true });
    }
  });

  /**
   * 2026-11-02 逐包拒绝：A 包映射失败（重复图元 id）只剔除 A 自己，
   * B 包照常提交；失败原因进逐源诊断与聚合 loadError，并按 refno 弹提示。
   */
  it('rejects only the broken package and still submits the healthy ones', async () => {
    const good = contractPayload().primitives[0]!;
    const fetchPipeData = vi.fn(async (refno: string) => ({
      ok: true as const,
      data: contractPayload({
        input_refno: refno,
        branch_refno: refno,
        primitives: refno === 'A' ? [good, good] : [{ ...good, id: 'dim-b' }],
      }),
      diagnostics: [],
    }));
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    await harness.sync.sync(harness.target);

    expect(harness.target.replaceExternalSource).toHaveBeenCalledTimes(1);
    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(records.map((record: { id: string }) => record.id)).toEqual(['B:dim-b']);

    const diagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)![0];
    expect(diagnostics.sourceId).toBe('A,B');
    expect(diagnostics.loadError).toContain('整包拒绝');
    expect(diagnostics.loadError).toContain('A');
    expect(diagnostics.skipped).toEqual([{
      id: 'dim-1',
      reason: 'Duplicate primitive id within MBD payload',
    }]);
    expect(diagnostics.sources).toHaveLength(2);
    expect(diagnostics.sources[0]).toEqual(expect.objectContaining({
      refno: 'A',
      loadError: expect.stringContaining('整包拒绝'),
    }));
    expect(diagnostics.sources[1]).toEqual(expect.objectContaining({
      refno: 'B',
      loadError: null,
    }));
    expect(harness.emitToast).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error',
      message: expect.stringContaining('整包拒绝'),
    }));
  });

  /**
   * 2026-11-02 并发上限：refno 多于 {@link MBD_FETCH_CONCURRENCY} 时先起
   * CONCURRENCY 个取数，有完成的才补位，不会一次性全部并发出去。
   */
  it('caps concurrent fetches at MBD_FETCH_CONCURRENCY', async () => {
    type FetchResult = Awaited<ReturnType<MbdExternalSyncDeps['fetchPipeData']>>;
    const deferreds: { resolve: (value: FetchResult) => void }[] = [];
    const fetchPipeData = vi.fn(
      () => new Promise<FetchResult>((resolve) => {
        deferreds.push({ resolve });
      }),
    );
    const refnoCount = MBD_FETCH_CONCURRENCY + 2;
    const refnos = Array.from({ length: refnoCount }, (_, index) => `R${index}`);
    const harness = createHarness({
      search: `?mbd_refno=${refnos.join(',')}`,
      fetchPipeData,
    });

    const pending = harness.sync.sync(harness.target);
    // worker 池同步起第一批：正好 CONCURRENCY 个在途，多一个都不发。
    expect(fetchPipeData).toHaveBeenCalledTimes(MBD_FETCH_CONCURRENCY);

    deferreds[0]!.resolve({ ok: true, data: contractPayload(), diagnostics: [] });
    await vi.waitFor(() => {
      expect(fetchPipeData).toHaveBeenCalledTimes(MBD_FETCH_CONCURRENCY + 1);
    });

    // 逐个放行剩下的包，每轮都要等新的 deferred 出现。不能写成 `for (const d of
    // deferreds) d.resolve(...)`：resolve 只是排微任务，worker 补位要等这个同步
    // 循环退出后才发生，于是循环遍历的是「补齐之前」那份快照，末尾几个包永远不
    // 启动，`await pending` 挂死（超时 20s）。
    let resolved = 1;
    while (resolved < refnoCount) {
      await vi.waitFor(() => {
        expect(deferreds.length).toBeGreaterThan(resolved);
      });
      deferreds[resolved]!.resolve({ ok: true, data: contractPayload(), diagnostics: [] });
      resolved += 1;
    }
    await pending;
    expect(fetchPipeData).toHaveBeenCalledTimes(refnoCount);
    // 多包同 id（各包都叫 dim-1）靠 refno 前缀区分，合并不抛错。
    expect(harness.target.replaceExternalSource).toHaveBeenCalledTimes(1);
    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(records).toHaveLength(refnoCount);
  });

  /** `mbd_refno` 值全空（解析成 `[]`）与参数缺失同路：整槽清空 + 清诊断。 */
  it('clears the source when mbd_refno parses to an empty list', async () => {
    const harness = createHarness({ search: '?mbd_refno=,,' });

    await harness.sync.sync(harness.target);

    expect(harness.fetchPipeData).not.toHaveBeenCalled();
    expect(harness.target.replaceExternalSource).toHaveBeenCalledWith('mbd', []);
    expect(harness.diagnostics.clear).toHaveBeenCalledTimes(1);
    expect(harness.diagnostics.set).not.toHaveBeenCalled();
  });

  /**
   * 2026-11-02 聚合诊断：顶层字段是「所有源的聚合视图」——`sourceId` 逗号
   * 拼接、`issues`/`skipped`/`notes`/`isolines` 各源拼接、`layoutMode` 与
   * `sourceVersion` 取第一个非空；逐源明细进 `sources`，多源 notes 带
   * `refno：` 前缀归因。
   */
  it('aggregates per-source diagnostics into the snapshot fields', async () => {
    const version = {
      dbnum: 24381,
      sesno: 145,
      databases: [{ dbnum: 24381, sesno: 145, db_type: 'DESI' }],
    };
    const fetchPipeData = vi.fn(async (refno: string) => ({
      ok: true as const,
      data: contractPayload({
        input_refno: refno,
        branch_refno: refno,
        meta: refno === 'A'
          ? {
            geometry_space: 'source_mm' as const,
            source_to_design: IDENTITY,
            notes: ['note-a'],
            source_version: version,
            isolines: [{ index: 0, members: ['24381_145018'], cheight_mm: 25, od_mm: 114.3 }],
          }
          : {
            geometry_space: 'source_mm' as const,
            source_to_design: IDENTITY,
            notes: [],
            layout_mode: 'linear_mvp',
          },
        issues: [{
          id: `issue-${refno}`,
          severity: 'warning' as const,
          category: 'data' as const,
          message: `${refno} warning`,
        }],
      }),
      diagnostics: refno === 'B'
        ? [{ id: 'future-1', reason: '还不认识的图元 kind：future_dim' }]
        : [],
    }));
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    await harness.sync.sync(harness.target);

    const diagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>)
      .mock.calls.at(-1)![0];
    expect(diagnostics.sourceId).toBe('A,B');
    expect(diagnostics.issues.map((issue: { id: string }) => issue.id))
      .toEqual(['issue-A', 'issue-B']);
    expect(diagnostics.skipped).toEqual([
      { id: 'future-1', reason: '还不认识的图元 kind：future_dim' },
    ]);
    expect(diagnostics.layoutMode).toBe('linear_mvp');
    expect(diagnostics.sourceVersion).toEqual(version);
    expect(diagnostics.isolines).toEqual([
      { index: 0, members: ['24381_145018'], cheight_mm: 25, od_mm: 114.3 },
    ]);
    expect(diagnostics.loadError).toBeUndefined();
    // 多源时逐源 notes 带 refno 前缀（A 的 meta.note、B 的契约层跳过提示）。
    expect(diagnostics.notes).toEqual(expect.arrayContaining([
      'A：note-a',
      expect.stringContaining('B：契约层跳过 1 个图元'),
    ]));
    expect(diagnostics.sources).toEqual([
      expect.objectContaining({ refno: 'A', loadError: null }),
      expect.objectContaining({ refno: 'B', loadError: null }),
    ]);
  });

  /**
   * 2026-11-02 失败提示按 refno 去重：A、B 各失败各的，互不把对方的去重
   * 记忆顶掉——单条记忆时第二次 sync 会漏报 B、或重复弹 A。
   */
  it('dedupes failure toasts per refno instead of sharing one slot', async () => {
    const fetchPipeData = vi.fn(async (refno: string) => {
      throw new Error(`boom-${refno}`);
    });
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    await harness.sync.sync(harness.target);
    await harness.sync.sync(harness.target);

    // A、B 各弹一次；第二轮同样的原因各自去重。
    expect(harness.emitToast).toHaveBeenCalledTimes(2);
    expect(harness.emitToast).toHaveBeenCalledWith({
      message: 'MBD 标注装载失败：boom-A',
      level: 'error',
    });
    expect(harness.emitToast).toHaveBeenCalledWith({
      message: 'MBD 标注装载失败：boom-B',
      level: 'error',
    });
    // 去重只作用于弹窗：每轮诊断照旧写入。
    expect(harness.diagnostics.set).toHaveBeenCalledTimes(2);
  });

  /**
   * 2026-11-02 多包竞态：第一批在途时被新 sync 顶替，老结果整体放弃，
   * 不提交半批；新 sync 正常合并。
   */
  it('discards the whole batch when a newer multi-refno sync starts', async () => {
    type FetchResult = Awaited<ReturnType<MbdExternalSyncDeps['fetchPipeData']>>;
    const deferreds: { resolve: (value: FetchResult) => void }[] = [];
    const fetchPipeData = vi.fn(
      () => new Promise<FetchResult>((resolve) => {
        deferreds.push({ resolve });
      }),
    );
    const harness = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });

    const first = harness.sync.sync(harness.target);
    const second = harness.sync.sync(harness.target);
    // 新 sync 又占满并发位：两批各两个在途。
    expect(fetchPipeData).toHaveBeenCalledTimes(4);
    for (const deferred of deferreds) {
      deferred.resolve({ ok: true, data: contractPayload(), diagnostics: [] });
    }
    await Promise.all([first, second]);

    // 只有新 sync 提交：A:dim-1 + B:dim-1 一批，不是两批叠出来的四条。
    expect(harness.target.replaceExternalSource).toHaveBeenCalledTimes(1);
    const [, records] = (harness.target.replaceExternalSource as ReturnType<typeof vi.fn>)
      .mock.calls[0]!;
    expect(records.map((record: { id: string }) => record.id))
      .toEqual(['A:dim-1', 'B:dim-1']);
  });

  /**
   * 2026-11-11 全量联调：7059 个归属对象里 261 个回 200 却一个图元都没有。取数成功、没有失败提示、
   * 面板只写「显示 0 条」——现场分不清是没装上、标注在画面外，还是这个对象本来就没有可标的内容。
   */
  it('tells an empty package apart from a blank viewport: one warning toast and a note', async () => {
    const harness = createHarness({
      search: '?mbd_refno=24381_37090',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload({ primitives: [] }),
        diagnostics: [],
      })),
    });

    await harness.sync.sync(harness.target);
    await harness.sync.sync(harness.target);

    // 同一句只弹一次（popstate 很频繁）。
    expect(harness.emitToast).toHaveBeenCalledTimes(1);
    expect(harness.emitToast).toHaveBeenCalledWith({
      message: 'MBD 标注：24381_37090 没有可显示的标注（后端返回 0 个图元），后端没有给出原因',
      level: 'warning',
    });
    // 空包不是失败：照常提交（清空）、不写 loadError，面板上多一句说明。
    expect(harness.target.replaceExternalSource).toHaveBeenLastCalledWith('mbd', []);
    const diagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(diagnostics.loadError).toBeUndefined();
    expect(diagnostics.notes).toEqual(['本对象没有可显示的标注：后端返回 0 个图元，也没有给出原因']);
    // 票 134：「这一包是空包」要带进逐包快照——尺寸面板据它在标题下写「为什么没有标注」。
    expect(diagnostics.sources[0]).toHaveProperty('empty', true);
  });

  it('points an empty package with issues at the dimension panel and keeps the error toast last', async () => {
    const harness = createHarness({
      search: '?mbd_refno=17496_106456',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload({
          primitives: [],
          issues: [{
            id: 'issue-1',
            severity: 'error' as const,
            category: 'data' as const,
            message: 'GWALL needs at least two non-horizontal faces',
          }],
        }),
        diagnostics: [],
      })),
    });

    await harness.sync.sync(harness.target);

    // 提示条只有一个槽位，后发的盖掉先发的：error 诊断那句必须排在空包那句后面。
    // 票 134 之后原因就写在面板标题下：提示条指到尺寸面板，不再叫人去翻缺省收起的诊断区。
    expect(harness.emitToast.mock.calls.map(([payload]) => payload)).toEqual([
      { message: 'MBD 标注：17496_106456 没有可显示的标注（后端返回 0 个图元），原因见尺寸面板', level: 'warning' },
      { message: 'MBD 标注存在 1 条 error 诊断，详见尺寸面板', level: 'error' },
    ]);
    const diagnostics = (harness.diagnostics.set as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(diagnostics.notes).toEqual(['本对象没有可显示的标注：后端返回 0 个图元，原因见上面的诊断']);
  });

  it('sums empty packages up in one toast per sync, re-arms when the set changes and leaves the rest alone', async () => {
    const emptyRefnos = new Set(['B', 'C', 'D', 'E']);
    const fetchPipeData = vi.fn(async (refno: string) => ({
      ok: true as const,
      data: contractPayload(emptyRefnos.has(refno) ? { primitives: [] } : {}),
      diagnostics: [],
    }));
    let search = '?mbd_refno=A,B,C,D,E';
    const diagnostics = createDiagnostics();
    const emitToast = vi.fn();
    const sync = createMbdExternalSync({ fetchPipeData, diagnostics, getSearch: () => search, emitToast });
    const target = { replaceExternalSource: vi.fn() };

    await sync.sync(target);
    expect(emitToast).toHaveBeenCalledTimes(1);
    expect(emitToast).toHaveBeenLastCalledWith({
      message: 'MBD 标注：4 个对象没有可显示的标注（B、C、D 等），详见尺寸面板',
      level: 'warning',
    });
    // 有图元的那一包照常提交。
    expect(target.replaceExternalSource.mock.calls[0]![1].map((record: { id: string }) => record.id))
      .toEqual(['A:dim-1']);
    // 逐包快照里写明各包是不是空包（票 134）：按负载判，有图元的那一包是 false。
    expect((diagnostics.set as ReturnType<typeof vi.fn>).mock.calls[0]![0].sources
      .map((entry: { refno: string; empty?: boolean }) => [entry.refno, entry.empty]))
      .toEqual([['A', false], ['B', true], ['C', true], ['D', true], ['E', true]]);

    // 换了一组：重新提示。
    search = '?mbd_refno=A,B';
    await sync.sync(target);
    expect(emitToast).toHaveBeenCalledTimes(2);
    expect(emitToast).toHaveBeenLastCalledWith({
      message: 'MBD 标注：B 没有可显示的标注（后端返回 0 个图元），后端没有给出原因',
      level: 'warning',
    });

    // 没有空包了：不提示，并且复位——同一个空包再回来还要看得见。
    search = '?mbd_refno=A';
    await sync.sync(target);
    expect(emitToast).toHaveBeenCalledTimes(2);
    search = '?mbd_refno=A,B';
    await sync.sync(target);
    expect(emitToast).toHaveBeenCalledTimes(3);
  });

  it('does not call a package empty when a debug filter or a failure left it without records', async () => {
    // `mbd_kinds` 把记录滤光：负载里有图元，不是空包。
    const filtered = createHarness({ search: '?mbd_refno=A&mbd_kinds=weld_mark' });
    const registry = new ExternalDimensionRegistry();
    await filtered.sync.sync({ externalRegistry: registry, replaceExternalSource: registry.replaceSource.bind(registry) });
    expect(registry.snapshot.records).toHaveLength(1);
    expect(registry.snapshot.visibleRecords).toEqual([]);
    expect(filtered.emitToast).not.toHaveBeenCalled();

    // 取数失败：只有失败那一句。
    const failed = createHarness({
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => ({ ok: false as const, error: 'MBD V2 payload has invalid meta' })),
    });
    await failed.sync.sync(failed.target);
    expect(failed.emitToast.mock.calls.map(([payload]) => payload)).toEqual([
      { message: 'MBD 标注装载失败：A — MBD V2 payload has invalid meta', level: 'error' },
    ]);
  });

  describe('#136 object batch limit (MBD_INITIAL_OBJECT_LIMIT = 32)', () => {
    it('parses ?mbd_limit with positive integer, all, and safe fallback to 32', () => {
      expect(MBD_INITIAL_OBJECT_LIMIT).toBe(32);
      expect(MBD_INITIAL_BRAN_LIMIT).toBe(32);
      expect(parseMbdObjectLimit(null)).toBe(32);
      expect(parseMbdObjectLimit('')).toBe(32);
      expect(parseMbdObjectLimit('0')).toBe(32);
      expect(parseMbdObjectLimit('-5')).toBe(32);
      expect(parseMbdObjectLimit('3.5')).toBe(32);
      expect(parseMbdObjectLimit('bogus')).toBe(32);
      expect(parseMbdObjectLimit('64')).toBe(64);
      expect(parseMbdObjectLimit('all')).toBe(Number.POSITIVE_INFINITY);
      expect(parseMbdObjectLimit('  ALL ')).toBe(Number.POSITIVE_INFINITY);
    });

    it('caps 310 mixed objects (BRAN + FLOOR + EQUI) at 32 initially, expands via mbd_limit=64 / all, and keeps record ids stable', async () => {
      const refnos = Array.from({ length: 310 }, (_, idx) => {
        if (idx === 0) return '17496_108516'; // FLOOR
        if (idx === 1) return '24381_200001'; // EQUI
        return `24381_${140000 + idx}`; // BRAN
      });
      let currentSearch = `?mbd_refno=${refnos.join(',')}`;
      const requestedCalls: string[] = [];
      const diagnostics = createDiagnostics();
      const emitToast = vi.fn();
      const fetchPipeData: MbdExternalSyncDeps['fetchPipeData'] = vi.fn(async refno => {
        requestedCalls.push(refno);
        return {
          ok: true as const,
          data: contractPayload({
            input_refno: refno,
            branch_refno: refno,
            annotation_type: refno === '17496_108516' ? 'arch' : 'em4_pipe',
          }),
          diagnostics: [],
        };
      });
      const sync = createMbdExternalSync({
        fetchPipeData,
        diagnostics,
        getSearch: () => currentSearch,
        emitToast,
      });
      const target = { replaceExternalSource: vi.fn() };

      // 1) 缺省上限 32：只拉前 32 个，剩余 278 个进入 deferredRefnos
      await sync.sync(target);
      expect(requestedCalls).toEqual(refnos.slice(0, 32));
      const initialRecords = target.replaceExternalSource.mock.calls.at(-1)?.[1] as readonly { id: string }[];
      expect(initialRecords).toHaveLength(32);
      const initialIds = initialRecords.map(r => r.id);
      expect(initialIds[0]).toBe('17496_108516:dim-1');
      const snap32 = (diagnostics.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
      expect(snap32.sources).toHaveLength(32);
      expect(snap32.deferredRefnos).toEqual(refnos.slice(32));

      // 2) ?mbd_limit=1（极端小上限）：多对象列表下首条 id 依然带前缀，与 32 / 64 / all 完全一致
      requestedCalls.length = 0;
      currentSearch = `?mbd_refno=${refnos.join(',')}&mbd_limit=1`;
      await sync.sync(target);
      const oneRecords = target.replaceExternalSource.mock.calls.at(-1)?.[1] as readonly { id: string }[];
      expect(oneRecords.map(r => r.id)).toEqual([initialIds[0]]);

      // 3) 再加载 → ?mbd_limit=64：只拉尚未请求的 32 个，最初的 32 个记录 id 原封不动
      requestedCalls.length = 0;
      currentSearch = `?mbd_refno=${refnos.join(',')}&mbd_limit=64`;
      await sync.sync(target);
      expect(requestedCalls).toEqual(refnos.slice(32, 64));
      const records64 = target.replaceExternalSource.mock.calls.at(-1)?.[1] as readonly { id: string }[];
      expect(records64).toHaveLength(64);
      expect(records64.slice(0, 32).map(r => r.id)).toEqual(initialIds);
      const snap64 = (diagnostics.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
      expect(snap64.deferredRefnos).toHaveLength(310 - 64);

      // 4) 全部加载 → ?mbd_limit=all：310 个全部装入，deferredRefnos 清空，前 32 个记录 id 原封不动
      requestedCalls.length = 0;
      currentSearch = `?mbd_refno=${refnos.join(',')}&mbd_limit=all`;
      await sync.sync(target);
      expect(requestedCalls).toEqual(refnos.slice(64));
      const recordsAll = target.replaceExternalSource.mock.calls.at(-1)?.[1] as readonly { id: string }[];
      expect(recordsAll).toHaveLength(310);
      expect(recordsAll.slice(0, 32).map(r => r.id)).toEqual(initialIds);
      const snapAll = (diagnostics.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
      expect(snapAll.deferredRefnos).toEqual([]);
    });
  });

  describe('#142 latestRefresh incremental sync (GETWORK)', () => {
    it('refetches only affected objects to their new coordinates/session and skips unaffected cached objects', async () => {
      let pipeSesno = 41;
      let pipeOffsetX = 0;
      const calls: string[] = [];
      const fetchPipeData: MbdExternalSyncDeps['fetchPipeData'] = vi.fn(async refno => {
        calls.push(refno);
        if (refno === '24381_145018') {
          return {
            ok: true as const,
            diagnostics: [],
            data: contractPayload({
              input_refno: refno,
              branch_refno: refno,
              primitives: [{
                kind: 'linear_dim',
                id: `${refno}:dim-1`,
                start: [pipeOffsetX, 0, 0],
                end: [pipeOffsetX + 1000, 0, 0],
                text: '1000',
                extension_lines: [
                  { from: [pipeOffsetX, 0, 0], to: [pipeOffsetX, 100, 0] },
                  { from: [pipeOffsetX + 1000, 0, 0], to: [pipeOffsetX + 1000, 100, 0] },
                ],
                arrow_lines: [
                  { from: [pipeOffsetX, 0, 0], to: [pipeOffsetX + 20, 10, 0] },
                  { from: [pipeOffsetX + 1000, 0, 0], to: [pipeOffsetX + 980, 10, 0] },
                ],
                label_anchor: [pipeOffsetX + 500, 100, 0],
              }],
              meta: {
                geometry_space: 'source_mm',
                source_to_design: IDENTITY,
                source_version: {
                  dbnum: 7997,
                  sesno: pipeSesno,
                  databases: [{ dbnum: 7997, sesno: pipeSesno, db_type: 'DESI' }],
                },
                notes: [],
              },
            }),
          };
        }
        return {
          ok: true as const,
          diagnostics: [],
          data: contractPayload({
            input_refno: refno,
            branch_refno: refno,
            meta: {
              geometry_space: 'source_mm',
              source_to_design: IDENTITY,
              source_version: {
                dbnum: 8001,
                sesno: 12,
                databases: [{ dbnum: 8001, sesno: 12, db_type: 'DESI' }],
              },
              notes: [],
            },
          }),
        };
      });

      const harness = createHarness({
        search: '?mbd_refno=24381_145018,17496_106465',
        fetchPipeData,
      });

      // 初次装载：两个对象都取一次
      await harness.sync.sync(harness.target);
      expect(calls).toEqual(['24381_145018', '17496_106465']);

      // 管子挪位（X 平移 +2000）、会话推进到 42，而 17496_106465 未受影响
      calls.length = 0;
      pipeSesno = 42;
      pipeOffsetX = 2000;
      await harness.sync.sync(harness.target, {
        latestRefresh: {
          affectedRefnos: ['24381/145018'],
          modelSessionsByDbnum: { 7997: 42, 8001: 10 },
        },
      });

      // 只重取了受影响的 24381_145018，17496_106465 复用缓存零请求
      expect(calls).toEqual(['24381_145018']);
      const updatedRecords = harness.target.replaceExternalSource.mock.calls.at(-1)?.[1] as readonly any[];
      expect(updatedRecords).toHaveLength(2);
      const movedPipe = updatedRecords.find(r => r.id === '24381_145018:dim-1');
      expect(movedPipe.layout.labelAnchor[0]).toBe(2500);
      const snap = (harness.diagnostics.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
      expect(snap.sourceVersion.sesno).toBe(42);
      expect(snap.modelSessionsByDbnum).toEqual({ 7997: 42, 8001: 10 });

      // 仅传 fileLatestSessionsByDbnum（首轮取最新实际传参）：7997 已是 42、8001 已是 12 → 两个都不重取！
      calls.length = 0;
      await harness.sync.sync(harness.target, {
        latestRefresh: {
          fileLatestSessionsByDbnum: { 7997: 42, 8001: 12 },
          modelSessionsByDbnum: { 7997: 42, 8001: 10 },
        },
      });
      expect(calls).toEqual([]);

      // 7997 的库文件推进到 43 而 8001 仍在 12 → 自动只重取 24381_145018！
      pipeSesno = 43;
      await harness.sync.sync(harness.target, {
        latestRefresh: {
          fileLatestSessionsByDbnum: { 7997: 43, 8001: 12 },
          modelSessionsByDbnum: { 7997: 43, 8001: 10 },
        },
      });
      expect(calls).toEqual(['24381_145018']);
    });

    it('withdraws annotations and marks deleted (without loadError or error toast) when a loaded equipment disappears on latestRefresh', async () => {
      let equiDeleted = false;
      const fetchPipeData: MbdExternalSyncDeps['fetchPipeData'] = vi.fn(async refno => {
        if (refno === '24381_200001' && equiDeleted) {
          return {
            ok: false as const,
            notFound: true,
            error: 'refno 24381/200001 在所钉会话里不存在',
          };
        }
        return {
          ok: true as const,
          diagnostics: [],
          data: contractPayload({ input_refno: refno, branch_refno: refno }),
        };
      });

      const harness = createHarness({
        search: '?mbd_refno=24381_145018,24381_200001',
        fetchPipeData,
      });

      await harness.sync.sync(harness.target);
      expect(harness.target.replaceExternalSource.mock.calls.at(-1)?.[1]).toHaveLength(2);

      // 设备在最新会话中被删：点「取最新」后撤下设备标注，写明「对象已删除」，不报装载失败
      equiDeleted = true;
      await harness.sync.sync(harness.target, {
        latestRefresh: { affectedRefnos: ['24381_200001'] },
      });

      const remaining = harness.target.replaceExternalSource.mock.calls.at(-1)?.[1] as readonly { id: string }[];
      expect(remaining.map(r => r.id)).toEqual(['24381_145018:dim-1']);
      expect(harness.emitToast).not.toHaveBeenCalled();
      const snap = (harness.diagnostics.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
      expect(snap.loadError).toBeUndefined();
      const equiSource = snap.sources.find((s: { refno: string }) => s.refno === '24381_200001');
      expect(equiSource.deleted).toBe(true);
      expect(equiSource.loadError).toBeNull();
      expect(equiSource.notes.join('；')).toContain('对象已删除');
    });
  });

  it('aborts in-flight fetch signals on invalidate() and superseding sync() without error toast', async () => {
    const signals: AbortSignal[] = [];
    const fetchPipeData = vi.fn((_refno: string, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return new Promise<MbdV2ParseResult>((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });
    const harness = createHarness({
      search: '?mbd_refno=A,B',
      fetchPipeData,
    });

    const first = harness.sync.sync(harness.target);
    await Promise.resolve();
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every(s => !s.aborted)).toBe(true);

    harness.sync.invalidate();
    await first;

    expect(signals.every(s => s.aborted)).toBe(true);
    expect(harness.target.replaceExternalSource).not.toHaveBeenCalled();
    expect(harness.emitToast).not.toHaveBeenCalled();
  });

  it('deduplicates records when two child refnos resolve to the same subject.refno', async () => {
    const fetchPipeData = vi.fn(async (refno: string): Promise<MbdV2ParseResult> => ({
      ok: true,
      diagnostics: [],
      data: contractPayload({
        input_refno: refno,
        branch_refno: '24381_100',
        annotation_type: 'em4_equi',
        subject: { refno: '24381_100', noun: 'EQUI' },
      }),
    }));
    const harness = createHarness({
      search: '?mbd_refno=24381_101,24381_102',
      fetchPipeData,
    });

    await harness.sync.sync(harness.target);

    const [, records] = harness.target.replaceExternalSource.mock.calls[0] as [
      string,
      readonly { id: string }[],
    ];
    expect(records.map(r => r.id)).toEqual(['24381_100:dim-1']);
    const snap = (harness.diagnostics.set as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(snap.sources[0].deduplicatedInto).toBeUndefined();
    expect(snap.sources[1].deduplicatedInto).toBe('24381_100');
    expect(snap.sources[1].empty).toBe(false);
    expect(snap.sources[1].notes.join('；')).toContain('已归并至归属对象 24381_100');
    expect(harness.emitToast).not.toHaveBeenCalled();
  });

  it('counts issues, dropped primitives and skips once per subject while retaining every input', async () => {
    const harness = createHarness({
      search: '?mbd_refno=3_11,3_12,3_21,3_31&mbd_limit=3&mbd_partial=1',
      fetchPipeData: async refno => ({
        ok: true, diagnostics: [{ id: 'other', reason: '未知图元' }],
        data: contractPayload({
          input_refno: refno,
          subject: { refno: refno === '3_11' ? '=3/10' : refno === '3_12' ? '3_10' : '3_20', noun: 'BRAN' },
          meta: { geometry_space: 'design_m', notes: ['note'],
            isolines: [{ index: 0, members: [refno], od_mm: 60.3, cheight_mm: 10 }] },
          issues: [{ id: 'issue', severity: 'error', category: 'data', message: '样本', rule_id: 'contract.invalid_primitive' }],
        }),
      }),
    });
    await harness.sync.sync(harness.target);
    const snap = vi.mocked(harness.diagnostics.set).mock.calls[0]![0];
    expect(snap.sources?.map(s => s.refno)).toEqual(['3_11', '3_12', '3_21']);
    expect(snap.sources?.[1]?.deduplicatedInto).toBe('3_10');
    expect(snap.deferredRefnos).toEqual(['3_31']);
    expect(snap.issues).toHaveLength(2);
    expect(snap.skipped).toHaveLength(2);
    expect(snap.isolines).toHaveLength(2);
    expect(snap.notes?.filter(note => note.endsWith('note'))).toHaveLength(2);
    expect(harness.emitToast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: expect.stringContaining('2 条 error'),
    }));
  });

  it('reports an entirely skipped payload as degraded without telling the user it was empty', async () => {
    const harness = createHarness({
      search: '?mbd_refno=A&mbd_partial=1',
      fetchPipeData: async () => ({
        ok: true, diagnostics: [{ id: 'future', reason: '未知图元' }],
        data: contractPayload({ primitives: [] }),
      }),
    });
    await harness.sync.sync(harness.target);
    const snap = vi.mocked(harness.diagnostics.set).mock.calls[0]![0];
    expect(snap.sources?.[0]?.empty).toBe(false);
    expect(snap.skipped).toHaveLength(1);
    expect(harness.emitToast).not.toHaveBeenCalled();
  });

  it('uses fetchObjectsData batch channel when provided for multi-refno sync', async () => {
    const fetchPipeData = vi.fn();
    const fetchObjectsData = vi.fn(async (refnos: readonly string[]) => ({
      results: refnos.map(refno => ({
        ok: true as const,
        diagnostics: [],
        data: contractPayload({
          input_refno: refno,
          branch_refno: refno,
          subject: { refno, noun: 'BRAN' },
        }),
      })),
    }));
    const diagnostics = {
      snapshot: { value: {} },
      set: vi.fn(),
      clear: vi.fn(),
    } as unknown as MbdDiagnosticsStore;
    const target = { replaceExternalSource: vi.fn() };
    const sync = createMbdExternalSync({
      fetchPipeData,
      fetchObjectsData,
      diagnostics,
      getSearch: () => '?mbd_refno=A,B',
      emitToast: vi.fn(),
    });

    await sync.sync(target);

    expect(fetchPipeData).not.toHaveBeenCalled();
    expect(fetchObjectsData).toHaveBeenCalledTimes(1);
    const [, records] = target.replaceExternalSource.mock.calls[0] as [
      string,
      readonly { id: string }[],
    ];
    expect(records.map(r => r.id)).toEqual(['A:dim-1', 'B:dim-1']);
  });
});

describe('自动识别管线', () => {
  const pipe = { ok: false as const, error: '请选择支管', pipeContainerRefno: '2/2' };
  const success = (refno: string) => ({
    ok: true as const, diagnostics: [], data: contractPayload({ input_refno: refno, branch_refno: refno }),
  });

  it('整批识别后按新清单同步，不误报容器失败，不重复下载未变的同屏支管', async () => {
    let ids = ['1_1', '2_2'];
    const discoverPipes = vi.fn(() => { ids = ['1_1', '2_3', '2_4']; return true; });
    const fetchObjectsData = vi.fn(async (keys: readonly string[]) => ({
      results: keys.map(key => key === '2_2' ? pipe : success(key)),
    }));
    const diagnostics = createDiagnostics();
    const emitToast = vi.fn();
    const sync = createMbdExternalSync({
      getModelRefnos: () => ids, discoverPipes, fetchObjectsData, fetchPipeData: vi.fn(),
      diagnostics, emitToast, getSearch: () => '?show_refno=1_1,2_2',
    });
    const target = { replaceExternalSource: vi.fn() };
    await sync.sync(target);
    expect(discoverPipes).toHaveBeenCalledWith(['2_2']);
    expect(emitToast).not.toHaveBeenCalled();
    expect(target.replaceExternalSource).not.toHaveBeenCalled();
    await sync.sync(target, { modelVisibilityChanged: true });
    expect(fetchObjectsData.mock.calls[1]![0]).toEqual(['2_3', '2_4']);
    expect(target.replaceExternalSource.mock.calls[0]![1].map((r: { id: string }) => r.id))
      .toEqual(['1_1:dim-1', '2_3:dim-1', '2_4:dim-1']);
    await sync.sync(target);
    expect(fetchObjectsData.mock.calls[2]![0]).toEqual(ids);
  });

  it.each(['?mbd_refno=2/2', '?show_refno=2_1'])('保留手动或编号不符的真实失败 %s', async search => {
    const discoverPipes = vi.fn(() => true);
    const emitToast = vi.fn();
    const sync = createMbdExternalSync({
      discoverPipes, getSearch: () => search, diagnostics: createDiagnostics(),
      fetchPipeData: async () => pipe, emitToast,
    });
    await sync.sync({ replaceExternalSource: vi.fn() });
    expect(discoverPipes).not.toHaveBeenCalled();
    expect(emitToast).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('取消后的 422 不启动支管查询', async () => {
    const discoverPipes = vi.fn(() => true);
    const emitToast = vi.fn();
    const sync = createMbdExternalSync({
      discoverPipes, getSearch: () => '?show_refno=2/2', diagnostics: createDiagnostics(),
      fetchPipeData: async () => pipe, emitToast,
    });
    const loading = sync.sync({ replaceExternalSource: vi.fn() });
    sync.invalidate();
    await loading;
    expect(discoverPipes).not.toHaveBeenCalled();
    expect(emitToast).not.toHaveBeenCalled();
  });

  it('自动跟随的单支和整管线允许超时重试，手动列表仍按原时限读取', async () => {
    let search = '?show_refno=1_1';
    const fetchPipeData = vi.fn(async (key: string) => success(key));
    const fetchObjectsData = vi.fn(async (keys: readonly string[]) => ({ results: keys.map(success) }));
    const sync = createMbdExternalSync({
      getSearch: () => search, fetchPipeData, fetchObjectsData, diagnostics: createDiagnostics(), emitToast: vi.fn(),
    });
    const target = { replaceExternalSource: vi.fn() };
    await sync.sync(target);
    expect(fetchPipeData).toHaveBeenCalledWith('1_1', expect.objectContaining({ retryOnTimeout: true }));
    search = '?show_refno=1_1,1_2';
    await sync.sync(target);
    expect(fetchObjectsData).toHaveBeenCalledWith(['1_1', '1_2'], expect.objectContaining({ retryOnTimeout: true }));
    search = '?mbd_refno=1_1,1_2';
    await sync.sync(target);
    expect(fetchObjectsData).toHaveBeenLastCalledWith(['1_1', '1_2'], expect.not.objectContaining({ retryOnTimeout: true }));
  });

  it('自动跟随整管线不截在第 32 条，手动上限仍然有效', async () => {
    const ids = Array.from({ length: 103 }, (_, i) => '4_' + (i + 1));
    let search = '?show_refno=4_0';
    const fetchObjectsData = vi.fn(async (keys: readonly string[]) => ({ results: keys.map(success) }));
    const diagnostics = createDiagnostics();
    const sync = createMbdExternalSync({
      getModelRefnos: () => ids, getSearch: () => search, fetchObjectsData,
      fetchPipeData: vi.fn(), diagnostics, emitToast: vi.fn(),
    });
    const target = { replaceExternalSource: vi.fn() };
    await sync.sync(target);
    expect(fetchObjectsData.mock.calls[0]![0]).toEqual(ids);
    expect(target.replaceExternalSource.mock.calls[0]![1]).toHaveLength(103);
    expect(diagnostics.set).toHaveBeenLastCalledWith(expect.objectContaining({ deferredRefnos: [] }));
    search += '&mbd_limit=9';
    await sync.sync(target);
    expect(fetchObjectsData.mock.calls[1]![0]).toEqual(ids.slice(0, 9));
    expect(diagnostics.set).toHaveBeenLastCalledWith(expect.objectContaining({ deferredRefnos: ids.slice(9) }));
  });
});

describe('分类往返保留完整标注和逐条偏好', () => {
  it('只改类别时保留同一归属的手动隐藏，不再取包', async () => {
    const data = contractPayload();
    const state = {
      search: '?mbd_refno=A',
      fetchPipeData: vi.fn(async () => ({
        ok: true as const,
        data: contractPayload({ primitives: [data.primitives[0]!, { ...data.primitives[0]!, id: 'dim-2' }] }),
        diagnostics: [],
      })),
    };
    const harness = createHarness(state);
    const registry = new ExternalDimensionRegistry();
    const target = { externalRegistry: registry, replaceExternalSource: registry.replaceSource.bind(registry) };
    await harness.sync.sync(target);
    const ids = () => registry.snapshot.visibleRecords.map(r => r.id);
    expect(ids()).toEqual(['dim-1', 'dim-2']);
    registry.setHidden('dim-1', true);
    state.search += '&mbd_kinds=label';
    await harness.sync.sync(target);
    expect(ids()).toEqual([]);
    expect(registry.snapshot.records).toHaveLength(2);
    state.search = '?mbd_refno=A';
    await harness.sync.sync(target);
    expect(ids()).toEqual(['dim-2']);
    expect(state.fetchPipeData).toHaveBeenCalledTimes(1);
  });
});

it('在途包沿用最后的分类，切换筛选不取消或重取', async () => {
  let finish!: (value: MbdV2ParseResult) => void;
  const state = { search: '?mbd_refno=A', fetchPipeData: vi.fn(() => new Promise<MbdV2ParseResult>(r => { finish = r; })) };
  const harness = createHarness(state);
  const registry = new ExternalDimensionRegistry();
  const target = { externalRegistry: registry, replaceExternalSource: registry.replaceSource.bind(registry) };
  const first = harness.sync.sync(target);
  state.search = '?mbd_refno=A&mbd_kinds=slope_mark';
  const second = harness.sync.sync(target);
  state.search = '?mbd_refno=A&mbd_kinds=label';
  const third = harness.sync.sync(target);
  expect(state.fetchPipeData).toHaveBeenCalledTimes(1);
  finish({ ok: true, data: contractPayload({ primitives: [
    contractPayload().primitives[0]!, { id: 'tag', kind: 'label', position: [1, 2, 3], text: '管道' },
  ] }), diagnostics: [] });
  await Promise.all([first, second, third]);
  expect(registry.snapshot.records).toHaveLength(2);
  expect(registry.snapshot.visibleRecords.map(r => r.id)).toEqual(['tag']);
  expect(harness.diagnostics.set).toHaveBeenLastCalledWith(expect.objectContaining({
    notes: [expect.stringContaining('mbd_kinds=label')],
  }));
});

describe('分级显示只重排已校验标注包', () => {
  it('离线开关二十次只读取一次，保留记录身份，主动刷新仍重读', async () => {
    const state = { search: '?mbd_refno=A', fetchPipeData: vi.fn()
      .mockResolvedValueOnce({ ok: true, data: contractPayload(), diagnostics: [] })
      .mockRejectedValue(new Error('offline')) };
    const h = createHarness(state);
    await h.sync.sync(h.target);
    for (let i = 0; i < 20; i++) {
      state.search = '?mbd_refno=A' + (i % 2 ? '' : '&mbd_lod=0');
      await h.sync.sync(h.target, { locationChanged: true });
      const records = h.target.replaceExternalSource.mock.calls.at(-1)![1];
      expect(records).toHaveLength(1);
      expect(records[0].id).toBe('dim-1');
      expect(!!records[0].layout.lod).toBe(i % 2 !== 0);
    }
    expect(state.fetchPipeData).toHaveBeenCalledTimes(1);
    await h.sync.sync(h.target);
    expect(state.fetchPipeData).toHaveBeenCalledTimes(2);
  });

  it('请求尚未完成时按最后一次选择显示，改变契约条件或输入对象才重取', async () => {
    let send!: (v: MbdV2ParseResult) => void;
    const result = { ok: true as const, data: contractPayload(), diagnostics: [] };
    const state = { search: '?mbd_refno=A', fetchPipeData: vi.fn()
      .mockImplementationOnce(() => new Promise<MbdV2ParseResult>(resolve => { send = resolve; }))
      .mockResolvedValue(result) };
    const h = createHarness(state);
    const first = h.sync.sync(h.target);
    const location = () => h.sync.sync(h.target, { locationChanged: true });
    state.search += '&mbd_lod=0';
    await location();
    send(result);
    await first;
    expect(h.target.replaceExternalSource.mock.calls.at(-1)![1][0].layout.lod).toBeUndefined();
    expect(state.fetchPipeData).toHaveBeenCalledTimes(1);
    state.search += '&mbd_partial=1';
    await location();
    state.search = '?mbd_refno=B&mbd_partial=1';
    await location();
    expect(state.fetchPipeData).toHaveBeenCalledTimes(3);
    h.sync.invalidate();
    await location();
    expect(state.fetchPipeData).toHaveBeenCalledTimes(4);
  });

  it('个人预览随开关重排，撤回后仍用新的分级选项', async () => {
    const data = contractPayload();
    const bind = vi.fn();
    const target = { replaceExternalSource: vi.fn() };
    let search = '?mbd_refno=A';
    const sync = createMbdExternalSync({
      getSearch: () => search, diagnostics: createDiagnostics(), emitToast: vi.fn(),
      fetchPipeData: async () => ({ ok: true, data, diagnostics: [] }),
      personal: { bind, detach: vi.fn() } as unknown as MbdExternalSyncDeps['personal'],
    });
    await sync.sync(target);
    const [record] = bind.mock.calls[0]![0];
    record.apply({ ...data, primitives: data.primitives.map(p => ({ ...p, text: 'preview' })) });
    search += '&mbd_lod=0';
    await sync.sync(target, { locationChanged: true });
    expect(bind).toHaveBeenCalledTimes(1);
    const last = () => target.replaceExternalSource.mock.calls.at(-1)![1][0].layout;
    expect(last().formattedLabel).toBe('preview');
    expect(last().lod).toBeUndefined();
    record.apply(data);
    expect(last().formattedLabel).toBe('1000');
    expect(last().lod).toBeUndefined();
  });
});

it('批量装载后的本地分级保留来源去重、分支隔离和明细诊断', async () => {
  const diagnostics = createDiagnostics();
  const target = { replaceExternalSource: vi.fn(), externalRegistry: { isolatePipe: vi.fn() } };
  const fetchObjectsData = vi.fn(async () => ({
    results: ['A', 'B'].map(input => ({
      ok: true as const, data: contractPayload({ input_refno: input, subject: { refno: 'shared' } as MbdV2PipeData['subject'] }),
      diagnostics: [],
    })),
  }));
  let search = '?mbd_refno=A,B';
  const sync = createMbdExternalSync({
    getSearch: () => search, fetchObjectsData, fetchPipeData: vi.fn(), diagnostics, emitToast: vi.fn(),
  });
  await sync.sync(target);
  search += '&mbd_lod=0';
  await sync.sync(target, { locationChanged: true });
  expect(fetchObjectsData).toHaveBeenCalledTimes(1);
  expect(target.externalRegistry.isolatePipe).not.toHaveBeenCalled();
  const records = target.replaceExternalSource.mock.calls.at(-1)![1];
  expect(records).toHaveLength(1);
  expect(records[0].layout.lod).toBeUndefined();
  expect(vi.mocked(diagnostics.set).mock.calls.at(-1)![0].sources?.[1]?.deduplicatedInto).toBe('shared');
});

it('分类与 LOD 交替切换只读一次，保留完整记录、手动隐藏和类别诊断', async () => {
  const data = contractPayload();
  const state = {
    search: '?mbd_refno=A',
    fetchPipeData: vi.fn(async () => ({
      ok: true as const,
      data: contractPayload({ primitives: [data.primitives[0]!, { ...data.primitives[0]!, id: 'dim-2' }] }),
      diagnostics: [],
    })),
  };
  const harness = createHarness(state);
  // 分类切换会读取上一次已发布的快照。普通测试替身只记录调用，需在这里同步保存。
  const { diagnostics } = harness;
  vi.mocked(diagnostics.set).mockImplementation(update => {
    diagnostics.snapshot.value = {
      ...diagnostics.snapshot.value,
      ...update,
      isolines: update.isolines ?? [],
    };
  });
  const registry = new ExternalDimensionRegistry();
  const target = { externalRegistry: registry, replaceExternalSource: registry.replaceSource.bind(registry) };
  await harness.sync.sync(target);
  registry.setHidden('dim-1', true);
  for (const flags of ['&mbd_kinds=label', '&mbd_kinds=label&mbd_lod=0', '&mbd_lod=0', '']) {
    state.search = '?mbd_refno=A' + flags;
    await harness.sync.sync(target, { locationChanged: true });
    const { records, visibleRecords } = registry.snapshot;
    expect(records).toHaveLength(2);
    expect(registry.isHidden('dim-1')).toBe(true);
    const filtered = flags.includes('mbd_kinds');
    expect(visibleRecords.map(row => row.id)).toEqual(filtered ? [] : ['dim-2']);
    const notes = diagnostics.snapshot.value.notes;
    expect(notes.some(note => note.startsWith('mbd_kinds=label'))).toBe(filtered);
    expect(notes.some(note => note.includes('mbd_lod=0'))).toBe(flags.includes('mbd_lod=0'));
  }
  expect(state.fetchPipeData).toHaveBeenCalledTimes(1);
});

it('does not cache a partial batch abandoned after its first result', async () => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let blocked = true;
  const fetchPipeData = vi.fn(async (refno: string) => {
    if (blocked && refno === 'B') await waiting;
    return { ok: true as const, diagnostics: [], data: contractPayload({ input_refno: refno }) };
  });
  const { sync, target } = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });
  const old = sync.sync(target);
  await Promise.resolve();
  blocked = false;
  await sync.sync(target, { retryFailed: true });
  release();
  await old;
  expect(fetchPipeData.mock.calls.filter(([id]) => id === 'A')).toHaveLength(2);
  expect(target.replaceExternalSource).toHaveBeenCalledTimes(1);
});

it('refreshes related databases and drops a deleted cached subject without showing a load error', async () => {
  let deleted = false;
  const fetchPipeData = vi.fn(async (refno: string): Promise<MbdV2ParseResult> => {
    if (deleted && refno === 'A') return { ok: false, error: '对象已删除', notFound: true };
    return { ok: true, diagnostics: [], data: contractPayload({
      input_refno: refno,
      meta: { geometry_space: 'design_m', notes: [], source_version: {
        dbnum: 4, sesno: 20, databases: [{ dbnum: refno === 'A' ? 5 : 6, sesno: 30, db_type: 'CATA' }],
      } },
    }) };
  });
  const { sync, target, diagnostics } = createHarness({ search: '?mbd_refno=A,B', fetchPipeData });
  await sync.sync(target);
  deleted = true;
  await sync.sync(target, { latestRefresh: { affectedDbnums: [5] } });
  expect(fetchPipeData.mock.calls.map(([id]) => id)).toEqual(['A', 'B', 'A']);
  expect(target.replaceExternalSource.mock.calls.at(-1)?.[1]).toHaveLength(1);
  expect(diagnostics.set).toHaveBeenLastCalledWith(expect.objectContaining({
    sources: [expect.objectContaining({ deleted: true, loadError: null }), expect.objectContaining({ refno: 'B' })],
  }));
});

it('loads just the new suffix when increasing the first 32 inputs, but never reuses another project', async () => {
  const ids = Array.from({ length: 33 }, (_, i) => '42_' + i);
  const input = { search: '?output_project=A&mbd_refno=' + ids.join(',') };
  const { sync, target, fetchPipeData } = createHarness(input);
  await sync.sync(target);
  expect(fetchPipeData).toHaveBeenCalledTimes(32);
  input.search += '&mbd_limit=all';
  await sync.sync(target);
  expect(fetchPipeData).toHaveBeenCalledTimes(33);
  expect(target.replaceExternalSource.mock.calls.at(-1)?.[1]).toHaveLength(33);
  input.search = input.search.replace('project=A', 'project=B');
  await sync.sync(target, { retryFailed: true });
  expect(fetchPipeData).toHaveBeenCalledTimes(66);
});

it('refetches an affected deferred object when the user expands the list again', async () => {
  const calls: string[] = [];
  const input = {
    search: '?mbd_refno=A,B,C&mbd_limit=all',
    fetchPipeData: async (refno: string): Promise<MbdV2ParseResult> => {
      calls.push(refno);
      return { ok: true, diagnostics: [], data: contractPayload({ input_refno: refno }) };
    },
  };
  const { sync, target } = createHarness(input);
  await sync.sync(target);
  input.search = '?mbd_refno=A,B,C&mbd_limit=1';
  await sync.sync(target);
  calls.length = 0;
  await sync.sync(target, { latestRefresh: { affectedRefnos: ['B'] } });
  expect(calls).toEqual([]);
  input.search = '?mbd_refno=A,B,C&mbd_limit=all';
  await sync.sync(target);
  expect(calls).toEqual(['B']);
  expect(target.replaceExternalSource.mock.calls.at(-1)?.[1]).toHaveLength(3);
});

it('drops an old project response after the same refno has been loaded in a new project', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const input = {
    search: '?output_project=A&mbd_refno=3_1',
    fetchPipeData: vi.fn(async (id: string): Promise<MbdV2ParseResult> => {
      const project = new URLSearchParams(input.search).get('output_project');
      if (project === 'A') await wait;
      const payload = contractPayload({ input_refno: id, subject: { refno: id, noun: 'BRAN' } });
      return { ok: true, diagnostics: [], data: {
        ...payload, primitives: payload.primitives.map(p => ({ ...p, id: project + '-' + p.id })),
      } };
    }),
  };
  const { sync, target, diagnostics } = createHarness(input);
  const first = sync.sync(target);
  await Promise.resolve();
  expect(input.fetchPipeData).toHaveBeenCalledTimes(1);
  input.search = '?output_project=B&mbd_refno=3_1';
  await sync.sync(target);
  release();
  await first;
  expect(target.replaceExternalSource).toHaveBeenCalledTimes(1);
  expect(target.replaceExternalSource.mock.calls[0]?.[1]).toMatchObject([{ id: 'B-dim-1' }]);
  expect(diagnostics.set).toHaveBeenCalledTimes(1);
  await sync.sync(target, { retryFailed: true });
  expect(input.fetchPipeData).toHaveBeenCalledTimes(2);
  expect(target.replaceExternalSource.mock.calls.at(-1)?.[1]).toMatchObject([{ id: 'B-dim-1' }]);
});
