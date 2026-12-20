import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';

import { buildPipeInformation, pipeInformationToExternalDimensions, validatePipeInformationRecord } from '../adapters/pipeInformation';
import { emptyDimensionDocument, linearRecord } from '../domain/testFixtures';
import { LffFont } from '../kernel/glyph/lffParser';
import { ExternalDimensionRegistry } from '../services/externalDimensionRegistry';

import DimensionPanelDock from './DimensionPanelDock.vue';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';

import * as v1Api from '@/api/genModelV1Api';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import { createMbdExternalSync } from '@/composables/useMbdExternalSync';
import { usePipeInformationStore } from '@/composables/usePipeInformationStore';

const mocks = vi.hoisted(() => ({
  currentUser: {
    value: { id: 'designer-1', role: 'designer' } as {
      id: string;
      role: string;
    } | null,
  },
  dimensionSystem: { value: null as any },
  emitToast: vi.fn(),
}));

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({ currentUser: mocks.currentUser }),
}));
vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => ({ dimensionSystem: mocks.dimensionSystem }),
}));
vi.mock('@/ribbon/toastBus', () => ({
  emitToast: mocks.emitToast,
}));

const apps: ReturnType<typeof createApp>[] = [];

function mountPanel(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(DimensionPanelDock);
  apps.push(app);
  app.mount(host);
  return host;
}

function createSystem() {
  const state = emptyDimensionDocument([
    linearRecord({ authorId: 'designer-1' }),
  ]);
  const external: ExternalDimensionRecord = {
    id: 'mbd-1',
    source: 'mbd',
    sourceLabel: 'MBD',
    role: 'external-reference',
    layout: {
      id: 'mbd-1',
      kind: 'linear',
      role: 'external-reference',
      labelPinned: false,
      a: [0, 1, 0],
      b: [1, 1, 0],
      placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
    },
  };
  const externalRegistry = new ExternalDimensionRegistry();
  externalRegistry.replaceSource('mbd', [external]);
  const setSelection = vi.fn();
  const setDisplayMode = vi.fn();
  const layoutListeners = new Set<(layouts: readonly unknown[]) => void>();
  return {
    externalRegistry,
    document: {
      state,
      canUndo: false,
      canRedo: false,
      subscribe(listener: (next: typeof state) => void) {
        listener(state);
        return vi.fn();
      },
    },
    viewport: {
      getSelection: () => null,
      setSelection,
      setDisplayMode,
      subscribeSelection: () => vi.fn(),
      getLayouts: () => [] as readonly unknown[],
      subscribeLayouts(listener: (layouts: readonly unknown[]) => void) {
        layoutListeners.add(listener);
        return () => layoutListeners.delete(listener);
      },
    },
    setDisplayMode,
    /** Test seam: push a layout batch as the real viewport would after a re-layout. */
    emitLayouts(layouts: readonly unknown[]) {
      layoutListeners.forEach(listener => listener(layouts));
    },
    pointer: { start: vi.fn(), subscribeSessionStatus: vi.fn(() => () => undefined) },
    snapPort: null,
    getRecoveryPreview: () => null,
    acceptRecovery: vi.fn(),
    discardRecovery: vi.fn(),
    exportSvg: vi.fn(() => '<svg/>'),
    focusVisiblePipes: vi.fn(() => true),
    focusExternalDimension: vi.fn(() => true),
    setSelection,
  };
}

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount());
  document.body.innerHTML = '';
  mocks.dimensionSystem.value = null;
  mocks.emitToast.mockReset();
  useMbdDiagnosticsStore().clear();
});

/** 已生效的 BRAN 标签，按 DOM 顺序取 `data-refno`——顺序即 URL 里的顺序。 */
function chips(host: HTMLElement): string[] {
  return [...host.querySelectorAll('[data-testid="mbd-refno-chip"]')]
    .map(node => node.getAttribute('data-refno') ?? '');
}

/** 待追加的草稿输入框。 */
function draftInput(host: HTMLElement): HTMLInputElement {
  return host.querySelector<HTMLInputElement>('[data-testid="mbd-refno-draft"]')!;
}

