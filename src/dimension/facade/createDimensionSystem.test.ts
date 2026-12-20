import { describe, expect, it, vi } from 'vitest';

import { Matrix4, PerspectiveCamera } from 'three';

import { mbdV2ToExternalRecords } from '../adapters/mbdV2ExternalAnnotations';
import { createEmptyDimensionDocument } from '../domain/document';
import { exactAnchor, linearRecord } from '../domain/testFixtures';
import { DEFAULT_DIMENSION_FORMAT } from '../kernel/format';
import { createTestFont } from '../kernel/testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../kernel/theme';

import { createDimensionSystem } from './createDimensionSystem';

import type { DimensionViewerAdapter } from './createDimensionSystem';
import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { DimensionCommand } from '../domain/commands';
import type { DimensionDocumentState } from '../domain/document';
import type { DimensionAnchorResolver } from '../ports/anchorResolver';
import type { DimensionDocumentRepository } from '../ports/repository';
import type {
  DimensionCommandJournal,
  DimensionCommandJournalState,
} from '../services/commandJournal';

function createInputCanvas() {
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  const canvas = {
    addEventListener,
    removeEventListener,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 400,
      height: 400,
    }),
  } as unknown as HTMLCanvasElement;
  return { canvas, addEventListener, removeEventListener };
}

function createViewerAdapter(
  overrides: Partial<DimensionViewerAdapter> = {},
): DimensionViewerAdapter {
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.updateMatrixWorld(true);
  return {
    getCamera: () => camera,
    getDesignToWorld: () => new Matrix4(),
    getSize: () => ({ widthCssPx: 400, heightCssPx: 400, dpr: 1 }),
    requestRender: vi.fn(),
    ...overrides,
  };
}

function createMemoryJournal(initial: DimensionCommandJournalState | null = null) {
  let stored = initial;
  const journal: DimensionCommandJournal = {
    load: documentId =>
      stored && stored.documentId === documentId ? stored : null,
    append: (documentId, baseVersion, command) => {
      stored = {
        version: 1,
        documentId,
        baseVersion,
        commands: [...(stored?.commands ?? []), command],
        updatedAt: command.at,
      };
    },
    replace: (state) => {
      stored = state;
    },
    clear: () => {
      stored = null;
    },
  };
  return { journal, get: () => stored };
}

function createHarness(input: {
  repository?: DimensionDocumentRepository;
  journal?: DimensionCommandJournal;
  anchorResolver?: DimensionAnchorResolver;
  viewer?: DimensionViewerAdapter;
  onFrame?: (
    durationMs: number,
    breakdown: Readonly<{ layoutMs: number; paintMs: number }>,
  ) => void;
} = {}) {
  const inputCanvas = createInputCanvas();
  const viewer = input.viewer ?? createViewerAdapter();
  const callbacks: FrameRequestCallback[] = [];
  /**
   * Runs queued frames. W5-5 之后一次全量绘制跨若干帧（分帧写线顶点），
   * 所以默认排空队列；传 `1` 只跑一帧，用来观察分帧中间态。
   */
  const flush = (maxFrames = Number.POSITIVE_INFINITY) => {
    let frames = 0;
    while (callbacks.length > 0 && frames < maxFrames) {
      callbacks.shift()?.(performance.now());
      frames += 1;
    }
    return frames;
  };
  const promise = createDimensionSystem({
    inputCanvas: inputCanvas.canvas,
    viewer,
    journal: input.journal ?? createMemoryJournal().journal,
    context: { documentId: 'doc-1' },
    repository: input.repository,
    anchorResolver: input.anchorResolver,
    onFrame: input.onFrame,
    requestFrame: (callback) => {
      callbacks.push(callback);
      return callbacks.length;
    },
    cancelFrame: () => undefined,
    loadFont: async () => createTestFont(),
  });
  return { inputCanvas, flush, promise };
}

function documentWithRecords(
  records: DimensionDocumentState['records'],
  baseVersion = 0,
): DimensionDocumentState {
  return {
    ...createEmptyDimensionDocument({ documentId: 'doc-1' }),
    baseVersion,
    records,
  };
}

async function createdSystem(harness: ReturnType<typeof createHarness>) {
  const result = await harness.promise;
  if (!result.ok) {
    throw new Error(`expected system, got ${result.stage} failure`);
  }
  return result.system;
}

function mbdLine(id: string): ExternalDimensionRecord {
  return {
    id, source: 'mbd', sourceLabel: id, role: 'external',
    layout: {
      id, role: 'external', labelPinned: true, formattedLabel: '',
      labelAnchor: [0, -0.5, 0], arrowLines: [],
      lines: [{ from: [0, -0.5, 0], to: [0, 0.5, 0], part: 'dimension' }],
    },
  };
}