describe('DimensionPanelDock', () => {
  it('选中角度后可正视并返回，隐藏或更换记录后清除旧的返回入口', async () => {
    const restore = vi.fn(() => true);
    const focusSelectedAnglePlane = vi.fn(() => restore);
    const system = { ...createSystem(), focusSelectedAnglePlane };
    const angle: ExternalDimensionRecord = {
      id: 'angle', source: 'mbd', role: 'external', sourceLabel: 'MBD', mbdSubjectRefno: '1_2',
      layout: {
        id: 'angle', role: 'external', labelPinned: true, formattedLabel: '45°', pipe3d: 'angle',
        lines: [], arrowLines: [], labelAnchor: [0, 0, 0],
        arcs: [{ center: [0, 0, 0], radiusM: 0.05, normal: [0, 0, 1],
          startAngle: 0, endAngle: Math.PI / 4, part: 'dimension' }],
      },
    };
    system.externalRegistry.replaceSource('mbd', [angle]);
    mocks.dimensionSystem.value = system;
    const host = mountPanel();
    const button = () => host.querySelector<HTMLButtonElement>('[data-testid="mbd-angle-plane"]');
    expect(button()).toBeNull();
    host.querySelector<HTMLElement>('[data-dimension-id="angle"]')!.click();
    await nextTick();
    expect(button()?.textContent?.trim()).toBe('正对角度平面');
    button()!.click();
    await nextTick();
    expect(button()?.textContent?.trim()).toBe('返回原视角');
    button()!.click();
    await nextTick();
    expect(restore).toHaveBeenCalledOnce();
    expect(button()?.textContent?.trim()).toBe('正对角度平面');
    button()!.click();
    await nextTick();
    system.externalRegistry.replaceSource('mbd', [{ ...angle }]);
    await nextTick();
    expect(button()?.textContent?.trim()).toBe('正对角度平面');
    system.externalRegistry.setHidden('angle', true);
    await nextTick();
    expect(button()).toBeNull();
  });

  it('按工程类别和构件号检索，分辨相同读数', async () => {
    const system = createSystem();
    const entries = ['1_101', '1_102'].map((node, i): ExternalDimensionRecord => ({
      id: node, source: 'mbd', sourceLabel: node, role: 'external', mbdSubjectRefno: '1_9',
      pipeNodes: [node], isolineIndex: i, pipeInfo: { kind: '绕轴转角' },
      layout: { id: node, labelPinned: true, role: 'external', formattedLabel: '45°',
        lines: [], labelAnchor: [0, 0, 0], arrowLines: [], pipe3d: 'angle' },
    }));
    system.externalRegistry.replaceSource('mbd', entries);
    mocks.dimensionSystem.value = system;
    const host = mountPanel();
    const click = async (selector: string) => {
      host.querySelector<HTMLButtonElement>(selector)!.click();
      await nextTick();
    };
    await click('[data-testid="mbd-pipes-toggle"]');
    await click('[data-pipe="1_9"] .summary');
    const input = host.querySelector<HTMLInputElement>('[data-testid="mbd-pipes"] input')!;
    const search = async (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await nextTick();
      return Array.from(host.querySelectorAll('[data-pipe-item]'), e => e.getAttribute('aria-label'));
    };
    const angles = await search('角度');
    expect(angles).toHaveLength(2);
    expect(new Set(angles).size).toBe(2);
    expect(await search('1/102')).toEqual([expect.stringContaining('1_102')]);
    expect(await search('45°')).toEqual(angles);
  });

  it('finds a folded tag or a short reading, switches isolation and retains individual visibility', async () => {
    const system = createSystem();
    const record = (id: string, owner: string, text: string, tag = false): ExternalDimensionRecord => ({
      id, source: 'mbd', sourceLabel: id, role: 'external', mbdSubjectRefno: owner,
      category: tag ? 'annotation' : 'dimension',
      layout: {
        id, labelPinned: true, role: 'external', formattedLabel: text,
        lines: [], labelAnchor: [0, 0, 0], arrowLines: [],
        ...(tag ? { pipe3d: 'tag', tag: { style: 'card', lines: [{ text }] } } : { pipe3d: 'dimension' }),
      },
    });
    const records = [
      record('length', '1_1', '6.55'), record('card', '1_1', 'Tail', true), record('next', '1_2', '120'),
    ];
    system.externalRegistry.replaceSource('mbd', records);
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?show_refno=1_1,1_2');
    const host = mountPanel();
    const click = async (selector: string) => {
      host.querySelector<HTMLButtonElement>(selector)!.click();
      await nextTick();
    };
    system.emitLayouts([
      { dimensionId: 'length', derived: { lodHidden: 'short-line' } },
      { dimensionId: 'card', derived: { lodHidden: 'dense-tag' } },
    ]);
    await click('[data-testid="mbd-pipes-toggle"]');
    const search = async (value: string) => {
      const input = host.querySelector<HTMLInputElement>('[data-testid="mbd-pipes"] input')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await nextTick();
    };
    await search('1/1');
    expect(host.querySelectorAll('[data-pipe]')).toHaveLength(1);
    await click('[data-pipe="1_1"] .summary');
    expect(host.querySelector('[data-pipe-item="card"]')?.textContent).toContain('已收纳');
    await search('6.55');
    expect(host.querySelectorAll('[data-pipe-item]')).toHaveLength(1);
    await click('[data-pipe-item="length"]');
    expect(system.focusExternalDimension).toHaveBeenCalledWith('length');
    await search('tail');
    await click('[data-pipe-item="card"]');
    expect(system.setSelection).toHaveBeenLastCalledWith('card');
    await click('[data-isolate="1_1"]');
    expect(system.focusVisiblePipes).toHaveBeenCalledOnce();
    expect(system.externalRegistry.snapshot.isolatedPipe).toBe('1_1');
    system.externalRegistry.setHidden('length', true);
    await search('1_2');
    await click('[data-pipe="1_2"] .summary');
    await click('[data-pipe-item="next"]');
    expect(system.externalRegistry.snapshot.isolatedPipe).toBe('1_2');
    await click('[data-testid="mbd-pipes-restore"]');
    expect(system.externalRegistry.snapshot.isolatedPipe).toBeNull();
    await search('');
    await click('[data-pipe="1_1"] .summary');
    expect(host.querySelector<HTMLButtonElement>('[data-pipe-item="length"]')!.disabled).toBe(true);
    system.externalRegistry.replaceSource('mbd', [records[0]!]);
    await nextTick();
    expect(host.querySelector('[data-testid="mbd-pipes-toggle"]')).not.toBeNull();
    expect(host.querySelector('[data-isolate]')).toBeNull();
  });

  it('loads business pipe tags, preserves provenance and missing fields, and isolates persisted/late responses', async () => {
    const store = usePipeInformationStore();
    store.detachPersistence(); store.clear();
    const raw = new Map<string,string>();
    const storage = { getItem: (key: string) => raw.get(key) ?? null, setItem: (key: string, value: string) => { raw.set(key, value); } };
    store.bindPersistence('pipe-info-A', storage);
    const attr = (name: string, value: unknown) => ({ name, value, display: String(value), is_unset: false, is_uda: false, editable: false, value_type: 'stored' });
    const attributes = { source: 'e3d-io', refno: '7997/1', noun: 'BRAN', sesno: 42, complete: true,
      attributes: [attr('NAME', '/PIPE-A'), attr('HBOR', 100), attr('TBOR', 50), attr('MATR', '0/0'), attr('ISPE', '0/0')] };
    const centerline = { refno: '7997_1', dbnum: 7997, segment_count: 2, outside_diameter_mm: 110, centerline_bbox: null, warnings: [],
      segments: [{ refno: '7997_1~7997_2', order: 0, implicit: true, noun: 'TUBI', start: { x: 1000, y: 2000, z: 3000 }, end: { x: 2000, y: 2000, z: 3000 }, length_mm: 1000, outside_diameter_mm: null },
        { refno: '7997_2', order: 1, implicit: false, noun: 'ELBO', start: { x: 2000, y: 2000, z: 3000 }, end: { x: 2100, y: 2100, z: 3000 }, length_mm: 141.42, outside_diameter_mm: 110 }] };
    const attrsSpy = vi.spyOn(v1Api, 'genModelV1ElementAttributes').mockResolvedValue(attributes);
    const centerSpy = vi.spyOn(v1Api, 'genModelV1SpatialCenterline').mockResolvedValue(centerline);
    const boundsSpy = vi.spyOn(v1Api, 'genModelV1ModelBounds').mockRejectedValue(new Error('no generated geometry'));
    try {
      expect(await store.refresh('7997/1')).toBe(true);
      const record = store.records.value[0]!;
      expect(record.fields.find(field => field.key === 'head-bore')?.text).toBe('100 mm');
      expect(record.fields.find(field => field.key === 'material')).toMatchObject({ text: '未设置', status: 'missing' });
      expect(record.fields.find(field => field.key === 'outer-diameter')?.status).toBe('unconfirmed');
      expect(record.fields.find(field => field.key === 'envelope')?.status).toBe('unconfirmed');
      expect(record.fields.find(field => field.key === 'straight-length')?.text).toBe('1000 mm');
      expect(record.warnings.join('；')).toContain('模型边界不可用');
      const external = pipeInformationToExternalDimensions([record])[0]!;
      expect(external.source).toBe('pipe-information');
      expect((external.layout as any).tag.target).toEqual([1,2,3]);
      expect((external.layout as any).tag.lines.map((line: any) => line.text).join(' ')).toContain('业务材质：未设置');
      const system = createSystem(); mocks.dimensionSystem.value = system;
      const host = mountPanel(); host.querySelector('details')?.setAttribute('open', '');
      expect(host.textContent).toContain('属性会话 42');
      expect(host.textContent).toContain('业务材质');
      expect(record.memberDiameters?.map(member => member.source)).toEqual(['missing', 'unknown']);
      // A varying branch must retain implicit-tube diameter and distinguish estimates.
      const enrichedLine = { ...centerline, segments: [
        { ...centerline.segments[0]!, outside_diameter_mm: 114.3, diameter_evidence: { source: 'catalogue' as const, catalogue_od_mm: 114.3, arrive_bore_mm: 100 } },
        { ...centerline.segments[1]!, outside_diameter_mm: 55, diameter_evidence: { source: 'bore-estimate' as const, catalogue_od_mm: null, arrive_bore_mm: 50 } },
      ] };
      const enriched = buildPipeInformation({ refno: '7997_1', attributes, centerline: enrichedLine });
      expect(enriched.fields.find(field => field.key === 'outer-diameter')).toMatchObject({ text: '55 mm ～ 114.3 mm（2/2段）', status: 'unconfirmed' });
      expect(enriched.memberDiameters?.map(member => member.source)).toEqual(['catalogue', 'bore-estimate']);
      expect(enriched.memberDiameters?.[1]?.sourceText).toContain('到达通径 50 mm');
      const inconsistent = buildPipeInformation({ refno: '7997_1', attributes, centerline: { ...enrichedLine, segments: [
        { ...enrichedLine.segments[0]!, diameter_evidence: { source: 'catalogue', catalogue_od_mm: 999, arrive_bore_mm: 100 } },
      ] } });
      expect(inconsistent.memberDiameters?.[0]?.source).toBe('unknown');
      centerSpy.mockResolvedValueOnce(enrichedLine);
      expect(await store.refresh('7997_1')).toBe(true);
      await nextTick();
      expect(host.textContent).toContain('逐段外径及来源');
      expect(host.textContent).toContain('管子目录 PARA[2]');
      expect(host.textContent).toContain('估算：min');
      store.setHidden('7997_1', true); store.persistRecords();
      store.bindPersistence('pipe-info-B', storage); expect(store.records.value).toEqual([]);
      store.bindPersistence('pipe-info-A', storage); expect(store.records.value[0]?.stale).toBe(true);
      expect(store.records.value[0]?.memberDiameters?.map(member => member.source)).toEqual(['catalogue', 'bore-estimate']);
      expect(store.hiddenRefnos.value).toEqual(['7997_1']);
      expect((pipeInformationToExternalDimensions(store.records.value)[0]!.layout as any).tag.lines[0].text).toContain('过期');
      const retained = JSON.parse(JSON.stringify(store.records.value));
      centerSpy.mockRejectedValueOnce(new Error('HVAC branch'));
      expect(await store.refresh('7997_1')).toBe(false); expect(store.records.value).toEqual(retained);
      let finish!: (value: typeof attributes) => void;
      attrsSpy.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const pending = store.refresh('7997_1'); store.bindPersistence('pipe-info-B', storage); finish(attributes);
      expect(await pending).toBe(false); expect(store.records.value).toEqual([]);
      attrsSpy.mockResolvedValue({ ...attributes, attributes: [...attributes.attributes, attr('MATN','ASTM A106 Gr.B')] });
      expect(await store.refresh('7997_1')).toBe(true);
      expect(store.records.value[0]?.fields.find(field => field.key === 'material')?.text).toBe('ASTM A106 Gr.B');
      attrsSpy.mockImplementation(async refno => {
        if (refno.replace('_','/') === '7997/10') return { ...attributes, refno: '7997/10', noun: 'PIPE', attributes: [attr('MATR','7997/20')] };
        if (refno.replace('_','/') === '7997/20') return { ...attributes, refno: '7997/20', noun: 'MATE', attributes: [attr('DESC','A312 TP316L')] };
        return { ...attributes, attributes: [...attributes.attributes, attr('OWNER','7997/10')] };
      });
      expect(await store.refresh('7997_1')).toBe(true);
      expect(store.records.value[0]?.fields.find(field => field.key === 'material')).toMatchObject({ text: 'A312 TP316L', source: '7997/10@42:MATR → 7997/20@42' });
      expect(() => buildPipeInformation({ refno: '7997_2', attributes, centerline })).toThrow('这根 BRAN');
      const version = { dbnum: 7997, sesno: 42, databases: [{ dbnum: 7997, sesno: 42, db_type: 'DESI' }] };
      const currentAttrs = { ...attributes, dbnum: 7997 };
      const currentLine = { ...enrichedLine, source_version: version };
      const matched = buildPipeInformation({ refno: '7997_1', attributes: currentAttrs, centerline: currentLine });
      expect(matched.sourceVersion).toEqual(version);
      expect(matched.fields.find(field => field.key === 'source-version')?.text).toContain('属性与中心线同版本');
      expect(() => buildPipeInformation({ refno: '7997_1', attributes: { ...currentAttrs, sesno: 41 }, centerline: currentLine })).toThrow('版本不一致');
      expect(() => buildPipeInformation({ refno: '7997_1', attributes: currentAttrs, centerline: { ...currentLine, source_version: { ...version, databases: [...version.databases, ...version.databases] } } })).toThrow('版本信息无效');
      const oldBox = { refno: '7997_1', scope: 'subtree' as const, min_mm: [0,0,0] as [number,number,number], max_mm: [3000,3000,3000] as [number,number,number],
        model_count: 2, source: 'model-memory', stale: null, publication_status: 'unsupported', record_source_sessions: [{ dbnum: 7997, sesno: 41 }] };
      const versioned = buildPipeInformation({ refno: '7997_1', attributes: currentAttrs, centerline: currentLine, bounds: oldBox });
      expect(versioned.warnings.join('；')).toContain('不同源版本');
      const font = LffFont.fromText(gunzipSync(readFileSync('public/fonts/unicode.lff.bin')).toString('utf8'));
      const cardText = (pipeInformationToExternalDimensions([versioned])[0]!.layout as any).tag.lines.map((line: any) => line.text).join('');
      expect([...cardText].filter(character => font.getGlyph(character.codePointAt(0)!) === font.getGlyph(0xfffd))).toEqual([]);
      centerSpy.mockResolvedValue(currentLine);
      attrsSpy.mockImplementation(async refno => refno.replace('_','/') === '7997/2'
        ? { ...currentAttrs, refno: '7997/2', noun: 'ELBO', attributes: [attr('MATN','A312 TP316L')] }
        : currentAttrs);
      expect(await store.refresh('7997_1')).toBe(true);
      expect(store.records.value[0]?.memberMaterials).toEqual([
        { refno: '7997_1~7997_2', noun: 'TUBI', implicit: true, text: '未设置', source: '7997/1@42:HSTU', status: 'missing' },
        { refno: '7997_2', noun: 'ELBO', text: 'A312 TP316L', source: '7997/2@42:MATN', status: 'read' }]);
      const good = JSON.parse(JSON.stringify(store.records.value));
      attrsSpy.mockResolvedValueOnce({ ...currentAttrs, sesno: 43 });
      expect(await store.refresh('7997_1')).toBe(false); expect(store.records.value).toEqual(good);
      expect(store.error.value).toContain('版本不一致');
      store.persistRecords(); store.bindPersistence('pipe-info-A', storage); store.bindPersistence('pipe-info-B', storage);
      expect(store.records.value[0]?.sourceVersion).toEqual(version);
      const elbow = () => store.records.value[0]?.memberMaterials?.find(member => member.refno === '7997_2');
      const tube = () => store.records.value[0]?.memberMaterials?.find(member => member.implicit);
      expect(elbow()?.text).toBe('A312 TP316L');
      // Unset MATN/MATR: the member's own spec chain SPRE -> SPCO.MATX -> SMTE.XTEX, the head tube's BRAN HSTU chain,
      // never the BRAN material.
      centerSpy.mockResolvedValue({ ...currentLine, source_version: { ...version, databases: [...version.databases, { dbnum: 5054, sesno: 48, db_type: 'CATA' }] } });
      const spec = { member: [attr('OWNER','7997/1'), attr('SPRE','13246/1'), attr('ANGL', 90)], spco: [attr('MATX','13246/2')], smteDbnum: 5054, smteSesno: 48 };
      attrsSpy.mockImplementation(async refno => {
        const key = refno.replace('_','/');
        if (key === '7997/2') return { ...currentAttrs, refno: '7997/2', noun: 'ELBO', attributes: spec.member };
        if (key === '13246/1') return { ...currentAttrs, refno: '13246/1', noun: 'SPCO', dbnum: 5054, sesno: 48, attributes: spec.spco };
        if (key === '13246/3') return { ...currentAttrs, refno: '13246/3', noun: 'SPCO', dbnum: 5054, sesno: 48, attributes: [attr('MATX','13246/2')] };
        if (key === '13246/2') return { ...currentAttrs, refno: '13246/2', noun: 'SMTE', dbnum: spec.smteDbnum, sesno: spec.smteSesno, attributes: [attr('XTEX','Z2CN1810 RCCM 01')] };
        return { ...currentAttrs, attributes: [...currentAttrs.attributes, attr('MATN','BRAN ONLY'), attr('HSTU','13246/3')] };
      });
      expect(await store.refresh('7997_1')).toBe(true);
      const catalogued = store.records.value[0]!;
      expect(catalogued.memberMaterials).toEqual([
        { refno: '7997_1~7997_2', noun: 'TUBI', implicit: true, text: 'Z2CN1810 RCCM 01', status: 'read', source: '7997/1@42:HSTU → 13246/3@48:MATX → 13246/2@48:XTEX' },
        { refno: '7997_2', noun: 'ELBO', text: 'Z2CN1810 RCCM 01', status: 'read', source: '7997/2@42:SPRE → 13246/1@48:MATX → 13246/2@48:XTEX' }]);
      expect(catalogued.fields.find(field => field.key === 'member-materials')).toMatchObject({ text: 'Z2CN1810 RCCM 01（2/2段）', status: 'read' });
      // 90° ELBO with a 141.42 mm port chord: R = 100 mm, arc = 50π mm, added to the 1000 mm implicit tube.
      expect(catalogued.bendArcs).toHaveLength(1);
      expect(catalogued.bendArcs![0]).toMatchObject({ refno: '7997_2', noun: 'ELBO', angleDeg: 90, source: '7997/2@42:ANGL + 中心线端口弦长' });
      expect(catalogued.bendArcs![0]!.radiusMm).toBeCloseTo(100, 6);
      expect(catalogued.bendArcs![0]!.arcMm).toBeCloseTo(50 * Math.PI, 6);
      expect(catalogued.fields.find(field => field.key === 'straight-length')?.text).toBe('1000 mm');
      expect(catalogued.fields.find(field => field.key === 'length-with-bends')).toMatchObject({ text: '1157.08 mm', status: 'unconfirmed' });
      expect(catalogued.fields.find(field => field.key === 'top-bottom-elevation')?.text).toBe('管顶最高 3057.15 mm，管底最低 2942.85 mm（1/1段）');
      const catalogueCard = (pipeInformationToExternalDimensions([catalogued])[0]!.layout as any).tag.lines.map((line: any) => line.text).join('');
      expect([...catalogueCard].filter(character => font.getGlyph(character.codePointAt(0)!) === font.getGlyph(0xfffd))).toEqual([]);
      await nextTick();
      expect(host.textContent).toContain('成员材质及来源');
      expect(host.textContent).toContain('7997_1~7997_2 · 隐式直管 · Z2CN1810 RCCM 01');
      expect(host.textContent).toContain('7997/2@42:SPRE → 13246/1@48:MATX → 13246/2@48:XTEX');
      expect(host.textContent).toContain('弯头弧长及来源');
      expect(host.textContent).toContain('弧长 157.08 mm · 推算半径 100 mm');
      expect(host.textContent).toContain('直管段标高');
      expect(host.textContent).toContain('中心线 3000 mm → 3000 mm · 管顶 3057.15 mm · 管底 2942.85 mm · 外径 114.3 mm');
      store.persistRecords(); store.bindPersistence('pipe-info-A', storage); store.bindPersistence('pipe-info-B', storage);
      expect(store.records.value[0]?.bendArcs?.[0]?.arcMm).toBeCloseTo(50 * Math.PI, 6);
      expect(tube()).toMatchObject({ implicit: true, status: 'read' });
      spec.smteSesno = 47;
      expect(await store.refresh('7997_1')).toBe(true);
      expect(elbow()).toMatchObject({ text: '未核实', status: 'unconfirmed' });
      expect(elbow()?.source).toContain('版本不一致');
      expect(tube()).toMatchObject({ text: '未核实', status: 'unconfirmed' });
      spec.smteSesno = 48; spec.smteDbnum = 5055;
      expect(await store.refresh('7997_1')).toBe(true);
      expect(elbow()).toMatchObject({ text: 'Z2CN1810 RCCM 01', status: 'unconfirmed' });
      spec.smteDbnum = 5054; spec.spco = [];
      expect(await store.refresh('7997_1')).toBe(true);
      expect(elbow()).toMatchObject({ text: '未设置', status: 'missing' });
      expect(tube()).toMatchObject({ text: 'Z2CN1810 RCCM 01', status: 'read' });
      spec.member = [attr('OWNER','7997/1')];
      expect(await store.refresh('7997_1')).toBe(true);
      expect(elbow()).toEqual({ refno: '7997_2', noun: 'ELBO', text: '未设置', status: 'missing', source: '7997/2@42:MATN/MATR/SPRE' });
      expect(store.records.value[0]?.fields.find(field => field.key === 'member-materials')).toMatchObject({ text: 'Z2CN1810 RCCM 01（1/2段）', status: 'unconfirmed' });
      expect(store.records.value[0]?.bendArcs?.[0]).toMatchObject({ angleDeg: null, arcMm: null });
      expect(store.records.value[0]?.fields.find(field => field.key === 'length-with-bends')).toMatchObject({ text: '未设置', status: 'missing' });
      expect(store.records.value[0]?.warnings.join('；')).toContain('1 个弯头/弯管缺少有效角度或端口');
      // Top/bottom of a straight tube: ±r for horizontal, 0 offset for vertical, r·√(1 − dz²) when sloped; no value without OD.
      const elevationLine = { ...centerline, segments: [
        { refno: 'Head~7997_2', order: 0, implicit: true, noun: 'TUBI', start: { x: 0, y: 0, z: 3000 }, end: { x: 1000, y: 0, z: 3000 }, length_mm: 1000, outside_diameter_mm: 100 },
        { refno: '7997_2~7997_3', order: 1, implicit: true, noun: 'TUBI', start: { x: 1000, y: 0, z: 3000 }, end: { x: 1000, y: 0, z: 5000 }, length_mm: 2000, outside_diameter_mm: 100 },
        { refno: '7997_3~Tail', order: 2, implicit: true, noun: 'TUBI', start: { x: 1000, y: 0, z: 5000 }, end: { x: 2000, y: 0, z: 4990 }, length_mm: 1000.05, outside_diameter_mm: null },
      ] };
      const elevated = buildPipeInformation({ refno: '7997_1', attributes, centerline: elevationLine });
      expect(elevated.straightElevations?.map(item => [item.slope, item.topMm, item.bottomMm])).toEqual([['horizontal', 3050, 2950], ['vertical', 5000, 3000], ['sloped', null, null]]);
      expect(elevated.fields.find(field => field.key === 'centerline-elevation')?.text).toBe('3000 mm ～ 5000 mm');
      expect(elevated.fields.find(field => field.key === 'top-bottom-elevation')).toMatchObject({ text: '管顶最高 5000 mm，管底最低 2950 mm（2/3段）', status: 'unconfirmed' });
      const sloped = buildPipeInformation({ refno: '7997_1', attributes, centerline: { ...elevationLine, segments: [{ ...elevationLine.segments[2]!, outside_diameter_mm: 100 }] } });
      expect(sloped.straightElevations?.[0]?.topMm).toBeCloseTo(5000 + 50 * Math.sqrt(1 - (10 / Math.hypot(1000, 10)) ** 2), 9);
      const elevationCard = (pipeInformationToExternalDimensions([elevated])[0]!.layout as any).tag.lines.map((line: any) => line.text).join('');
      expect([...elevationCard].filter(character => font.getGlyph(character.codePointAt(0)!) === font.getGlyph(0xfffd))).toEqual([]);
      expect(validatePipeInformationRecord(JSON.parse(JSON.stringify(elevated))).straightElevations).toEqual(elevated.straightElevations);
      // Insulation: BRAN ISPE/TEMP select SPEC -> TEMP row -> PBOR row -> INSU component PARA[1]; a member without ISPE stays uninsulated.
      const tree: Record<string, { refno: string; noun: string }[]> = {
        '13246/10': [{ refno: '13246_11', noun: 'TEXT' }, { refno: '13246_12', noun: 'SELE' }],
        '13246/12': [{ refno: '13246_13', noun: 'SELE' }],
        '13246/13': [{ refno: '13246_14', noun: 'SPCO' }, { refno: '13246_15', noun: 'SPCO' }],
      };
      const treeSpy = vi.spyOn(v1Api, 'genModelV1TreeChildren')
        .mockImplementation(async refno => ({ source: 'direct', parent: refno, nodes: (tree[refno.replace('_','/')] ?? []) as any }));
      let temperature = 360;
      const catalogue = (refno: string, noun: string, items: ReturnType<typeof attr>[]) => ({ ...currentAttrs, refno, noun, dbnum: 5054, sesno: 48, attributes: items });
      attrsSpy.mockImplementation(async refno => {
        const key = refno.replace('_','/');
        if (key === '7997/2') return { ...currentAttrs, refno: '7997/2', noun: 'ELBO', attributes: [attr('OWNER','7997/1'), attr('ANGL', 90)] };
        if (key === '13246/10') return catalogue(key, 'SPEC', [attr('NAME','/INS_TEST'), attr('QUES','TYPE')]);
        if (key === '13246/12') return catalogue(key, 'SELE', [attr('TANS','INSU'), attr('QUES','TEMP')]);
        if (key === '13246/13') return catalogue(key, 'SELE', [attr('ANSW', 340), attr('MAXA', 1000), attr('QUES','PBOR')]);
        if (key === '13246/14') return catalogue(key, 'SPCO', [attr('ANSW', 8), attr('MAXA', 8), attr('CATR','13246/16')]);
        if (key === '13246/15') return catalogue(key, 'SPCO', [attr('NAME','/INS_TEST/110A'), attr('ANSW', 40), attr('MAXA', 100), attr('CATR','13246/16')]);
        if (key === '13246/16') return catalogue(key, 'SCOM', [attr('NAME','/A1/INS10'), attr('GTYP','INSU'), attr('PARA', [200])]);
        return { ...currentAttrs, attributes: [...currentAttrs.attributes.filter(item => item.name !== 'ISPE'), attr('ISPE','13246/10'), attr('TEMP', temperature)] };
      });
      try {
        expect(await store.refresh('7997_1')).toBe(true);
        const insulatedRecord = store.records.value[0]!;
        expect(insulatedRecord.insulationRows?.map(row => [row.refno, row.status, row.para1Mm])).toEqual([['7997_1~7997_2', 'read', 200], ['7997_2', 'none', null]]);
        expect(insulatedRecord.insulationRows?.[0]?.source).toBe('7997/1@42:ISPE → 13246/10@48(/INS_TEST) → TYPE=INSU 13246/12@48(SELE)'
          + ' → TEMP=360 13246/13@48(SELE) → PBOR=100 13246/15@48(/INS_TEST/110A) → 13246/16@48(/A1/INS10):PARA[1]');
        expect(insulatedRecord.fields.find(field => field.key === 'insulation-parameter')).toMatchObject({ text: 'PARA[1] 200 mm（1/2段，含义待确认）', status: 'unconfirmed' });
        expect(insulatedRecord.fields.find(field => field.key === 'insulated-od')).toMatchObject({ text: '按直径增量 314.3 mm，按厚度 514.3 mm', status: 'unconfirmed' });
        const insulationCard = (pipeInformationToExternalDimensions([insulatedRecord])[0]!.layout as any).tag.lines.map((line: any) => line.text).join('');
        expect([...insulationCard].filter(character => font.getGlyph(character.codePointAt(0)!) === font.getGlyph(0xfffd))).toEqual([]);
        await nextTick();
        expect(host.textContent).toContain('保温选取及来源');
        expect(validatePipeInformationRecord(JSON.parse(JSON.stringify(insulatedRecord))).insulationRows).toEqual(insulatedRecord.insulationRows);
        temperature = 200;
        expect(await store.refresh('7997_1')).toBe(true);
        expect(store.records.value[0]?.insulationRows?.[0]).toMatchObject({ status: 'missing', text: 'TEMP 200 无匹配行', para1Mm: null });
        expect(store.records.value[0]?.fields.find(field => field.key === 'insulated-od')).toMatchObject({ text: '未设置', status: 'missing' });
      } finally { treeSpy.mockRestore(); }
    } finally { attrsSpy.mockRestore(); centerSpy.mockRestore(); boundsSpy.mockRestore(); store.detachPersistence(); store.clear(); }
  });
  it('merges external records with the document and keeps hide state visible', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    const host = mountPanel();

    expect(host.querySelector('[data-dimension-id="linear-1"]')).not.toBeNull();
    const externalRow = host.querySelector<HTMLElement>(
      '[data-dimension-id="mbd-1"]',
    );
    expect(externalRow?.textContent).toContain('只读');
    externalRow?.click();
    expect(system.viewport.setSelection).toHaveBeenCalledWith('mbd-1');

    const hide = externalRow?.querySelector<HTMLButtonElement>(
      '[data-action="hide-external"]',
    );
    hide?.click();
    await nextTick();

    expect(system.externalRegistry.isHidden('mbd-1')).toBe(true);
    expect(hide?.textContent).toContain('临时显示');
  });

  it('orders annotation records behind dimensions', async () => {
    const system = createSystem();
    system.externalRegistry.replaceSource('mbd', [
      {
        id: 'weld-1',
        source: 'mbd',
        sourceLabel: 'MBD: weld-1',
        role: 'external',
        category: 'annotation',
        layout: {
          id: 'weld-1',
          role: 'external',
          labelPinned: true,
          formattedLabel: '',
          lines: [],
          labelAnchor: [0, 0, 0],
          arrowLines: [],
          markers: [{ at: [0, 0, 0], shape: 'circle', radiusPx: 5 }],
        },
      },
      {
        id: 'mbd-1',
        source: 'mbd',
        sourceLabel: 'MBD',
        role: 'external-reference',
        layout: {
          id: 'mbd-1',
          kind: 'linear',
          role: 'external-reference',
          labelPinned: false,
          a: [0, 1, 0],
          b: [1, 1, 0],
          placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
        },
      },
    ]);
    mocks.dimensionSystem.value = system;

    const host = mountPanel();
    await nextTick();

    const rowIds = [...host.querySelectorAll('[data-dimension-id]')]
      .map(node => node.getAttribute('data-dimension-id'));
    expect(rowIds).toEqual(['linear-1', 'mbd-1', 'weld-1']);
  });

  it('switches the display mode on the viewport directly and reports occluded dimensions', async () => {
    const system = createSystem();
    const mbdRecord = (id: string) => ({
      id,
      source: 'mbd' as const,
      sourceLabel: 'MBD',
      role: 'external' as const,
      layout: {
        id,
        role: 'external' as const,
        labelPinned: true,
        formattedLabel: '100',
        lines: [],
        labelAnchor: [0, 0, 0] as const,
        arrowLines: [],
      },
    });
    system.externalRegistry.replaceSource('mbd', [mbdRecord('mbd-a'), mbdRecord('mbd-b'), mbdRecord('mbd-c')]);
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');
    let popstates = 0;
    const onPopstate = () => { popstates += 1; };
    window.addEventListener('popstate', onPopstate);
    try {
      const host = mountPanel();
      await nextTick();
      // A viewport that shows up starts in engineering unless the URL says otherwise.
      expect(system.setDisplayMode).toHaveBeenLastCalledWith('engineering');
      const state = () => host.querySelector('[data-testid="mbd-mode-state"]')?.textContent?.replace(/\s+/g, ' ').trim();
      const radio = (mode: string) => host.querySelector<HTMLInputElement>(`[data-testid="mbd-mode-${mode}"]`)!;
      expect(state()).toBe('每条尺寸照工程图样全画');
      expect(radio('engineering').checked).toBe(true);

      // Inspection: the viewport is told directly, the URL only records it — no
      // popstate, so the sync layer does not refetch the payload.
      radio('inspection').checked = true;
      radio('inspection').dispatchEvent(new Event('change'));
      await nextTick();
      expect(system.setDisplayMode).toHaveBeenLastCalledWith('inspection');
      expect(new URLSearchParams(window.location.search).get('mbd_mode')).toBe('inspection');
      expect(popstates).toBe(0);
      expect(radio('inspection').checked).toBe(true);

      const drawn = (id: string, occluded?: boolean) => ({
        dimensionId: id,
        scenePrimitives: [],
        primitives: [{ kind: 'line', from: [0, 0], to: [1, 1], part: 'dimension', styleRole: 'external' }],
        hitRegions: [],
        labelBounds: { x: 0, y: 0, width: 0, height: 0 },
        labelPinned: true,
        derived: { formattedLabel: id, ...(occluded === undefined ? {} : { occluded }) },
      });
      system.emitLayouts([
        drawn('mbd-a', true),
        drawn('mbd-b', false),
        { ...drawn('mbd-c'), primitives: [], derived: { formattedLabel: 'mbd-c', lodHidden: 'short-line' } },
        drawn('user-1', true),
      ]);
      await nextTick();
      // user-1 counts too: the occlusion summary covers every drawn dimension, not only external ones
      expect(state()).toBe('被遮挡 2 条 / 可见 1 条');

      radio('engineering').checked = true;
      radio('engineering').dispatchEvent(new Event('change'));
      await nextTick();
      expect(system.setDisplayMode).toHaveBeenLastCalledWith('engineering');
      expect(new URLSearchParams(window.location.search).get('mbd_mode')).toBeNull();
      expect(state()).toBe('每条尺寸照工程图样全画');

      // Browser navigation (popstate) brings the mode back in line with the URL.
      window.history.replaceState({}, '', '/?mbd_mode=inspection');
      window.dispatchEvent(new Event('popstate'));
      await nextTick();
      expect(system.setDisplayMode).toHaveBeenLastCalledWith('inspection');
      expect(radio('inspection').checked).toBe(true);
    } finally {
      window.removeEventListener('popstate', onPopstate);
      window.history.replaceState({}, '', '/');
    }
  });

  /**
   * #144：退掉按排版模式名兜底的逻辑——没有 `meta.coverage` 时（无论是单源缺省还是
   * 老后端传 `isodim_main` / `linear_mvp`），警示条一律不报不完整。
   */
  it('shows no incomplete-annotation banner when meta.coverage is absent, regardless of layoutMode', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');

    const banner = (host: HTMLElement) => host.querySelector('[data-testid="mbd-incomplete-annotation"]');
    for (const mode of ['isodim_main', 'linear_mvp', null, 'some_future_mode']) {
      useMbdDiagnosticsStore().set({
        channel: 'api',
        sourceId: '24381_145018',
        issues: [],
        skipped: [],
        layoutMode: mode,
        sources: [{
          refno: '24381_145018',
          issues: [],
          skipped: [],
          layoutMode: mode,
          notes: [],
          sourceVersion: null,
          isolines: [],
          coverage: null,
          loadError: null,
        }],
      });
      const host = mountPanel();
      await nextTick();
      expect(banner(host), `mode=${String(mode)} without coverage must not be flagged`).toBeNull();
      apps.splice(0).forEach(app => app.unmount());
      document.body.innerHTML = '';
    }
  });

  /**
   * `meta.coverage` 唯一决定「当前对象标注不完整」警示条（#144）：声明齐了管道应有的 8 种
   * 就不报，缺哪种列哪种；不带覆盖声明的包（`coverage: null`）不报；多包逐包归因。
   */
  it('reads the incomplete-annotation banner from meta.coverage per source', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');
    const full = ['linear_dim', 'angle_dim', 'label', 'leader_line', 'aid_line', 'aid_text', 'weld_mark', 'slope_mark'];
    const source = (refno: string, coverage: readonly string[] | null) => ({
      refno,
      issues: [],
      skipped: [],
      layoutMode: 'isodim_main',
      notes: [],
      sourceVersion: null,
      isolines: [],
      coverage,
      loadError: null,
    });
    const show = async (sources: ReturnType<typeof source>[]) => {
      apps.splice(0).forEach(app => app.unmount());
      document.body.innerHTML = '';
      useMbdDiagnosticsStore().set({
        channel: 'api',
        sourceId: sources.map(entry => entry.refno).join(','),
        issues: [],
        skipped: [],
        layoutMode: 'isodim_main',
        sources,
      });
      const host = mountPanel();
      await nextTick();
      return host.querySelector('[data-testid="mbd-incomplete-annotation"]');
    };

    expect(await show([source('A', full)])).toBeNull();
    expect(await show([source('C', null)])).toBeNull();

    const single = await show([source('A', full.filter(kind => kind !== 'angle_dim'))]);
    expect(single).not.toBeNull();
    expect(single!.querySelector('[data-testid="mbd-incomplete-kinds"]')!.textContent).toBe('angle_dim');
    expect(single!.textContent).not.toContain('isodim_main');

    const multi = await show([
      source('A', full),
      source('B', full.filter(kind => kind !== 'weld_mark')),
      source('C', null),
    ]);
    const rows = [...multi!.querySelectorAll('[data-incomplete-refno]')];
    expect(rows.map(row => row.getAttribute('data-incomplete-refno'))).toEqual(['B']);
    expect(rows[0]!.textContent).toContain('B：');
    expect(rows[0]!.textContent).toContain('weld_mark');
  });

  /**
   * D3：后端一次能回上百条 issue，面板默认按组截断（50 条 / 组），标题仍报全量
   * 条数，并给一个「显示全部」的显式按钮——展开前节点数必须有上限。
   */
  it('caps the rendered diagnostics and reveals the rest on demand', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: Array.from({ length: 200 }, (_, index) => ({
        id: `issue-${index}`,
        severity: 'warning' as const,
        category: 'avoidance' as const,
        message: `lane overflow ${index}`,
      })),
      skipped: [],
      layoutMode: null,
    });

    const host = mountPanel();
    await nextTick();
    const rows = () => host.querySelectorAll('[data-issue-id]').length;
    expect(rows()).toBe(50);

    const toggle = host.querySelector('[data-testid="mbd-diagnostics-toggle"]') as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent).toContain('还有 150 条');

    toggle.click();
    await nextTick();
    expect(rows()).toBe(200);
  });

  /**
   * 多 BRAN 同屏（2026-11-02）：`sources[]` 有多个包时按包分组，组头写
   * `refno · N 条诊断 · 失败/正常`；单源仍走原拍平路径，不出现分组节点。
   */
  it('groups diagnostics per BRAN only when more than one source is present', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');

    const source = (refno: string, issueCount: number, loadError: string | null = null) => ({
      refno,
      issues: Array.from({ length: issueCount }, (_, index) => ({
        id: `${refno}-issue-${index}`,
        severity: 'warning' as const,
        category: 'avoidance' as const,
        message: `lane overflow ${index}`,
      })),
      skipped: [],
      layoutMode: null,
      notes: [],
      sourceVersion: null,
      isolines: [],
      loadError,
    });

    // 单源：聚合视图拍平，没有分组节点。
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: source('24381_145018', 2).issues,
      skipped: [],
      sources: [source('24381_145018', 2)],
    });
    const single = mountPanel();
    await nextTick();
    expect(single.querySelectorAll('[data-testid="mbd-diagnostics-source"]').length).toBe(0);
    expect(single.querySelectorAll('[data-issue-id]').length).toBe(2);
    apps.splice(0).forEach(app => app.unmount());
    document.body.innerHTML = '';

    // 多源：两个分组，各自只列本包的诊断，失败的包标红。
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018,24383_91813',
      issues: [
        ...source('24381_145018', 2).issues,
        ...source('24383_91813', 1).issues,
      ],
      skipped: [],
      sources: [
        source('24381_145018', 2),
        source('24383_91813', 1, 'MBD 负载整包拒绝：1 个图元无法映射'),
      ],
    });

    const host = mountPanel();
    await nextTick();
    const groups = Array.from(
      host.querySelectorAll<HTMLDetailsElement>('[data-testid="mbd-diagnostics-source"]'),
    );
    expect(groups.map(node => node.dataset.refno)).toEqual(['24381_145018', '24383_91813']);

    const first = groups[0]!;
    expect(first.querySelector('summary')?.textContent).toContain('24381_145018 · 2 条诊断');
    expect(first.querySelector('summary')?.textContent).toContain('正常');
    expect(first.querySelectorAll('[data-issue-id]').length).toBe(2);

    const second = groups[1]!;
    expect(second.querySelector('summary')?.textContent).toContain('24383_91813 · 1 条诊断');
    expect(second.querySelector('summary')?.textContent).toContain('失败');
    expect(second.querySelectorAll('[data-issue-id]').length).toBe(1);
    expect(second.textContent).toContain('整包拒绝');
  });

  /**
   * 多源分组的截断仍按组独立：每组 50 条上限，标题报全量，隐藏条数汇总到
   * 「显示全部」按钮上。
   */
  it('caps each BRAN group independently and reports the aggregated hidden count', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');

    const manyIssues = (refno: string) =>
      Array.from({ length: 60 }, (_, index) => ({
        id: `${refno}-${index}`,
        severity: 'error' as const,
        category: 'avoidance' as const,
        message: `overflow ${index}`,
      }));
    const source = (refno: string) => ({
      refno,
      issues: manyIssues(refno),
      skipped: [],
      layoutMode: null,
      notes: [],
      sourceVersion: null,
      isolines: [],
      loadError: null,
    });

    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: 'A,B',
      issues: [...manyIssues('A'), ...manyIssues('B')],
      skipped: [],
      sources: [source('A'), source('B')],
    });

    const host = mountPanel();
    await nextTick();
    expect(host.querySelectorAll('[data-issue-id]').length).toBe(100);
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="mbd-diagnostics-toggle"]');
    expect(toggle?.textContent).toContain('还有 20 条');

    toggle!.click();
    await nextTick();
    expect(host.querySelectorAll('[data-issue-id]').length).toBe(120);
  });

  /**
   * B2：视口空白时「没有标注」与「取数失败」必须能区分——有 loadError 且一条 MBD
   * 记录都没有时，BRAN 行上挂红色角标，点一下展开诊断；有记录时不挂。
   */
  it('shows a load-failure badge only when the viewport is empty because of an error', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: [],
      skipped: [],
      loadError: 'MBD 负载整包拒绝：1 个图元无法映射',
    });

    const withRecords = mountPanel();
    await nextTick();
    expect(withRecords.querySelector('[data-testid="mbd-error-badge"]')).toBeNull();
    apps.splice(0).forEach(app => app.unmount());
    document.body.innerHTML = '';

    // 失败且一条 MBD 记录都没有 → 角标出现，点开诊断。
    system.externalRegistry.replaceSource('mbd', []);
    const empty = mountPanel();
    await nextTick();
    const badge = empty.querySelector('[data-testid="mbd-error-badge"]') as HTMLButtonElement;
    expect(badge).not.toBeNull();
    expect(badge.getAttribute('title')).toContain('整包拒绝');
    expect(empty.querySelector('[data-testid="mbd-diagnostics"]')?.hasAttribute('open')).toBe(false);

    badge.click();
    await nextTick();
    expect(empty.querySelector('[data-testid="mbd-diagnostics"]')?.hasAttribute('open')).toBe(true);
  });

  /** W3-2（T4.5）：负载带 `meta.source_version` 时标题行挂「数据 dbnum@sesno」徽标，悬停列各库；缺省不挂。 */
  it('shows the payload data version on the MBD header only when declared', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: [],
      skipped: [],
      sourceVersion: {
        dbnum: 24381,
        sesno: 145,
        databases: [
          { dbnum: 24381, sesno: 145, db_type: 'DESI' },
          { dbnum: 5054, sesno: 48, db_type: 'CATA' },
        ],
      },
    });

    const declared = mountPanel();
    await nextTick();
    const badge = declared.querySelector('[data-testid="mbd-refno"] [data-testid="mbd-source-version"]');
    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe('数据 24381@145');
    expect(badge?.getAttribute('title')).toContain('24381@145 (DESI)');
    expect(badge?.getAttribute('title')).toContain('5054@48 (CATA)');
    apps.splice(0).forEach(app => app.unmount());
    document.body.innerHTML = '';

    useMbdDiagnosticsStore().set({ channel: 'api', sourceId: '24381_145018', issues: [], skipped: [] });
    const bare = mountPanel();
    await nextTick();
    expect(bare.querySelector('[data-testid="mbd-source-version"]')).toBeNull();
  });

  it('summarizes multiple distinct design databases in the MBD source-version badge', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A,B');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: 'A,B',
      issues: [],
      skipped: [],
      sourceVersion: { dbnum: 7997, sesno: 42, databases: [{ dbnum: 7997, sesno: 42, db_type: 'DESI' }] },
      sources: [
        {
          refno: 'A',
          issues: [],
          skipped: [],
          layoutMode: 'isodim_main',
          notes: [],
          sourceVersion: { dbnum: 7997, sesno: 42, databases: [{ dbnum: 7997, sesno: 42, db_type: 'DESI' }] },
          isolines: [],
          loadError: null,
        },
        {
          refno: 'B',
          issues: [],
          skipped: [],
          layoutMode: 'em4_equi',
          notes: [],
          sourceVersion: {
            dbnum: 8000,
            sesno: 118,
            databases: [
              { dbnum: 8000, sesno: 118, db_type: 'DESI' },
              { dbnum: 7001, sesno: 12, db_type: 'CATA' },
            ],
          },
          isolines: [],
          loadError: null,
        },
      ],
    });

    const host = mountPanel();
    await nextTick();
    const badge = host.querySelector('[data-testid="mbd-refno"] [data-testid="mbd-source-version"]');
    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe('数据 7997@42 等 2 库');
    expect(badge?.getAttribute('title')).toContain('7997@42 (DESI)');
    expect(badge?.getAttribute('title')).toContain('8000@118 (DESI)');
    expect(badge?.getAttribute('title')).toContain('7001@12 (CATA)');
  });

  /**
   * W3-6（T4.6）：MBD 记录带 `isolineIndex` 时列表按直段成组——组头报编号、成员数、
   * 字高、OD（表里没有这一行就只报编号），没归属的殿后归「未分段」，组可折叠；
   * 其它来源仍按类别两分；只有表、没有任何记录带下标时不分组（表不触发分组）。
   */
  it('groups MBD records by isoline with the table facts in the header', async () => {
    const system = createSystem();
    const mbdRecord = (
      id: string,
      isolineIndex?: number,
      category?: 'annotation',
    ): ExternalDimensionRecord => ({
      id,
      source: 'mbd',
      sourceLabel: `MBD: ${id}`,
      role: 'external',
      ...(category ? { category } : {}),
      ...(isolineIndex === undefined ? {} : { isolineIndex }),
      layout: {
        id,
        role: 'external',
        labelPinned: true,
        formattedLabel: '100',
        lines: [],
        labelAnchor: [0, 0, 0],
        arrowLines: [],
      },
    });
    system.externalRegistry.replaceSource('mbd', [
      mbdRecord('weld-3', 3, 'annotation'),
      mbdRecord('dim-loose'),
      mbdRecord('dim-3', 3),
      mbdRecord('dim-0', 0),
      mbdRecord('dim-7', 7),
    ]);
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: [],
      skipped: [],
      isolines: [
        { index: 3, members: ['24381_146980', '24381_146984'], cheight_mm: 12, od_mm: 60.3 },
        { index: 0, members: ['24381_145018'], cheight_mm: 25, od_mm: 114.3 },
      ],
    });

    const host = mountPanel();
    await nextTick();
    const headers = () => [...host.querySelectorAll('[data-group]')].map(node => node.textContent?.trim());
    const rowIds = () => [...host.querySelectorAll('[data-dimension-id]')].map(node => node.getAttribute('data-dimension-id'));
    expect(headers()).toEqual([
      '用户尺寸',
      '直段 0 · 成员 1 · 字高 25 mm · OD 114.3 mm',
      '直段 3 · 成员 2 · 字高 12 mm · OD 60.3 mm',
      '直段 7',
      '未分段',
    ]);
    expect(rowIds()).toEqual(['linear-1', 'dim-0', 'dim-3', 'weld-3', 'dim-7', 'dim-loose']);

    (host.querySelector('[data-group="直段 3 · 成员 2 · 字高 12 mm · OD 60.3 mm"]') as HTMLButtonElement).click();
    await nextTick();
    expect(rowIds()).toEqual(['linear-1', 'dim-0', 'dim-7', 'dim-loose']);

    // 只有表、没有任何记录带 isolineIndex：表不触发分组，列表照旧两分，不出「未分段」空组头。
    apps.splice(0).forEach(app => app.unmount());
    document.body.innerHTML = '';
    system.externalRegistry.replaceSource('mbd', [mbdRecord('dim-loose')]);
    const tableOnly = mountPanel();
    await nextTick();
    const tableOnlyHeaders = [...tableOnly.querySelectorAll('[data-group]')]
      .map(node => node.textContent?.trim() ?? '');
    expect(tableOnlyHeaders.some(header => header === '未分段' || header.startsWith('直段'))).toBe(false);
    expect([...tableOnly.querySelectorAll('[data-dimension-id]')].map(node => node.getAttribute('data-dimension-id')))
      .toEqual(['linear-1', 'dim-loose']);
  });

  /**
   * 多 BRAN（`?mbd_refno=A,B`）时各包的直段编号空间独立，两包都能有「直段 0」。
   * 分组必须按 `(refno, index)` 复合键：否则两个 BRAN 的同号直段被合成一组，
   * 组头还会显示成其中一个源的成员数 / 字高 / OD，读起来像另一个源的元数据。
   */
  it('keeps same-numbered isolines from different BRANs in separate groups', async () => {
    const system = createSystem();
    const mbdRecord = (id: string, isolineIndex: number): ExternalDimensionRecord => ({
      id,
      source: 'mbd',
      sourceLabel: `MBD: ${id}`,
      role: 'external',
      isolineIndex,
      layout: {
        id,
        role: 'external',
        labelPinned: true,
        formattedLabel: '100',
        lines: [],
        labelAnchor: [0, 0, 0],
        arrowLines: [],
      },
    });
    system.externalRegistry.replaceSource('mbd', [
      mbdRecord('A:isoline:0:main', 0),
      mbdRecord('B:isoline:0:main', 0),
    ]);
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A,B');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: 'A,B',
      issues: [],
      skipped: [],
      isolines: [
        { index: 0, members: ['A-member'], cheight_mm: 25, od_mm: 114.3 },
        { index: 0, members: ['B-member'], cheight_mm: 12, od_mm: 60.3 },
      ],
      sources: [
        {
          refno: 'A',
          issues: [],
          skipped: [],
          layoutMode: null,
          notes: [],
          sourceVersion: null,
          isolines: [{ index: 0, members: ['A-member'], cheight_mm: 25, od_mm: 114.3 }],
          loadError: null,
        },
        {
          refno: 'B',
          issues: [],
          skipped: [],
          layoutMode: null,
          notes: [],
          sourceVersion: null,
          isolines: [{ index: 0, members: ['B-member'], cheight_mm: 12, od_mm: 60.3 }],
          loadError: null,
        },
      ],
    });

    try {
      const host = mountPanel();
      await nextTick();
      const headers = [...host.querySelectorAll('[data-group]')]
        .map(node => node.textContent?.trim() ?? '');
      // 两个「直段 0」各自成组，组头带来源前缀，元数据取自己那一份。
      expect(headers).toEqual([
        '用户尺寸',
        'A 直段 0 · 成员 1 · 字高 25 mm · OD 114.3 mm',
        'B 直段 0 · 成员 1 · 字高 12 mm · OD 60.3 mm',
      ]);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('keeps child inputs traceable without merging isolines or double counting diagnostics', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    const diagnostics = useMbdDiagnosticsStore();
    const sync = createMbdExternalSync({
      diagnostics,
      getSearch: () => '?mbd_refno=2_21,2_22,1_11,3_31,4_41&mbd_limit=4',
      emitToast: vi.fn(),
      fetchPipeData: async refno => {
        const subject = refno.startsWith('2_') ? '2_20' : refno.startsWith('1_') ? '1_10' : '3_30';
        return {
          ok: true, diagnostics: [],
          data: {
            version: 'v2', input_refno: refno, branch_refno: subject,
            annotation_type: 'em4_pipe', subject: { refno: subject.replace('_', '/'), noun: 'BRAN' },
            meta: {
              geometry_space: 'design_m', notes: [], coverage: ['linear_dim'],
              isolines: subject === '3_30' ? [] : [{
                index: 0, od_mm: subject === '2_20' ? 114.3 : 60.3, cheight_mm: 25, members: [subject],
              }],
            },
            issues: subject === '2_20' ? [{ id: 'dropped', severity: 'warning', category: 'data',
              rule_id: 'contract.invalid_primitive', message: '样本' }] : [],
            primitives: [{ kind: 'linear_dim', id: 'dim', text: '250', isoline_idx: 0,
              start: [0, 0, 0], end: [0.25, 0, 0], extension_lines: [], arrow_lines: [], label_anchor: [0.125, 0, 0] }],
          },
        };
      },
    });
    await sync.sync({ replaceExternalSource: (source, records) => system.externalRegistry.replaceSource(source, records) });
    const host = mountPanel();
    await nextTick();
    const headers = [...host.querySelectorAll('[data-group]')].map(el => el.getAttribute('data-group'));
    expect(headers).toEqual(['用户尺寸', '2_20 直段 0 · 成员 1 · 字高 25 mm · OD 114.3 mm',
      '1_10 直段 0 · 成员 1 · 字高 25 mm · OD 60.3 mm', '3_30 直段 0']);
    expect(host.querySelectorAll('[data-incomplete-refno]')).toHaveLength(3);
    expect(host.querySelector('[data-incomplete-refno="2_20"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-issue-id="dropped"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="mbd-dropped-primitives-summary"]')?.textContent).toContain('拿掉了 1 处');
    expect(host.querySelector('[data-testid="mbd-diagnostics-source"][data-refno="2_22"]')?.textContent)
      .toContain('已归并至 2_20');
    expect(host.querySelector('[data-testid="mbd-batch-limit-summary"]')?.textContent).toContain('4 / 5');
    expect(host.querySelector('[data-testid="mbd-subject-summary"]')?.textContent).toContain('3 个归属对象');
  });

  it('shows each input’s owner even without warnings, including a single child input', async () => {
    mocks.dimensionSystem.value = createSystem();
    const diagnostics = useMbdDiagnosticsStore();
    const source = (refno: string, subject: string) => ({
      refno, subject: { refno: subject, noun: 'BRAN' }, issues: [], skipped: [],
      loadError: null, sourceVersion: null, isolines: [], notes: [], layoutMode: null,
    });
    const first = source('2_21', '2/20');
    diagnostics.set({ channel: 'api', sourceId: '2_21', sources: [first], issues: [], skipped: [] });
    const host = mountPanel();
    const summary = () => host.querySelector('[data-testid="mbd-subject-summary"]');
    expect(summary()?.textContent).toContain('输入 2_21 → 归属对象 2_20');
    diagnostics.set({
      channel: 'api', sourceId: '2_21,3_31', sources: [first, source('3_31', '3_30')], issues: [], skipped: [],
    });
    await nextTick();
    summary()?.querySelector('button')!.click();
    await nextTick();
    await nextTick();
    expect(host.querySelector('[data-testid="mbd-diagnostics"]')?.hasAttribute('open')).toBe(true);
    expect(document.activeElement?.textContent).toContain('2_21 → 2_20');
    expect(host.querySelector('[data-testid="mbd-diagnostics-source"][data-refno="3_31"]')?.textContent)
      .toContain('3_31 → 3_30');
  });

  /** B3：部分显示开关只改 URL，并派发 popstate 让同步层重新拉取。 */
  it('writes ?mbd_partial=1 from the partial-display toggle', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=24381_145018');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: [],
      skipped: [],
    });

    const host = mountPanel();
    await nextTick();
    const toggle = host.querySelector('[data-testid="mbd-partial-toggle"]') as HTMLInputElement;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(false);

    const onPopstate = vi.fn();
    window.addEventListener('popstate', onPopstate);
    try {
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      await nextTick();

      expect(new URL(window.location.href).searchParams.get('mbd_partial')).toBe('1');
      expect(onPopstate).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('popstate', onPopstate);
      window.history.replaceState({}, '', '/');
    }
  });

  /**
   * B3 补：开关状态随 URL 走——面板挂载后再勾选，或浏览器前进 / 后退带来 `popstate`，
   * 勾选框与「已跳过 N 条」横幅都按当前 URL 重算，不停在挂载时读到的那一次。
   */
  it('re-reads ?mbd_partial on popstate so the toggle and the skipped banner follow the URL', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=24381_145018');
    useMbdDiagnosticsStore().set({
      channel: 'api',
      sourceId: '24381_145018',
      issues: [],
      skipped: [{ id: 'mbd-2', reason: 'degenerate arc frame' }],
    });

    const host = mountPanel();
    await nextTick();
    const toggle = () => host.querySelector('[data-testid="mbd-partial-toggle"]') as HTMLInputElement;
    const banner = () => host.querySelector('[data-testid="mbd-partial-banner"]');
    expect(toggle().checked).toBe(false);
    expect(banner()).toBeNull();

    try {
      // 页内勾选：开关只改 URL + 派发 popstate，面板自己也要听这个 popstate 回读。
      toggle().checked = true;
      toggle().dispatchEvent(new Event('change'));
      await nextTick();
      expect(new URL(window.location.href).searchParams.get('mbd_partial')).toBe('1');
      expect(toggle().checked).toBe(true);
      expect(banner()?.textContent).toContain('已跳过 1 条');

      // 浏览器后退到没有 mbd_partial 的地址：勾选框与横幅一起回到关。
      window.history.replaceState({}, '', '/?mbd_refno=24381_145018');
      window.dispatchEvent(new Event('popstate'));
      await nextTick();
      expect(toggle().checked).toBe(false);
      expect(banner()).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  /**
   * 多 BRAN（`?mbd_refno=A,B`）：URL 里每一项都要在面板上可见，否则用户没法知道
   * 当前视图到底叠了哪几个分支的标注。
   */
  it('renders one chip per BRAN in ?mbd_refno=A,B', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A,B');
    try {
      const host = mountPanel();
      await nextTick();
      expect(chips(host)).toEqual(['A', 'B']);
      expect(host.querySelector('[data-testid="mbd-refno-chips"]')).not.toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  /** 追加：草稿输入一个 BRAN，回车后进 URL 末尾并派发一次 popstate 触发重新取数。 */
  it('appends a drafted BRAN to ?mbd_refno and dispatches popstate', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A,B');
    const onPopstate = vi.fn();
    window.addEventListener('popstate', onPopstate);
    try {
      const host = mountPanel();
      await nextTick();
      const draft = draftInput(host);
      const popstatesBefore = onPopstate.mock.calls.length;

      draft.value = 'C';
      draft.dispatchEvent(new Event('input'));
      await nextTick();
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await nextTick();

      expect(new URL(window.location.href).searchParams.get('mbd_refno')).toBe('A,B,C');
      expect(onPopstate.mock.calls.length).toBe(popstatesBefore + 1);
      expect(chips(host)).toEqual(['A', 'B', 'C']);
      // 草稿清空：留着旧文本会让用户以为它还没生效。
      expect(draft.value).toBe('');
    } finally {
      window.removeEventListener('popstate', onPopstate);
      window.history.replaceState({}, '', '/');
    }
  });

  /** 重复追加已存在的 BRAN：不产生第二枚标签，也不该多一次取数（URL 与 popstate 都不动）。 */
  it('ignores a duplicated BRAN instead of adding a second chip', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A_B,B');
    const onPopstate = vi.fn();
    window.addEventListener('popstate', onPopstate);
    try {
      const host = mountPanel();
      await nextTick();
      const draft = draftInput(host);
      const popstatesBefore = onPopstate.mock.calls.length;

      // 归一化后同一个 BRAN：`A/B` 与 `A_B` 视为重复，不因写法不同就多加一枚。
      draft.value = 'A/B';
      draft.dispatchEvent(new Event('input'));
      await nextTick();
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await nextTick();

      expect(chips(host)).toEqual(['A_B', 'B']);
      expect(new URL(window.location.href).searchParams.get('mbd_refno')).toBe('A_B,B');
      expect(onPopstate.mock.calls.length).toBe(popstatesBefore);
    } finally {
      window.removeEventListener('popstate', onPopstate);
      window.history.replaceState({}, '', '/');
    }
  });

  /** 单枚标签的 × ：只摘掉这一项，其余顺序保持不变。 */
  it('removes a single BRAN from ?mbd_refno when its chip is closed', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A,B,C');
    try {
      const host = mountPanel();
      await nextTick();
      expect(chips(host)).toEqual(['A', 'B', 'C']);

      const removeB = host.querySelector<HTMLButtonElement>(
        '[data-testid="mbd-refno-chip"][data-refno="B"] [data-testid="mbd-refno-chip-remove"]',
      );
      expect(removeB).not.toBeNull();
      removeB!.click();
      await nextTick();

      expect(new URL(window.location.href).searchParams.get('mbd_refno')).toBe('A,C');
      expect(chips(host)).toEqual(['A', 'C']);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  /** 清空全部：URL 里不能留下空值参数，否则同步层会拿一个空 BRAN 去取数。 */
  it('drops the mbd_refno parameter entirely when every BRAN is cleared', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A,B');
    try {
      const host = mountPanel();
      await nextTick();
      const hide = host.querySelector<HTMLButtonElement>('[data-testid="mbd-refno-hide"]')!;
      expect(hide.disabled).toBe(false);
      hide.click();
      await nextTick();

      const search = new URL(window.location.href).searchParams;
      expect(search.has('mbd_refno')).toBe(false);
      expect(chips(host)).toEqual([]);
      expect(host.querySelector('[data-testid="mbd-refno-chips"]')).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  /** 旧链接兼容：单值 `?mbd_refno=A` 仍是一枚标签，且还能继续追加第二个。 */
  it('keeps single-value ?mbd_refno=A working as one chip that can still grow', async () => {
    const system = createSystem();
    mocks.dimensionSystem.value = system;
    window.history.replaceState({}, '', '/?mbd_refno=A');
    try {
      const host = mountPanel();
      await nextTick();
      expect(chips(host)).toEqual(['A']);

      const draft = draftInput(host);
      draft.value = 'B';
      draft.dispatchEvent(new Event('input'));
      await nextTick();
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await nextTick();

      expect(new URL(window.location.href).searchParams.get('mbd_refno')).toBe('A,B');
      expect(chips(host)).toEqual(['A', 'B']);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('lists one end reference per accepted subject and clears the summary on a source change', async () => {
    mocks.dimensionSystem.value = createSystem();
    const diagnostics = useMbdDiagnosticsStore();
    const source = {
      issues: [], skipped: [], notes: [], layoutMode: null, sourceVersion: null, isolines: [], loadError: null,
      subject: { refno: '24381/1', noun: 'BRAN' }, pipeReference: { kind: 'chord', distanceMm: 14.123 } as const,
    };
    diagnostics.set({
      channel: 'api', sourceId: 'A,B,C,D', issues: [], skipped: [],
      sources: [
        { ...source, refno: 'A' },
        { ...source, refno: 'B', deduplicatedInto: '24381_1' },
        { ...source, refno: 'C', subject: null, pipeReference: { kind: 'unset' } },
        { ...source, refno: 'D', loadError: 'error' },
      ],
    });
    const host = mountPanel();
    await nextTick();
    const rows = [...host.querySelectorAll('[data-testid="mbd-pipe-reference"]')];
    expect(rows.map(el => el.getAttribute('data-refno'))).toEqual(['24381_1', 'C']);
    expect(rows[0]!.textContent).toContain('端点直距 14.12 mm');
    expect(rows[1]!.textContent).toContain('端点未设置');
    diagnostics.clear();
    await nextTick();
    expect(host.querySelector('[data-testid="mbd-pipe-references"]')).toBeNull();
  });

  describe('show_refno geometry list', () => {
    it('tracks additions, removal and history changes until pinned or explicitly disabled', async () => {
      mocks.dimensionSystem.value = createSystem();
      window.history.replaceState({}, '', '/?show_refno=A');
      try {
        const host = mountPanel();
        await nextTick();
        expect(chips(host)).toEqual(['A']);
        const draft = host.querySelector<HTMLInputElement>('[data-testid="show-refno-draft"]')!;
        draft.value = 'B';
        draft.dispatchEvent(new Event('input'));
        await nextTick();
        host.querySelector<HTMLButtonElement>('[data-testid="show-refno-append"]')!.click();
        await nextTick();
        expect(chips(host)).toEqual(['A', 'B']);
        host.querySelector<HTMLButtonElement>('[data-testid="show-refno-chip-remove"]')!.click();
        await nextTick();
        expect(chips(host)).toEqual(['B']);
        for (const [params, expected] of [
          ['?show_refno=A,B', ['A', 'B']],
          ['?show_refno=B&mbd_refno=C', ['C']],
          ['?show_refno=B&mbd_refno=', []],
          ['?show_refno=A&mbd_auto=0', []],
          ['?show_refno=B', ['B']],
        ] as const) {
          window.history.replaceState({}, '', '/' + params);
          window.dispatchEvent(new Event('popstate'));
          await nextTick();
          expect(chips(host)).toEqual(expected);
        }
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });

    it('can hide automatic measurements and resume following the model', async () => {
      mocks.dimensionSystem.value = createSystem();
      window.history.replaceState({}, '', '/?show_refno=24381_145018');
      const host = mountPanel();
      await nextTick();
      const hide = host.querySelector<HTMLButtonElement>('[data-testid="mbd-refno-hide"]')!;
      expect(hide.disabled).toBe(false);
      hide.click();
      await nextTick();
      expect(hide.disabled).toBe(true);
      host.querySelector<HTMLButtonElement>('[data-testid="mbd-follow-model"]')!.click();
      await nextTick();
      expect(hide.disabled).toBe(false);
      expect(window.location.search).toBe('?show_refno=24381_145018');
    });

    function showChips(host: HTMLElement): string[] {
      return [...host.querySelectorAll('[data-testid="show-refno-chip"]')]
        .map(node => node.getAttribute('data-refno') ?? '');
    }

    /** 几何侧追加：只写 `show_refno`，不碰 `mbd_refno`，并派发一次 popstate 让 ViewerPanel 增量装载。 */
    it('appends a drafted BRAN to ?show_refno and dispatches popstate', async () => {
      mocks.dimensionSystem.value = createSystem();
      window.history.replaceState({}, '', '/?show_refno=24381_145018&mbd_refno=A');
      const onPopstate = vi.fn();
      window.addEventListener('popstate', onPopstate);
      try {
        const host = mountPanel();
        await nextTick();
        expect(showChips(host)).toEqual(['24381_145018']);
        const draft = host.querySelector<HTMLInputElement>('[data-testid="show-refno-draft"]')!;
        draft.value = '24383/91813';
        draft.dispatchEvent(new Event('input'));
        await nextTick();
        host.querySelector<HTMLButtonElement>('[data-testid="show-refno-append"]')!.click();
        await nextTick();

        const search = new URL(window.location.href).searchParams;
        expect(search.get('show_refno')).toBe('24381_145018,24383_91813');
        expect(search.get('mbd_refno')).toBe('A');
        expect(onPopstate).toHaveBeenCalledTimes(1);
        expect(showChips(host)).toEqual(['24381_145018', '24383_91813']);
        expect(draft.value).toBe('');
      } finally {
        window.removeEventListener('popstate', onPopstate);
        window.history.replaceState({}, '', '/');
      }
    });

    it('removes a single BRAN from ?show_refno when its chip is closed', async () => {
      mocks.dimensionSystem.value = createSystem();
      window.history.replaceState({}, '', '/?show_refno=A,B,C');
      try {
        const host = mountPanel();
        await nextTick();
        host.querySelector<HTMLButtonElement>(
          '[data-testid="show-refno-chip"][data-refno="B"] [data-testid="show-refno-chip-remove"]',
        )!.click();
        await nextTick();
        expect(new URL(window.location.href).searchParams.get('show_refno')).toBe('A,C');
        expect(showChips(host)).toEqual(['A', 'C']);
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });

    it('drops the show_refno parameter entirely on hide', async () => {
      mocks.dimensionSystem.value = createSystem();
      window.history.replaceState({}, '', '/?show_refno=A,B&mbd_refno=A');
      try {
        const host = mountPanel();
        await nextTick();
        const hide = host.querySelector<HTMLButtonElement>('[data-testid="show-refno-hide"]')!;
        expect(hide.disabled).toBe(false);
        hide.click();
        await nextTick();
        const search = new URL(window.location.href).searchParams;
        expect(search.has('show_refno')).toBe(false);
        expect(search.get('mbd_refno')).toBe('A');
        expect(host.querySelector('[data-testid="show-refno-chips"]')).toBeNull();
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });

    it('re-reads ?show_refno on popstate (browser back / forward)', async () => {
      mocks.dimensionSystem.value = createSystem();
      window.history.replaceState({}, '', '/?show_refno=A');
      try {
        const host = mountPanel();
        await nextTick();
        expect(showChips(host)).toEqual(['A']);
        window.history.replaceState({}, '', '/?show_refno=A/1,B');
        window.dispatchEvent(new Event('popstate'));
        await nextTick();
        expect(showChips(host)).toEqual(['A_1', 'B']);
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });
  });

  it('#135 在诊断面板的问题列表里同时展示 [category · rule_id] 与原因，无 rule_id 时保持 [category]', async () => {
    mocks.dimensionSystem.value = createSystem();
    const store = useMbdDiagnosticsStore();
    const issues = [
      {
        id: 'issue-0',
        severity: 'error' as const,
        category: 'data' as const,
        rule_id: 'adapter.no_members_with_geometry',
        message: 'every branch member was skipped for missing geometry',
      },
      {
        id: 'issue-1',
        severity: 'warning' as const,
        category: 'split' as const,
        message: 'missing upstream port',
      },
    ];
    store.set({
      channel: 'api',
      sourceId: '32573_1',
      issues,
      skipped: [],
      loadError: 'BRAN 32573/1 建不起可信的成员结点视图：这条支管下的管件都缺少可用几何，已全部跳过',
      sources: [{
        refno: '32573_1',
        issues,
        skipped: [],
        layoutMode: null,
        notes: [],
        sourceVersion: null,
        isolines: [],
        loadError: 'BRAN 32573/1 建不起可信的成员结点视图：这条支管下的管件都缺少可用几何，已全部跳过',
      }],
    });

    const host = mountPanel();
    await nextTick();
    host.querySelector<HTMLElement>('[data-testid="mbd-diagnostics"]')?.setAttribute('open', '');
    await nextTick();

    const diagText = host.querySelector('[data-testid="mbd-diagnostics"]')?.textContent ?? '';
    expect(diagText).toContain('[data · adapter.no_members_with_geometry] every branch member was skipped for missing geometry');
    expect(diagText).toContain('[split] missing upstream port');
  });

  describe('#136 按对象个数首屏限载前 32 个与按需加载', () => {
    it('32 个对象以内不出分批提示', async () => {
      mocks.dimensionSystem.value = createSystem();
      const upTo32 = Array.from({ length: 32 }, (_, idx) => `OBJ_${idx + 1}`).join(',');
      window.history.replaceState({}, '', `/?mbd_refno=${upTo32}`);
      try {
        const host = mountPanel();
        await nextTick();
        expect(host.querySelector('[data-testid="mbd-batch-limit"]')).toBeNull();
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });

    it('310 个对象（含楼板等非管道对象）显示「已显示 32 / 310 个对象」，支持再加载→64、全部加载→310，且换对象复位 mbd_limit', async () => {
      mocks.dimensionSystem.value = createSystem();
      const refnos = [
        '17496_108516',
        ...Array.from({ length: 309 }, (_, idx) => `24381_${140001 + idx}`),
      ];
      window.history.replaceState({}, '', `/?mbd_refno=${refnos.join(',')}`);
      const pushSpy = vi.spyOn(window.history, 'pushState');
      try {
        const host = mountPanel();
        await nextTick();

        const banner = () => host.querySelector<HTMLElement>('[data-testid="mbd-batch-limit"]');
        const summaryText = () =>
          host.querySelector('[data-testid="mbd-batch-limit-summary"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

        expect(banner()).not.toBeNull();
        expect(summaryText()).toBe('已显示 32 / 310 个对象的标注，其余 278 个按需加载');
        expect(banner()!.textContent).not.toContain('BRAN');

        // 点「再加载 32 个」→ pushState 写 mbd_limit=64，显示 64 / 310
        const loadMore = host.querySelector<HTMLButtonElement>('[data-testid="mbd-batch-load-more"]')!;
        expect(loadMore.textContent?.trim()).toBe('再加载 32 个');
        loadMore.click();
        await nextTick();
        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(new URL(window.location.href).searchParams.get('mbd_limit')).toBe('64');
        expect(summaryText()).toBe('已显示 64 / 310 个对象的标注，其余 246 个按需加载');

        // 点「全部加载」→ pushState 写 mbd_limit=all，显示 310 / 310 且按钮收起
        const loadAll = host.querySelector<HTMLButtonElement>('[data-testid="mbd-batch-load-all"]')!;
        loadAll.click();
        await nextTick();
        expect(pushSpy).toHaveBeenCalledTimes(2);
        expect(new URL(window.location.href).searchParams.get('mbd_limit')).toBe('all');
        expect(summaryText()).toBe('已显示 310 / 310 个对象的标注');
        expect(host.querySelector('[data-testid="mbd-batch-load-more"]')).toBeNull();
        expect(host.querySelector('[data-testid="mbd-batch-load-all"]')).toBeNull();

        // 切换选择（清空并换成单个对象）：地址栏不再带 mbd_limit，分批提示消失
        host.querySelector<HTMLButtonElement>('[data-testid="mbd-refno-hide"]')!.click();
        await nextTick();
        expect(new URL(window.location.href).searchParams.has('mbd_limit')).toBe(false);
        expect(banner()).toBeNull();

        window.history.replaceState({}, '', '/?mbd_refno=A,B&mbd_limit=all');
        window.dispatchEvent(new Event('popstate'));
        await nextTick();
        // 在面板删除 B 剩单个对象 A：mbd_limit 被复位删掉，且单对象不出提示
        host.querySelector<HTMLButtonElement>(
          '[data-testid="mbd-refno-chip"][data-refno="B"] [data-testid="mbd-refno-chip-remove"]',
        )!.click();
        await nextTick();
        const paramsAfterDrop = new URL(window.location.href).searchParams;
        expect(paramsAfterDrop.get('mbd_refno')).toBe('A');
        expect(paramsAfterDrop.has('mbd_limit')).toBe(false);
        expect(banner()).toBeNull();
      } finally {
        pushSpy.mockRestore();
        window.history.replaceState({}, '', '/');
      }
    });
  });

  describe('#137 多对象有一包装载失败时面板常驻标出并可点击定位', () => {
    const IDENTITY = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ] as const;

    function buildPackageWithLinearCount(refno: string, count: number, annotationType: string) {
      return {
        version: 'v2' as const,
        input_refno: refno,
        branch_refno: refno,
        annotation_type: annotationType as any,
        primitives: Array.from({ length: count }, (_, idx) => ({
          kind: 'linear_dim' as const,
          id: `${refno}:dim:${idx}`,
          start: [idx * 10, 0, 0] as const,
          end: [idx * 10 + 5, 0, 0] as const,
          text: '5',
          extension_lines: [
            { from: [idx * 10, 0, 0] as const, to: [idx * 10, 1, 0] as const },
            { from: [idx * 10 + 5, 0, 0] as const, to: [idx * 10 + 5, 1, 0] as const },
          ],
          arrow_lines: [
            { from: [idx * 10, 0, 0] as const, to: [idx * 10 + 0.5, 0.2, 0] as const },
            { from: [idx * 10 + 5, 0, 0] as const, to: [idx * 10 + 4.5, 0.2, 0] as const },
          ],
          label_anchor: [idx * 10 + 2.5, 1, 0] as const,
        })),
        meta: {
          geometry_space: 'source_mm' as const,
          source_to_design: IDENTITY,
          notes: [],
        },
        issues: [],
      };
    }

    it('任一包失败（3 成功 56+14+34=104 条 + 1 映射拒收 24383_97932）：常驻「! 1 个对象装载失败」，点开定位到失败包与中文原因', async () => {
      const system = createSystem();
      system.externalRegistry.replaceSource('mbd', []);
      mocks.dimensionSystem.value = system;
      const store = useMbdDiagnosticsStore();
      const target = {
        replaceExternalSource: (source: 'mbd' | 'pipe-information', records: readonly ExternalDimensionRecord[]) => {
          system.externalRegistry.replaceSource(source, records);
        },
      };

      window.history.replaceState(
        {},
        '',
        '/?mbd_refno=24383_93306,24384_24829,24381_46633,24383_97932',
      );
      try {
        const sync = createMbdExternalSync({
          diagnostics: store,
          getSearch: () => window.location.search,
          emitToast: mocks.emitToast,
          fetchPipeData: vi.fn(async refno => {
            if (refno === '24383_93306') {
              return { ok: true as const, data: buildPackageWithLinearCount(refno, 56, 'PipingIsometric'), diagnostics: [] };
            }
            if (refno === '24384_24829') {
              return { ok: true as const, data: buildPackageWithLinearCount(refno, 14, 'EquipmentPosition'), diagnostics: [] };
            }
            if (refno === '24381_46633') {
              return { ok: true as const, data: buildPackageWithLinearCount(refno, 34, 'WallOpening'), diagnostics: [] };
            }
            return {
              ok: true as const,
              diagnostics: [],
              data: {
                version: 'v2' as const,
                input_refno: refno,
                branch_refno: refno,
                primitives: [{
                  kind: 'angle_dim' as const,
                  id: `${refno}:angle:0`,
                  function: '安装角度',
                  text: '45°',
                  center: [12000, -8500, 3400] as const,
                  x_axis: [1, 0, 0] as const,
                  normal: [0, 0, 1] as const,
                  radius: 1e-13,
                  start_angle_deg: 0,
                  sweep_angle_deg: 45,
                  leg_lines: [],
                  label_anchor: [12000, -8500, 3400] as const,
                }],
                meta: { geometry_space: 'source_mm' as const, source_to_design: IDENTITY, notes: [] },
                issues: [],
              },
            };
          }),
        });

        await sync.sync(target);
        // 其余三包照常显示 56 + 14 + 34 = 104 条
        const mbdRecords = system.externalRegistry.snapshot.records.filter(r => r.source === 'mbd');
        expect(mbdRecords).toHaveLength(104);

        const host = mountPanel();
        await nextTick();

        const badges = host.querySelectorAll<HTMLButtonElement>('[data-testid="mbd-error-badge"]');
        expect(badges).toHaveLength(1);
        expect(badges[0]!.textContent?.trim()).toBe('! 1 个对象装载失败');
        expect(host.querySelector('[data-testid="mbd-diagnostics"]')?.hasAttribute('open')).toBe(false);

        const failedGroup = host.querySelector<HTMLDetailsElement>(
          '[data-testid="mbd-diagnostics-source"][data-refno="24383_97932"]',
        )!;
        expect(failedGroup).not.toBeNull();
        expect(failedGroup.getAttribute('data-failed')).toBe('true');
        const scrollSpy = vi.fn();
        failedGroup.scrollIntoView = scrollSpy;

        badges[0]!.click();
        await nextTick();
        await nextTick();

        expect(host.querySelector('[data-testid="mbd-diagnostics"]')?.hasAttribute('open')).toBe(true);
        expect(scrollSpy).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(failedGroup.querySelector('summary'));
        expect(failedGroup.textContent).toContain('24383_97932');
        expect(failedGroup.textContent).toContain('安装角度');
        expect(failedGroup.textContent).toContain('弧半径太小');
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });

    it('全部成功时不挂角标；全部失败时标出失败总数；单对象失败时只有一枚「! 装载失败」；混入 422 not_annotatable 时口径一致', async () => {
      const system = createSystem();
      system.externalRegistry.replaceSource('mbd', []);
      mocks.dimensionSystem.value = system;
      const store = useMbdDiagnosticsStore();

      try {
        // 1) 多对象全部成功 → 不出标记
        window.history.replaceState({}, '', '/?mbd_refno=A,B');
        store.set({
          channel: 'api',
          sourceId: 'A,B',
          issues: [],
          skipped: [],
          loadError: null,
          sources: [
            { refno: 'A', issues: [], skipped: [], layoutMode: null, notes: [], sourceVersion: null, isolines: [], loadError: null },
            { refno: 'B', issues: [], skipped: [], layoutMode: null, notes: [], sourceVersion: null, isolines: [], loadError: null },
          ],
        });
        const host = mountPanel();
        await nextTick();
        expect(host.querySelector('[data-testid="mbd-error-badge"]')).toBeNull();

        // 2) 多对象全部失败（2/2）→ 「! 2 个对象装载失败」
        store.set({
          channel: 'api',
          sourceId: 'A,B',
          issues: [],
          skipped: [],
          loadError: '2/2 个包装载失败：A — HTTP 502；B — HTTP 502',
          sources: [
            { refno: 'A', issues: [], skipped: [], layoutMode: null, notes: [], sourceVersion: null, isolines: [], loadError: 'HTTP 502' },
            { refno: 'B', issues: [], skipped: [], layoutMode: null, notes: [], sourceVersion: null, isolines: [], loadError: 'HTTP 502' },
          ],
        });
        await nextTick();
        const allFailedBadges = host.querySelectorAll('[data-testid="mbd-error-badge"]');
        expect(allFailedBadges).toHaveLength(1);
        expect(allFailedBadges[0]!.textContent?.trim()).toBe('! 2 个对象装载失败');

        // 3) 单对象失败 → 仍为同一枚「! 装载失败」，不出双标记
        window.history.replaceState({}, '', '/?mbd_refno=17496_73858');
        window.dispatchEvent(new Event('popstate'));
        store.set({
          channel: 'api',
          sourceId: '17496_73858',
          issues: [],
          skipped: [],
          loadError: 'refno 17496_73858（CMFI）是不做尺寸标注的几何/容器节点',
          sources: [{
            refno: '17496_73858',
            issues: [],
            skipped: [],
            layoutMode: null,
            notes: [],
            sourceVersion: null,
            isolines: [],
            loadError: 'refno 17496_73858（CMFI）是不做尺寸标注的几何/容器节点',
          }],
        });
        await nextTick();
        const singleBadges = host.querySelectorAll('[data-testid="mbd-error-badge"]');
        expect(singleBadges).toHaveLength(1);
        expect(singleBadges[0]!.textContent?.trim()).toBe('! 装载失败');

        // 4) 不可标注（422 not_annotatable）混在多对象里 → 与单对象判据一致，标出「! 1 个对象装载失败」并展示原文
        window.history.replaceState({}, '', '/?mbd_refno=24383_93306,17496_73858');
        window.dispatchEvent(new Event('popstate'));
        store.set({
          channel: 'api',
          sourceId: '24383_93306,17496_73858',
          issues: [],
          skipped: [],
          loadError: '1/2 个包装载失败：17496_73858 — refno 17496_73858（CMFI）是不做尺寸标注的几何/容器节点',
          sources: [
            { refno: '24383_93306', issues: [], skipped: [], layoutMode: null, notes: [], sourceVersion: null, isolines: [], loadError: null },
            {
              refno: '17496_73858',
              issues: [],
              skipped: [],
              layoutMode: null,
              notes: [],
              sourceVersion: null,
              isolines: [],
              loadError: 'refno 17496_73858（CMFI）是不做尺寸标注的几何/容器节点',
            },
          ],
        });
        await nextTick();
        const mixedBadges = host.querySelectorAll<HTMLButtonElement>('[data-testid="mbd-error-badge"]');
        expect(mixedBadges).toHaveLength(1);
        expect(mixedBadges[0]!.textContent?.trim()).toBe('! 1 个对象装载失败');
        mixedBadges[0]!.click();
        await nextTick();
        await nextTick();
        const cmfiGroup = host.querySelector('[data-testid="mbd-diagnostics-source"][data-refno="17496_73858"]')!;
        expect(cmfiGroup.textContent).toContain('refno 17496_73858（CMFI）是不做尺寸标注的几何/容器节点');
      } finally {
        window.history.replaceState({}, '', '/');
      }
    });
  });

  it('#142 「取最新」后展示已删除对象说明（不挂装载失败角标），并在标注会话与模型会话不一致时同时写明两个会话号', async () => {
    mocks.dimensionSystem.value = createSystem();
    const store = useMbdDiagnosticsStore();
    store.set({
      channel: 'api',
      sourceId: '24381_145018,17496_106465,24381_200001',
      issues: [],
      skipped: [],
      loadError: null,
      sourceVersion: {
        dbnum: 7997,
        sesno: 42,
        databases: [{ dbnum: 7997, sesno: 42, db_type: 'DESI' }],
      },
      modelSessionsByDbnum: {
        7997: 42, // 更新范围内，与标注会话一致
        8001: 10, // 更新范围外，模型停在会话 10，而标注现算读了会话 12
      },
      sources: [
        {
          refno: '24381_145018',
          issues: [],
          skipped: [],
          layoutMode: null,
          notes: [],
          sourceVersion: { dbnum: 7997, sesno: 42, databases: [{ dbnum: 7997, sesno: 42, db_type: 'DESI' }] },
          isolines: [],
          loadError: null,
        },
        {
          refno: '17496_106465',
          issues: [],
          skipped: [],
          layoutMode: null,
          notes: [],
          sourceVersion: { dbnum: 8001, sesno: 12, databases: [{ dbnum: 8001, sesno: 12, db_type: 'DESI' }] },
          isolines: [],
          loadError: null,
        },
        {
          refno: '24381_200001',
          deleted: true,
          issues: [],
          skipped: [],
          layoutMode: null,
          notes: ['对象已删除：最新会话中已不存在该对象，标注已撤下'],
          sourceVersion: null,
          isolines: [],
          loadError: null,
        },
      ],
    });

    const host = mountPanel();
    await nextTick();

    // 不挂装载失败红标
    expect(host.querySelector('[data-testid="mbd-error-badge"]')).toBeNull();
    // 顶部显示已删除说明
    const deletedNotice = host.querySelector('[data-testid="mbd-deleted-sources"]')?.textContent ?? '';
    expect(deletedNotice).toContain('24381_200001');
    expect(deletedNotice).toContain('对象已删除');

    // 7997 会话一致不报；8001 会话不一致同时写明两个会话号
    const mismatches = [...host.querySelectorAll('[data-testid="mbd-session-mismatch"]')]
      .map(el => el.textContent?.trim() ?? '');
    expect(mismatches).toEqual(['标注 8001@12 ≠ 模型 8001@10']);
  });
});

it('支管明细在 MBD 关闭时禁用定位，失败不改变选择', async () => {
  const system = createSystem();
  const origin = system.externalRegistry.snapshot.records[0]!;
  const record: ExternalDimensionRecord = {
    ...origin, mbdSubjectRefno: '1_1', layout: {
      id: origin.id, role: 'external', pipe3d: 'dimension', labelPinned: true, formattedLabel: '150',
      lines: [], labelAnchor: [0, 0, 0], arrowLines: [],
    },
  };
  system.externalRegistry.replaceSource('mbd', [record]);
  mocks.dimensionSystem.value = system;
  const host = mountPanel();
  await nextTick();
  host.querySelector<HTMLButtonElement>('[data-testid="mbd-pipes-toggle"]')?.click();
  await nextTick();
  if (!host.querySelector('[data-pipe-item]')) {
    host.querySelector<HTMLButtonElement>('[data-pipe="1_1"] .branch button.summary')?.click();
    await nextTick();
  }
  const item = () => host.querySelector<HTMLButtonElement>('[data-pipe-item]');
  expect(item()).not.toBeNull();
  system.externalRegistry.setLayerVisible('mbd', false);
  await nextTick();
  expect(item()!.disabled).toBe(true);
  expect(item()!.title).toContain('MBD');
  system.setSelection.mockClear();
  item()!.click();
  item()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(system.focusExternalDimension).not.toHaveBeenCalled();
  expect(system.setSelection).not.toHaveBeenCalled();
  system.externalRegistry.syncModelVisibility(() => false);
  system.externalRegistry.setLayerVisible('mbd', true);
  await nextTick();
  expect(item()!.disabled).toBe(true);
  expect(item()!.title).toContain('模型已隐藏');
  system.externalRegistry.syncModelVisibility(() => true);
  await nextTick();
  expect(item()!.disabled).toBe(false);
  system.focusExternalDimension.mockReturnValue(false);
  system.setSelection.mockClear();
  item()!.click();
  expect(system.focusExternalDimension).toHaveBeenCalledWith(record.id);
  expect(system.setSelection).not.toHaveBeenCalled();
});