describe('createDimensionSystem', () => {
  it('正视当前 MBD 角度，返回只对原记录有效且不会改变测量值', async () => {
    const restore = vi.fn(() => true);
    const focusAnglePlane = vi.fn(() => restore);
    const viewer = createViewerAdapter({ focusAnglePlane });
    const system = await createdSystem(createHarness({ viewer }));
    const arc = { center: [1, 2, 3], normal: [0, 0, 1], radiusM: 0.04,
      startAngle: 0, endAngle: Math.PI / 2, part: 'dimension' } as const;
    const angle: ExternalDimensionRecord = {
      ...mbdLine('turn'), mbdSubjectRefno: '1_1',
      layout: { id: 'turn', role: 'external', pipe3d: 'angle', labelPinned: true,
        lines: [], arrowLines: [], labelAnchor: [1, 2, 3], formattedLabel: '90°', arcs: [arc] },
    };
    system.replaceExternalSource('mbd', [angle, mbdLine('other')]);
    expect(system.focusSelectedAnglePlane()).toBeNull();
    system.viewport.setSelection('other');
    expect(system.focusSelectedAnglePlane()).toBeNull();
    system.viewport.setSelection('turn');
    const back = system.focusSelectedAnglePlane();
    expect(focusAnglePlane).toHaveBeenCalledExactlyOnceWith(arc);
    expect(back?.()).toBe(true);
    expect(back?.()).toBe(false);
    expect(restore).toHaveBeenCalledOnce();
    expect(system.viewport.getSelection()).toBe('turn');
    expect(system.document.state.records).toHaveLength(0);
    const stale = system.focusSelectedAnglePlane();
    system.replaceExternalSource('mbd', [{ ...angle }]);
    expect(stale?.()).toBe(false);
    system.externalRegistry.setHidden('turn', true);
    expect(system.focusSelectedAnglePlane()).toBeNull();
    expect(restore).toHaveBeenCalledOnce();
    system.dispose();
    expect(system.focusSelectedAnglePlane()).toBeNull();
  });

  it('targets the measured feature instead of a displaced label and includes surface clearance', async () => {
    const focusBounds = vi.fn();
    const system = await createdSystem(createHarness({ viewer: createViewerAdapter({ focusBounds }) }));
    const layout = {
      labelAnchor: [100, 100, 100], role: 'external', labelPinned: true, formattedLabel: '6.55',
      arrowLines: [], lines: [], textHeightM: 0.004,
    } as const;
    const pipe = { ...mbdLine('short'), mbdSubjectRefno: 'pipe' };
    const records: ExternalDimensionRecord[] = [
      { ...pipe, layout: {
        ...layout, id: 'short', pipe3d: 'dimension',
        dimension3d: { from: [1, 2, 3], to: [1.00655, 2, 3], direction: [0, 1, 0], row: 34, surfaceM: 0.025 },
      } },
      { ...pipe, id: 'tag', layout: {
        ...layout, id: 'tag', pipe3d: 'tag', tag: { style: 'card', target: [1, 2, 3], lines: [{ text: 'A' }] },
      } },
      { ...pipe, id: 'slope', layout: {
        ...layout, id: 'slope', pipe3d: 'slope', lines: [{ part: 'dimension', from: [1, 2, 3], to: [2, 4, 6] }],
      } },
      { ...pipe, id: 'angle', layout: {
        ...layout, id: 'angle', pipe3d: 'angle',
        arcs: [{ center: [1, 2, 3], normal: [0, 0, 1], radiusM: 1, startAngle: 0, endAngle: 1, part: 'dimension' }],
      } },
    ];
    system.replaceExternalSource('mbd', records);
    expect(system.focusExternalDimension('short')).toBe(true);
    const { min, max } = focusBounds.mock.calls[0]![0];
    expect((min[0] + max[0]) / 2).toBeCloseTo(1.003275, 8);
    expect(min[1]).toBeLessThan(2 - 0.025);
    expect(max[1]).toBeGreaterThan(2 + 0.025);
    expect(system.focusExternalDimension('tag')).toBe(true);
    expect(focusBounds).toHaveBeenLastCalledWith({ min: [1, 2, 3], max: [1, 2, 3] });
    expect(system.focusExternalDimension('slope')).toBe(true);
    expect(focusBounds).toHaveBeenLastCalledWith({ min: [1, 2, 3], max: [2, 4, 6] });
    expect(system.focusExternalDimension('angle')).toBe(true);
    expect(focusBounds).toHaveBeenLastCalledWith({ min: [0, 1, 2], max: [2, 3, 4] });
    expect(system.focusVisiblePipes()).toBe(true);
    expect(focusBounds).toHaveBeenLastCalledWith({ min: [0, 1, 2], max: [100, 100, 100] });
    system.dispose();
  });

  it('focuses only registered visible records using their design bounds', async () => {
    const focusBounds = vi.fn();
    const harness = createHarness({ viewer: createViewerAdapter({ focusBounds }) });
    const system = await createdSystem(harness);
    system.replaceExternalSource('mbd', [mbdLine('dim')]);
    expect(system.focusExternalDimension('dim')).toBe(true);
    expect(focusBounds).toHaveBeenCalledWith({ min: [0, -0.5, 0], max: [0, 0.5, 0] });
    system.externalRegistry.setHidden('dim', true);
    expect(system.focusExternalDimension('dim')).toBe(false);
    expect(system.focusExternalDimension('missing')).toBe(false);
    system.dispose();
    expect(system.focusExternalDimension('dim')).toBe(false);
    expect(focusBounds).toHaveBeenCalledTimes(1);
  });

  it('publishes MBD geometry, SVG, style, format, hits and layout events together', async () => {
    const harness = createHarness();
    const system = await createdSystem(harness);
    const published: string[][] = [];
    system.viewport.subscribeLayouts(layouts => published.push(layouts.map(layout => layout.dimensionId)));
    system.notifyViewerChanged();
    system.replaceExternalSource('mbd', [mbdLine('old')]);
    harness.flush(1);
    expect(system.exportSvg()).not.toContain('data-dimension-id');
    expect(published).toEqual([]);
    harness.flush();
    expect(published).toEqual([['old']]);
    const oldSvg = system.exportSvg(1);
    expect(oldSvg).toContain('data-dimension-id="old"');
    system.replaceExternalSource('mbd', [mbdLine('new')]);
    system.viewport.setFormat({ ...DEFAULT_DIMENSION_FORMAT, lengthUnit: 'in' });
    system.viewport.setTheme({ ...SOLVESPACE_DIMENSION_THEME, dimensionStrokeWidthPx: 3.25 });
    harness.flush(1);
    expect(system.exportSvg(1)).toBe(oldSvg);
    expect(system.viewport.hitTest([200, 200], 1)?.dimensionId).toBe('old');
    expect(published).toEqual([['old']]);
    harness.flush();
    expect(system.viewport.hitTest([200, 200], 1)?.dimensionId).toBe('new');
    expect(system.exportSvg()).toContain('data-dimension-id="new"');
    expect(system.exportSvg()).toContain('&quot;lengthUnit&quot;:&quot;in&quot;');
    expect(system.exportSvg()).toContain('stroke-width="3.25"');
    expect(published).toEqual([['old'], ['new']]);
    system.replaceExternalSource('mbd', []);
    harness.flush();
    expect(published.at(-1)).toEqual([]);
    expect(system.exportSvg()).not.toContain('data-dimension-id');
    system.dispose();
  });

  it('picks and exports the painted records through the current camera during a source change', async () => {
    const viewer = createViewerAdapter();
    const camera = viewer.getCamera()!;
    camera.position.z = 2;
    const harness = createHarness({ viewer });
    const system = await createdSystem(harness);
    system.notifyViewerChanged();
    system.replaceExternalSource('mbd', [mbdLine('shown')]);
    harness.flush();
    expect(system.viewport.hitTest([200, 200], 2)?.dimensionId).toBe('shown');
    system.replaceExternalSource('mbd', [mbdLine('pending')]);
    harness.flush(1);
    camera.position.x = 0.4;
    system.notifyViewerChanged();
    const x = 200 - 40 / Math.tan(25 * Math.PI / 180);
    expect(system.pointer.pointerDown({ clientX: x, clientY: 200 }).consumed).toBe(true);
    expect(system.viewport.getSelection()).toBe('shown');
    expect(system.pointer.pointerDown({ clientX: 200, clientY: 200 }).consumed).toBe(false);
    expect(system.exportSvg()).toContain('data-dimension-id="shown"');
    const svg = new DOMParser().parseFromString(system.exportSvg(), 'image/svg+xml');
    expect(Number(svg.querySelector('line')?.getAttribute('x1'))).toBeCloseTo(x, 3);
    expect(system.viewport.getLayouts()[0]?.dimensionId).toBe('shown');
    harness.flush();
    expect(system.viewport.hitTest([x, 200], 1)?.dimensionId).toBe('pending');
    expect(system.exportSvg()).toContain('data-dimension-id="pending"');
    system.dispose();
  });

  it('never publishes a cancelled source and uses the display size for both SVG geometry and metadata', async () => {
    let widthCssPx = 400;
    const viewer = createViewerAdapter({
      getSize: () => ({ widthCssPx, heightCssPx: 400, dpr: 2 }),
    });
    const harness = createHarness({ viewer });
    const system = await createdSystem(harness);
    const seen: string[] = [];
    system.viewport.subscribeLayouts(layouts => seen.push(...layouts.map(layout => layout.dimensionId)));
    system.notifyViewerChanged();
    system.replaceExternalSource('mbd', [mbdLine('initial')]);
    harness.flush();
    system.replaceExternalSource('mbd', [mbdLine('abandoned')]);
    harness.flush(1);
    widthCssPx = 640;
    system.notifyViewerChanged();
    system.replaceExternalSource('mbd', [mbdLine('last')]);
    system.viewport.flushProjection();
    const svg = system.exportSvg();
    expect(svg).toContain('viewBox="0 0 640 400"');
    expect(svg).toContain('data-dimension-id="initial"');
    expect(svg).toContain('x1="320"');
    expect(system.viewport.hitTest([320, 200], 1)?.dimensionId).toBe('initial');
    harness.flush();
    expect(seen).toEqual(['initial', 'last']);
    expect(system.exportSvg()).toContain('data-dimension-id="last"');
    system.dispose();
  });

  it('keeps companion notes off the scene, hit index and SVG while their MBD dimension is hidden', async () => {
    const harness = createHarness();
    const system = await createdSystem(harness);
    const { records } = mbdV2ToExternalRecords({
      version: 'v2', input_refno: '3_1', branch_refno: '3_1',
      meta: { geometry_space: 'design_m', notes: [], cheight_mm: 50 },
      issues: [],
      primitives: [
        { kind: 'linear_dim', id: 'main', text: '1000', start: [0, 0.3, 0], end: [1, 0.3, 0],
          label_anchor: [0.5, 0.3, 0], arrow_lines: [], extension_lines: [
            { from: [0, 0, 0], to: [0, 0.3, 0] }, { from: [1, 0, 0], to: [1, 0.3, 0] },
          ] },
        { kind: 'aid_text', id: 'main:dirtext', text: 'X', position: [0, 2, 0] },
        { kind: 'aid_text', id: '3_1:adjustweld:1', text: '+50', position: [2, 2, 0] },
        { kind: 'aid_text', id: 'independent', text: 'A', position: [-2, -2, 0] },
      ],
    });
    system.replaceExternalSource('mbd', records);
    system.notifyViewerChanged();
    harness.flush();
    const ids = () => system.viewport.getLayouts().map(layout => layout.dimensionId);
    const label = system.viewport.getLayouts().find(layout => layout.dimensionId === 'main:dirtext')!.labelBounds;
    const probe = [label.x + label.width / 2, label.y + label.height / 2] as const;
    expect(system.viewport.hitTest(probe, 1)?.dimensionId).toBe('main:dirtext');
    expect(system.exportSvg()).toContain('3_1:adjustweld:1');

    system.externalRegistry.setHidden('main', true);
    harness.flush();
    expect(ids()).toEqual(['independent']);
    expect(system.viewport.hitTest(probe, 1)).toBeNull();
    expect(system.exportSvg()).not.toMatch(/main:dirtext|adjustweld/);
    system.externalRegistry.setHidden('main', false);
    harness.flush();
    expect(system.viewport.hitTest(probe, 1)?.dimensionId).toBe('main:dirtext');
    expect(system.exportSvg()).toContain('3_1:adjustweld:1');

    system.viewport.setExternalHidden('main', true);
    harness.flush();
    expect(system.externalRegistry.snapshot.hiddenByParentIds).toEqual(new Set(['main:dirtext', '3_1:adjustweld:1']));
    expect(system.viewport.isExternalHidden('main:dirtext')).toBe(true);
    expect(system.exportSvg()).not.toMatch(/main:dirtext|adjustweld/);
    system.externalRegistry.setHidden('main', false);
    harness.flush();
    expect(system.viewport.isExternalHidden('main')).toBe(false);
    expect(system.exportSvg()).toContain('main:dirtext');

    system.externalRegistry.setHidden('main:dirtext', true);
    system.externalRegistry.setHiddenMany(['main'], true);
    system.externalRegistry.setHiddenMany(['main'], false);
    harness.flush();
    expect(ids()).toEqual(['main', '3_1:adjustweld:1', 'independent']);
    expect(system.document.dirty).toBe(false);
    system.dispose();
  });

  it('hydrates the document from the repository before any paint', async () => {
    let resolveLoad!: (state: DimensionDocumentState) => void;
    const repository: DimensionDocumentRepository = {
      load: () => new Promise((resolve) => {
        resolveLoad = resolve;
      }),
      save: async state => ({ ok: true, state }),
    };
    const harness = createHarness({ repository });

    await Promise.resolve();
    // Nothing is wired before the document has loaded.
    expect(harness.inputCanvas.addEventListener).not.toHaveBeenCalled();

    resolveLoad(documentWithRecords([linearRecord()], 3));
    const system = await createdSystem(harness);

    expect(system.document.state.records.map(record => record.id))
      .toEqual(['linear-1']);
    expect(system.document.state.baseVersion).toBe(3);

    system.notifyViewerChanged();
    harness.flush();
    // The overlay is the viewport's own scene, not part of the host's
    // (ADR 0064): one painter group with its four draw objects — stroke
    // cores, stroke edges, filled arrowheads, filled tag bodies.
    expect(system.viewport.overlayScene.children).toHaveLength(1);
    expect(system.viewport.overlayScene.children[0]?.children).toHaveLength(4);
  });

  it('reports a typed document failure without mounting a canvas', async () => {
    const repository: DimensionDocumentRepository = {
      load: () => Promise.reject(new Error('backend down')),
      save: async state => ({ ok: true, state }),
    };
    const harness = createHarness({ repository });
    const result = await harness.promise;

    expect(result).toMatchObject({ ok: false, stage: 'document' });
    expect(harness.inputCanvas.addEventListener).not.toHaveBeenCalled();
  });

  it('detects journal commands without replaying them', async () => {
    const command: DimensionCommand = {
      type: 'create',
      commandId: 'cmd-recovered',
      actorId: 'owner',
      actorRole: 'designer',
      at: 5,
      record: linearRecord(),
    };
    const { journal } = createMemoryJournal({
      version: 1,
      documentId: 'doc-1',
      baseVersion: 0,
      commands: [command],
      updatedAt: 5,
    });
    const system = await createdSystem(createHarness({ journal }));

    expect(system.pendingRecoveryCommands).toHaveLength(1);
    expect(system.document.state.records).toHaveLength(0);
    expect(system.document.dirty).toBe(true);
    expect(system.hasPendingRecovery()).toBe(true);
    expect(system.getRecoveryPreview()?.state.records).toHaveLength(1);

    const preview = system.acceptRecovery();

    expect(preview?.rejected).toEqual([]);
    expect(system.document.state.records).toHaveLength(1);
    expect(system.hasPendingRecovery()).toBe(false);
  });

  it('can discard journal recovery without changing the loaded document', async () => {
    const command: DimensionCommand = {
      type: 'create',
      commandId: 'cmd-discarded',
      actorId: 'owner',
      actorRole: 'designer',
      at: 5,
      record: linearRecord(),
    };
    const memory = createMemoryJournal({
      version: 1,
      documentId: 'doc-1',
      baseVersion: 0,
      commands: [command],
      updatedAt: 5,
    });
    const system = await createdSystem(createHarness({ journal: memory.journal }));

    system.discardRecovery();

    expect(system.document.state.records).toEqual([]);
    expect(system.document.dirty).toBe(false);
    expect(memory.get()).toBeNull();
    expect(system.hasPendingRecovery()).toBe(false);
  });

  it('persists a local document while preserving undo history', async () => {
    const repository: DimensionDocumentRepository = {
      load: async () => documentWithRecords([]),
      save: async state => ({
        ok: true,
        state: { ...state, baseVersion: state.baseVersion + 1 },
      }),
    };
    const system = await createdSystem(createHarness({ repository }));
    const applied = system.document.apply({
      type: 'create',
      commandId: 'cmd-local-save',
      actorId: 'owner',
      actorRole: 'designer',
      at: 10,
      record: linearRecord({ id: 'local-save' }),
    });
    expect(applied.ok).toBe(true);

    const saved = await system.persistDocument({ preserveHistory: true });

    expect(saved).toMatchObject({ ok: true, state: { baseVersion: 1 } });
    expect(system.document.dirty).toBe(false);
    expect(system.document.canUndo).toBe(true);
    expect(system.document.state.records.map(record => record.id))
      .toEqual(['local-save']);
  });

  it('exports the current overlay as deterministic SVG geometry', async () => {
    const harness = createHarness({
      repository: {
        load: async () => documentWithRecords([linearRecord()]),
        save: async state => ({ ok: true, state }),
      },
    });
    const system = await createdSystem(harness);
    system.notifyViewerChanged();
    harness.flush();

    const svg = system.exportSvg(123);

    expect(svg).toContain('<svg');
    expect(svg).toContain('data-dimension-id="linear-1"');
    expect(svg).toContain('&quot;exportedAt&quot;:123');
    expect(svg).not.toContain('<text');
  });

  it('exports the latest external filter before the next scheduled paint', async () => {
    const harness = createHarness();
    const system = await createdSystem(harness);
    const record: ExternalDimensionRecord = {
      source: 'mbd', id: 'ext:1', sourceLabel: 'MBD', role: 'external',
      layout: { kind: 'linear', id: 'ext:1', role: 'external', labelPinned: false,
        a: [0, 0, 0], b: [1, 0, 0], placement: { offsetM: 0.2, labelT: 0.5, side: 1 } },
    };
    system.replaceExternalSource('mbd', [record]);
    system.notifyViewerChanged();
    harness.flush();
    expect(system.exportSvg()).toContain('data-dimension-id="ext:1"');
    system.externalRegistry.setMbdFilter(() => new Set());
    expect(system.exportSvg()).not.toContain('data-dimension-id="ext:1"');
    system.dispose();
  });

  it('tears down pointer and viewport exactly once', async () => {
    const harness = createHarness();
    const system = await createdSystem(harness);

    expect(harness.inputCanvas.addEventListener).toHaveBeenCalledTimes(5);
    expect(system.viewport.overlayScene.children).toHaveLength(1);
    system.dispose();
    system.dispose();

    expect(harness.inputCanvas.removeEventListener).toHaveBeenCalledTimes(5);
    expect(system.viewport.overlayScene.children).toHaveLength(0);
    system.notifyViewerChanged();
    harness.flush();
    expect(system.viewport.overlayScene.children).toHaveLength(0);
  });

  it('never lets external records touch the document', async () => {
    const harness = createHarness();
    const system = await createdSystem(harness);
    const before = system.document.state;
    const external: ExternalDimensionRecord = {
      id: 'external-1',
      source: 'mbd',
      sourceLabel: 'MBD',
      role: 'external',
      layout: {
        id: 'external-1',
        kind: 'linear',
        role: 'external',
        labelPinned: false,
        a: [0, 0, 0],
        b: [1, 0, 0],
        placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
      },
    };

    system.replaceExternalSource('mbd', [external]);

    expect(system.document.state).toBe(before);
  });

  it('skips anchor refresh when no resolver is configured', async () => {
    const system = await createdSystem(createHarness());
    await expect(system.refreshAnchors()).resolves.toEqual({
      skipped: true,
      records: 0,
      invalidated: 0,
    });
  });

  it('refreshes semantic anchors while preserving journal and undo', async () => {
    const repository: DimensionDocumentRepository = {
      load: async () => documentWithRecords([
        linearRecord({
          a: exactAnchor([0, 0, 0], {
            source: 'p-point',
            candidateId: 'candidate-1',
          }),
        }),
      ]),
      save: async state => ({ ok: true, state }),
    };
    const resolver: DimensionAnchorResolver = {
      resolveMany: async refs => refs.map(() => ({
        ok: true as const,
        anchor: { snapshot: [5, 0, 0] as const, accuracy: 'exact' as const },
      })),
    };
    const memory = createMemoryJournal();
    const system = await createdSystem(createHarness({
      repository,
      journal: memory.journal,
      anchorResolver: resolver,
    }));

    const applied = system.document.apply({
      type: 'create',
      commandId: 'cmd-user',
      actorId: 'owner',
      actorRole: 'designer',
      at: 10,
      record: linearRecord({ id: 'linear-2' }),
    });
    expect(applied.ok).toBe(true);

    const report = await system.refreshAnchors(123);

    expect(report).toEqual({ skipped: false, records: 2, invalidated: 0 });
    const refreshed = system.document.state.records
      .find(record => record.id === 'linear-1');
    expect(refreshed?.kind === 'linear' && refreshed.a.snapshot)
      .toEqual([5, 0, 0]);
    expect(system.document.canUndo).toBe(true);
    expect(memory.get()?.commands.map(command => command.commandId))
      .toEqual(['cmd-user']);
  });

  it('hands the viewer\'s component boxes and overlays to the tag placement', async () => {
    const viewer = createViewerAdapter({
      queryLayoutObstacles: vi.fn(() => []),
      getLayoutOverlays: vi.fn(() => [{ x: 300, y: 0, width: 100, height: 100 }]),
    });
    const harness = createHarness({ viewer });
    const system = await createdSystem(harness);
    const tagged: ExternalDimensionRecord = {
      id: 'tag-1',
      source: 'mbd',
      sourceLabel: 'MBD',
      role: 'external',
      category: 'annotation',
      layout: {
        id: 'tag-1',
        role: 'external',
        labelPinned: true,
        formattedLabel: 'A',
        lines: [],
        labelAnchor: [0, 0, 0],
        arrowLines: [],
        texts: [{ text: 'A', anchor: [0, 0, 0], stackIndex: 0 }],
        tag: { style: 'card', lines: [{ text: 'A' }], target: [0, 0, 0] },
      },
    };

    system.replaceExternalSource('mbd', [tagged]);
    system.notifyViewerChanged();
    for (let frames = 0; frames < 3 && system.viewport.getLayouts().length === 0; frames += 1) {
      harness.flush();
    }

    expect(system.viewport.getLayouts().map(layout => layout.dimensionId)).toEqual(['tag-1']);
    expect(viewer.queryLayoutObstacles).toHaveBeenCalledTimes(1);
    expect(viewer.getLayoutOverlays).toHaveBeenCalledTimes(1);
  });

  it('asks the viewer\'s ray cast only in inspection mode and fades what it blocks', async () => {
    const viewer = createViewerAdapter({
      isSegmentBlocked: vi.fn(() => true),
    });
    const harness = createHarness({ viewer });
    const system = await createdSystem(harness);
    const record: ExternalDimensionRecord = {
      id: 'mbd-1',
      source: 'mbd',
      sourceLabel: 'MBD',
      role: 'external',
      layout: {
        id: 'mbd-1',
        role: 'external',
        labelPinned: true,
        formattedLabel: '100',
        lines: [{ from: [-1, 0, 0], to: [1, 0, 0], part: 'dimension' }],
        labelAnchor: [0, 0, 0],
        arrowLines: [],
      },
    };
    const settle = () => {
      system.notifyViewerChanged();
      for (let frames = 0; frames < 3 && !system.viewport.getLayouts().some(l => l.primitives.length > 0); frames += 1) {
        harness.flush();
      }
    };

    // Engineering (default): never probes, never flags.
    system.replaceExternalSource('mbd', [record]);
    settle();
    expect(system.viewport.getDisplayMode()).toBe('engineering');
    expect(system.viewport.getLayouts()[0]?.derived.occluded).toBeUndefined();
    expect(viewer.isSegmentBlocked).not.toHaveBeenCalled();

    // Inspection: one cast per drawn record, from the near plane to its value text.
    system.viewport.setDisplayMode('inspection');
    for (let frames = 0; frames < 3 && system.viewport.getLayouts()[0]?.derived.occluded === undefined; frames += 1) {
      harness.flush();
    }
    expect(system.viewport.getLayouts()[0]?.derived.occluded).toBe(true);
    expect(viewer.isSegmentBlocked).toHaveBeenCalledTimes(1);
    const [from, to, toleranceM] = (viewer.isSegmentBlocked as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(to).toEqual([0, 0, 0]);
    // The near-plane point of the label's pixel lies between the camera (z = 10) and the label.
    expect(from[2]).toBeGreaterThan(0);
    expect(from[2]).toBeLessThan(10);
    expect(toleranceM).toBeGreaterThanOrEqual(0.0005);

    // Back to engineering: the flag is gone again.
    system.viewport.setDisplayMode('engineering');
    for (let frames = 0; frames < 3 && system.viewport.getLayouts()[0]?.derived.occluded !== undefined; frames += 1) {
      harness.flush();
    }
    expect(system.viewport.getLayouts()[0]?.derived.occluded).toBeUndefined();
  });

  it('switches inspection blending and SVG opacity together when the batched scene is published', async () => {
    const viewer = createViewerAdapter({ isSegmentBlocked: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
    const harness = createHarness({ viewer });
    const system = await createdSystem(harness);
    system.replaceExternalSource('mbd', [mbdLine('behind'), mbdLine('front')]);
    system.notifyViewerChanged();
    harness.flush();
    const assertMode = (inspection: boolean) => {
      const svg = new DOMParser().parseFromString(system.exportSvg(), 'image/svg+xml');
      const opacity = (id: string) => svg.querySelector(`[data-dimension-id="${id}"]`)!.getAttribute('opacity');
      const rules = SOLVESPACE_DIMENSION_THEME.inspection;
      expect(opacity('behind')).toBe(inspection ? String(rules.occludedAlpha) : null);
      expect(opacity('front')).toBe(inspection ? String(rules.visibleAlpha) : null);
      for (const part of ['lines', 'arrows', 'fills', 'line-edges']) {
        const mesh = system.viewport.overlayScene.getObjectByName(`dimension-scene-${part}`);
        expect(mesh).toMatchObject({ material: { transparent: inspection || part === 'line-edges' } });
      }
    };
    assertMode(false);
    system.viewport.setDisplayMode('inspection');
    harness.flush(1);
    assertMode(false);
    harness.flush();
    assertMode(true);
    system.viewport.setSelection('front');
    harness.flush();
    assertMode(true);
    system.viewport.setDisplayMode('engineering');
    harness.flush(1);
    assertMode(true);
    harness.flush();
    assertMode(false);
    system.dispose();
  });

  it('ignores viewer notifications while the camera is unavailable', async () => {
    const harness = createHarness({
      viewer: createViewerAdapter({ getCamera: () => null }),
    });
    const system = await createdSystem(harness);

    system.notifyViewerChanged();
    harness.flush();

    expect(system.viewport.getLayouts()).toHaveLength(0);
  });

  it('hands every viewport frame\'s timing to the host\'s observation hook (W4-1)', async () => {
    const onFrame = vi.fn();
    const harness = createHarness({ onFrame });
    const system = await createdSystem(harness);
    const record: ExternalDimensionRecord = {
      id: 'mbd-1',
      source: 'mbd',
      sourceLabel: 'MBD',
      role: 'external',
      layout: {
        id: 'mbd-1',
        role: 'external',
        labelPinned: true,
        formattedLabel: '100',
        lines: [{ from: [-1, 0, 0], to: [1, 0, 0], part: 'dimension' }],
        labelAnchor: [0, 0, 0],
        arrowLines: [],
      },
    };

    system.replaceExternalSource('mbd', [record]);
    system.notifyViewerChanged();
    for (let frames = 0; frames < 3 && system.viewport.getLayouts().length === 0; frames += 1) {
      harness.flush();
    }

    expect(system.viewport.getLayouts().map(layout => layout.dimensionId)).toEqual(['mbd-1']);
    expect(onFrame).toHaveBeenCalled();
    const [durationMs, breakdown] = onFrame.mock.calls[onFrame.mock.calls.length - 1]!;
    expect(durationMs).toBeGreaterThanOrEqual(0);
    expect(breakdown.layoutMs).toBeGreaterThanOrEqual(0);
    expect(breakdown.paintMs).toBeGreaterThanOrEqual(0);
    // Layout + paint is the whole frame: nothing is measured twice or left out.
    expect(breakdown.layoutMs + breakdown.paintMs).toBeCloseTo(durationMs, 3);
    // A full layoutViewport + paint pass names itself, so a recorder can bucket by
    // kind instead of inferring a full-layout frame from `layoutMs > 0`.
    expect(breakdown.kind).toBe('layout');
  });

  it('leaves the external registry alone and keeps the layout throttle when only the camera moves (#197)', async () => {
    const camera = new PerspectiveCamera(50, 1, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld(true);
    const onFrame = vi.fn();
    const harness = createHarness({
      viewer: createViewerAdapter({ getCamera: () => camera }),
      onFrame,
    });
    const system = await createdSystem(harness);
    const record: ExternalDimensionRecord = {
      id: 'mbd-1',
      source: 'mbd',
      sourceLabel: 'MBD',
      role: 'external',
      layout: {
        id: 'mbd-1',
        role: 'external',
        labelPinned: true,
        formattedLabel: '100',
        lines: [{ from: [-1, 0, 0], to: [1, 0, 0], part: 'dimension' }],
        labelAnchor: [0, 0, 0],
        arrowLines: [],
      },
    };

    // 18 次视角变化相隔 30 ms，按 100 ms 重排间隔最多放行五次，另计一次最终刷新。
    let clock = 1_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      system.replaceExternalSource('mbd', [record]);
      system.notifyViewerChanged();
      harness.flush();
      expect(system.viewport.getLayouts().map(layout => layout.dimensionId)).toEqual(['mbd-1']);

      const published = vi.fn();
      const unsubscribe = system.externalRegistry.subscribe(published);
      // subscribe() 会先把当前快照重放一次，不算数。
      published.mockClear();
      onFrame.mockClear();

      for (let frame = 1; frame <= 18; frame += 1) {
        clock += 30;
        camera.position.set(0.02 * frame, 0, 10);
        camera.updateMatrixWorld(true);
        system.notifyViewerChanged();
        harness.flush();
      }
      system.viewport.flushProjection();
      harness.flush();
      unsubscribe();
      expect(published).not.toHaveBeenCalled();
      const count = onFrame.mock.calls.filter(([, breakdown]) => breakdown.kind === 'layout').length;
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(6);
    } finally {
      nowSpy.mockRestore();
      system.dispose();
    }
  });
});
