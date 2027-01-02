import { describe, expect, it, vi } from 'vitest';

import {
  createGenModelV1ModelVersionSource,
  historyRowsToGeomInstQueries,
  MAX_PAGES,
  ownerMapFromHistoryRows,
  type GenModelV1VersionApi,
} from './versionSource';

import type { HistoryGeometryQueryOptions, ModelVersion } from '@/model-source/ports';

import {
  GenModelV1ApiError,
  genModelV1ModelHistoryGeometryBatch,
  unpackRefno,
  type AttributeDiffResponse,
  type AttributeHistoryResponse,
  type ElementVersionsResponse,
  type HistoryGeometryRawResult,
  type ModelVersionsResponse,
  type NodeDiffSummaryResponse,
  type NodeVersionsResponse,
  type TaskEntryDto,
} from '@/api/genModelV1Api';
import {
  HistoryQueryError,
  ModelVersionRouteUnavailableError,
  NotDeliveryUnitRootError,
} from '@/model-source/modelVersionErrors';

function response(partial: Partial<ModelVersionsResponse>): ModelVersionsResponse {
  return {
    dbnum: 7997,
    unit_refno: '24381/145018',
    unit_noun: 'BRAN',
    file_latest_sesno: 332,
    truncated: false,
    versions: [],
    ...partial,
  };
}

function elementResponse(partial: Partial<ElementVersionsResponse> = {}): ElementVersionsResponse {
  return {
    dbnum: 8000,
    refno: '24384/23262',
    noun: 'FTUB',
    unit_root: '24384/23257',
    unit_noun: 'BRAN',
    file_latest_sesno: 633,
    truncated: false,
    versions: [],
    ...partial,
  };
}

function attributeHistoryResponse(partial: Partial<AttributeHistoryResponse> = {}): AttributeHistoryResponse {
  return {
    dbnum: 8000,
    refno: '24384/23262',
    noun: 'FTUB',
    unit_root: '24384/23257',
    unit_noun: 'BRAN',
    file_latest_sesno: 636,
    truncated: false,
    entries: [],
    ...partial,
  };
}

function attributeDiffResponse(partial: Partial<AttributeDiffResponse> = {}): AttributeDiffResponse {
  return {
    dbnum: 8000,
    refno: '24384/23262',
    noun: 'FTUB',
    unit_root: '24384/23257',
    unit_noun: 'BRAN',
    file_latest_sesno: 636,
    a: 573,
    b: 626,
    kind: 'modified',
    impact: 'placement',
    changed_count: 0,
    changes: [],
    ...partial,
  };
}

function diffSummaryResponse(partial: Partial<NodeDiffSummaryResponse> = {}): NodeDiffSummaryResponse {
  return {
    dbnum: 8000,
    refno: '24384/23257',
    noun: 'BRAN',
    scope: 'subtree',
    a: 573,
    b: 626,
    units: { changed: 1, unchanged: 0, total: 1, complete: true },
    elements: { added: 0, deleted: 0, modified: 1, noop: 1 },
    groups: [],
    needs_confirm: false,
    estimated_projections: 2,
    confirm_threshold_units: 20,
    ...partial,
  };
}

function nodeVersionsResponse(partial: Partial<NodeVersionsResponse> = {}): NodeVersionsResponse {
  return {
    dbnum: 8000,
    refno: '24384/22399',
    noun: 'SITE',
    scope: 'subtree',
    unit_root: null,
    unit_noun: null,
    file_latest_sesno: 639,
    truncated: false,
    versions: [],
    ...partial,
  };
}

function api(overrides: Partial<GenModelV1VersionApi> = {}): GenModelV1VersionApi {
  return {
    listVersions: vi.fn(async () => response({})),
    listElementVersions: vi.fn(async () => elementResponse()),
    attributeHistory: vi.fn(async () => attributeHistoryResponse()),
    attributeDiff: vi.fn(async () => attributeDiffResponse()),
    nodeVersions: vi.fn(async () => nodeVersionsResponse()),
    diffSummary: vi.fn(async () => diffSummaryResponse()),
    historyGenerate: vi.fn(async () => ({ task_id: 't-1' })),
    taskGet: vi.fn(async () => ({ task_id: 't-1', kind: 'model-history', state: 'succeeded', result: { snapshot_key: '24381_145018@66' } }) as TaskEntryDto),
    historyQuery: vi.fn(async () => []) as unknown as GenModelV1VersionApi['historyQuery'],
    historyDelete: vi.fn(async () => ({ snapshot_key: '24381_145018@66', status: 'deleted' })),
    sleep: vi.fn(async () => {}),
    now: () => 0,
    ...overrides,
  };
}

describe('genModelV1 ModelVersionSource', () => {
  it('listVersions 把服务端行映成 ModelVersion（无资产字段），refno 归一成 a_b 发给服务端', async () => {
    const listVersions = vi.fn(async () => response({
      versions: [
        { sesno: 66, session_time: '2022-11-16T09:19:47+00:00', impact_kind: 'delivery' },
        { sesno: 120, session_time: null, impact_kind: 'placement' },
      ],
    }));
    const source = createGenModelV1ModelVersionSource(api({ listVersions }));

    const versions = await source.listVersions(7997, '24381/145018');

    expect(listVersions).toHaveBeenCalledWith({ dbnum: 7997, refno: '24381_145018', sinceSesno: undefined });
    expect(versions).toEqual([
      { dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 66, sessionTime: '2022-11-16T09:19:47+00:00', impactKind: 'delivery' },
      { dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 120, sessionTime: null, impactKind: 'placement' },
    ]);
    expect(versions[0]).not.toHaveProperty('geometryKey');
  });

  it('listElementVersions 给出构件自身与所属单元两列，refno 归一成 a_b', async () => {
    const listElementVersions = vi.fn(async () => elementResponse({
      versions: [
        // 单元变了、构件自己没变：左列 null——「邻居带着我变」那一档
        { sesno: 573, session_time: '2026-09-13T16:19:46+08:00', element_impact: null, unit_impact: 'mesh' },
        { sesno: 626, session_time: '2026-09-18T19:31:48+08:00', element_impact: 'mesh', unit_impact: 'mesh' },
      ],
    }));
    const source = createGenModelV1ModelVersionSource(api({ listElementVersions }));

    const timeline = await source.listElementVersions(8000, '24384/23262');

    expect(listElementVersions).toHaveBeenCalledWith({ dbnum: 8000, refno: '24384_23262', sinceSesno: undefined });
    expect(timeline).toEqual({
      dbnum: 8000,
      refno: '24384_23262',
      noun: 'FTUB',
      unitRefno: '24384_23257',
      unitNoun: 'BRAN',
      unitColumnOnly: false,
      versions: [
        { sesno: 573, sessionTime: '2026-09-13T16:19:46+08:00', elementImpact: null, unitImpact: 'mesh' },
        { sesno: 626, sessionTime: '2026-09-18T19:31:48+08:00', elementImpact: 'mesh', unitImpact: 'mesh' },
      ],
    });
  });

  it('listElementVersions 在没有 element/versions 路由的旧服务端上回落到单元表（只剩单元那一列）', async () => {
    const listElementVersions = vi.fn(async () => {
      // 路由不存在：axum 的 404 没有错误信封，客户端按状态码回落成 not_found
      throw new GenModelV1ApiError({ code: 'not_found', status: 404, path: '/api/v1/element/versions', message: 'HTTP 404 Not Found' });
    });
    const listVersions = vi.fn(async () => response({
      versions: [
        { sesno: 66, session_time: null, impact_kind: 'delivery' },
        { sesno: 120, session_time: null, impact_kind: 'mesh' },
      ],
    }));
    const source = createGenModelV1ModelVersionSource(api({ listElementVersions, listVersions }));

    const timeline = await source.listElementVersions(7997, '24381_145018');

    expect(timeline.unitColumnOnly).toBe(true);
    expect(timeline.unitRefno).toBe('24381_145018');
    expect(timeline.versions).toEqual([
      { sesno: 66, sessionTime: null, elementImpact: null, unitImpact: 'delivery' },
      { sesno: 120, sessionTime: null, elementImpact: null, unitImpact: 'mesh' },
    ]);
  });

  it('listElementVersions 不把服务端自己答的 404（REFNO_NOT_FOUND）当成缺路由', async () => {
    const listElementVersions = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'REFNO_NOT_FOUND' as never, status: 404, path: '/api/v1/element/versions', message: '整条链上都没有 24384/999999' });
    });
    const listVersions = vi.fn(async () => response({}));
    const source = createGenModelV1ModelVersionSource(api({ listElementVersions, listVersions }));

    await expect(source.listElementVersions(8000, '24384_999999')).rejects.toThrow('整条链上都没有');
    expect(listVersions).not.toHaveBeenCalled();
  });

  it('listVersions 在没有 model/versions 路由的旧服务端（ADR-081 之前）上抛 ModelVersionRouteUnavailableError，不是裸 HTTP 404；服务端自己答的 404 原样抛', async () => {
    const missingRoute = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'not_found', status: 404, path: '/api/v1/model/versions', message: 'HTTP 404 Not Found' });
    });
    const source = createGenModelV1ModelVersionSource(api({ listVersions: missingRoute }));

    const error = await source.listVersions(7997, '24381_145018').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelVersionRouteUnavailableError);
    expect((error as ModelVersionRouteUnavailableError).route).toBe('model/versions');
    expect((error as Error).message).not.toContain('HTTP 404');
    expect(missingRoute).toHaveBeenCalledTimes(1);

    const refnoMissing = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'REFNO_NOT_FOUND' as never, status: 404, path: '/api/v1/model/versions', message: '整条链上都没有 24381/999999' });
    });
    await expect(createGenModelV1ModelVersionSource(api({ listVersions: refnoMissing })).listVersions(7997, '24381_999999'))
      .rejects.toThrow('整条链上都没有');
  });

  it('listElementVersions：element/versions 与 model/versions 都没有（线上 0.1.27 c04a9e558 那种旧构建）→ 回落里同一个 ModelVersionRouteUnavailableError(model/versions)', async () => {
    const missing = (path: string) => vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'not_found', status: 404, path, message: 'HTTP 404 Not Found' });
    });
    const listElementVersions = missing('/api/v1/element/versions');
    const listVersions = missing('/api/v1/model/versions');
    const source = createGenModelV1ModelVersionSource(api({ listElementVersions, listVersions }));

    const error = await source.listElementVersions(8000, '24384_23262').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelVersionRouteUnavailableError);
    expect((error as ModelVersionRouteUnavailableError).route).toBe('model/versions');
    expect(listElementVersions).toHaveBeenCalledTimes(1);
    expect(listVersions).toHaveBeenCalledTimes(1);
  });

  it('truncated 时按最后一条 sesno 作 since_sesno 连续拉到全表（Q17）', async () => {
    const pages = [
      response({ truncated: true, versions: [{ sesno: 1, session_time: null, impact_kind: 'delivery' }, { sesno: 5, session_time: null, impact_kind: 'mesh' }] }),
      response({ truncated: true, versions: [{ sesno: 9, session_time: null, impact_kind: 'noop' }] }),
      response({ truncated: false, versions: [{ sesno: 12, session_time: null, impact_kind: 'tombstone' }] }),
    ];
    const listVersions = vi.fn(async () => pages.shift() ?? response({}));
    const source = createGenModelV1ModelVersionSource(api({ listVersions }));

    const versions = await source.listVersions(7997, '24381_145018');

    expect(versions.map((v) => v.sesno)).toEqual([1, 5, 9, 12]);
    expect(listVersions.mock.calls.map((call) => (call as unknown as [{ sinceSesno?: number }])[0].sinceSesno)).toEqual([undefined, 5, 9]);
  });

  it('页数超过上限就放弃，不无限拉', async () => {
    const listVersions = vi.fn(async () => response({ truncated: true, versions: [{ sesno: 1, session_time: null, impact_kind: 'noop' }] }));
    const source = createGenModelV1ModelVersionSource(api({ listVersions }));

    await expect(source.listVersions(7997, '24381_145018')).rejects.toThrow(`${MAX_PAGES} 页`);
    expect(listVersions).toHaveBeenCalledTimes(MAX_PAGES);
  });

  it('422 NOT_A_DELIVERY_UNIT_ROOT 翻成 NotDeliveryUnitRootError，noun 与类型集来自 detail（Q6）', async () => {
    const listVersions = vi.fn(async () => {
      throw new GenModelV1ApiError({
        code: 'NOT_A_DELIVERY_UNIT_ROOT',
        status: 422,
        path: '/api/v1/model/versions',
        message: 'not a unit root',
        detail: { noun: 'ZONE', delivery_unit_types: ['BRAN', 'HANG', 'SUPPO', 'EQUI'] },
      });
    });
    const source = createGenModelV1ModelVersionSource(api({ listVersions }));

    const error = await source.listVersions(7997, '24381_1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotDeliveryUnitRootError);
    expect((error as NotDeliveryUnitRootError).noun).toBe('ZONE');
    expect((error as NotDeliveryUnitRootError).deliveryUnitTypes).toEqual(['BRAN', 'HANG', 'SUPPO', 'EQUI']);
    expect((error as Error).message).toContain('BRAN / HANG / SUPPO / EQUI');
  });

  it('loadVersion：generate → 轮询到 succeeded → instances + tubes → InstanceEntry，release 即 DELETE 快照', async () => {
    const states: TaskEntryDto[] = [
      { task_id: 't-1', kind: 'model-history', state: 'running' },
      { task_id: 't-1', kind: 'model-history', state: 'succeeded', result: { snapshot_key: '24381_145018@66' } },
    ];
    const taskGet = vi.fn(async () => states.shift()!);
    const historyQuery = vi.fn(async (_key: string, tool: string) => {
      if (tool === 'instances') {
        return [{
          id: 'r1', snapshot_key: '24381_145018@66', dbnum: 7997, generic: 'VALV', source_refno: '24381_145020',
          mesh_id: 'm-valve', booled: true,
          anc: [24381 * 2 ** 32 + 145020, 24381 * 2 ** 32 + 145018],
          world_bounds: { mins: [0, 0, 0], maxs: [1, 1, 1] },
          world_transform: { translation: [10, 20, 30], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        }];
      }
      return [{
        id: 'r2', snapshot_key: '24381_145018@66', dbnum: 7997, container_refno: '24381_145018', source_refno: '24381_145018',
        leave_refno: '24381_145020', arrive_refno: '24381_145021', mesh_id: 'm-tube', invalid: false,
        world_bounds: null,
        world_transform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 5] },
      }];
    }) as unknown as GenModelV1VersionApi['historyQuery'];
    const historyDelete = vi.fn(async () => ({ snapshot_key: '24381_145018@66', status: 'deleted' }));
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const source = createGenModelV1ModelVersionSource(api({ taskGet, historyQuery, historyDelete, historyGenerate }));

    const geometry = await source.loadVersion({
      dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 66, sessionTime: null, impactKind: 'mesh',
    });

    expect(historyGenerate).toHaveBeenCalledWith({ dbnum: 7997, refno: '24381_145018', sesno: 66 }, { signal: undefined });
    expect(taskGet).toHaveBeenCalledTimes(2);
    expect(historyQuery).toHaveBeenCalledWith('24381_145018@66', 'instances', { signal: undefined });
    expect(historyQuery).toHaveBeenCalledWith('24381_145018@66', 'tubes', { signal: undefined });
    expect(geometry.refnos.sort()).toEqual(['24381_145018', '24381_145020']);

    const valve = geometry.entries.get('24381_145020')!;
    expect(valve).toHaveLength(1);
    expect(valve[0]!.geo_hash).toBe('m-valve');
    expect(valve[0]!.matrix.slice(12, 15)).toEqual([10, 20, 30]);
    expect(valve[0]!.uniforms).toMatchObject({ refno: '24381_145020', noun: 'VALV', owner_refno: '24381_145018', has_neg: true, is_tubi: false });

    const tube = geometry.entries.get('24381_145018')!;
    expect(tube[0]!.geo_hash).toBe('m-tube');
    expect(tube[0]!.uniforms).toMatchObject({ noun: 'TUBI', is_tubi: true, owner_noun: 'BRAN' });
    expect(geometry.ownerByRefno?.get('24381_145020')).toBe('24381_145018');

    await geometry.release();
    await geometry.release();
    expect(historyDelete).toHaveBeenCalledTimes(1);
    expect(historyDelete).toHaveBeenCalledWith('24381_145018@66');
  });

  it('tombstone 版本不打后端，回空几何', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate }));

    const geometry = await source.loadVersion({
      dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 604, sessionTime: null, impactKind: 'tombstone',
    });

    expect(geometry.refnos).toEqual([]);
    expect(geometry.entries.size).toBe(0);
    expect(historyGenerate).not.toHaveBeenCalled();
  });

  it('任务 failed 时带出服务端 code / message', async () => {
    const taskGet = vi.fn(async () => ({
      task_id: 't-1', kind: 'model-history', state: 'failed',
      result: { code: 'REFNO_NOT_FOUND_AT_SESSION', message: 'root 24381/145018 is not in session 3' },
    }) as TaskEntryDto);
    const source = createGenModelV1ModelVersionSource(api({ taskGet }));

    await expect(source.loadVersion({
      dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 3, sessionTime: null, impactKind: 'mesh',
    })).rejects.toThrow('REFNO_NOT_FOUND_AT_SESSION: root 24381/145018 is not in session 3');
  });

  it('轮询超过预算就放弃', async () => {
    let clock = 0;
    const taskGet = vi.fn(async () => ({ task_id: 't-1', kind: 'model-history', state: 'running' }) as TaskEntryDto);
    const source = createGenModelV1ModelVersionSource(api({
      taskGet,
      now: () => clock,
      sleep: vi.fn(async () => { clock += 200_000; }),
    }));

    await expect(source.loadVersion({
      dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 66, sessionTime: null, impactKind: 'mesh',
    })).rejects.toThrow('仍未完成');
  });

  it('attributesAt：拿几何句柄（snapshot_key）打 history/query tool=attributes { refno: a/b }，行映成属性面板同型', async () => {
    const historyQuery = vi.fn(async (_key: string, tool: string) => {
      if (tool === 'attributes') {
        return {
          snapshot_key: '24381_145018@66', dbnum: 7997, sesno: 66, refno: '24381/145019', exists: true, noun: 'ELBO',
          attributes: [
            { name: 'NAME', value_type: 'string', display: '/P1', is_unset: false, editable: true, is_uda: false },
            { name: 'ANGL', value_type: 'real', display: '90', is_unset: false, editable: true, is_uda: false },
            { name: 'DESC', value_type: 'string', display: '', is_unset: true, editable: true, is_uda: false },
          ],
        };
      }
      return [];
    }) as unknown as GenModelV1VersionApi['historyQuery'];
    const source = createGenModelV1ModelVersionSource(api({ historyQuery }));
    const geometry = await source.loadVersion({
      dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 66, sessionTime: null, impactKind: 'mesh',
    });
    expect(geometry.handle).toBe('24381_145018@66');

    const side = await source.attributesAt(geometry, '24381_145019');
    expect(historyQuery).toHaveBeenLastCalledWith('24381_145018@66', 'attributes', expect.objectContaining({ arguments: { refno: '24381/145019' } }));
    expect(side).toEqual({
      sesno: 66,
      exists: true,
      noun: 'ELBO',
      attributes: [
        { name: 'NAME', valueType: 'string', display: '/P1', isUnset: false, isUda: false },
        { name: 'ANGL', valueType: 'real', display: '90', isUnset: false, isUda: false },
        { name: 'DESC', valueType: 'string', display: '', isUnset: true, isUda: false },
      ],
    });
  });

  it('attributesAt：tombstone（没有句柄）不打后端，直接回 exists:false', async () => {
    const historyQuery = vi.fn(async () => []) as unknown as GenModelV1VersionApi['historyQuery'];
    const source = createGenModelV1ModelVersionSource(api({ historyQuery }));
    const geometry = await source.loadVersion({
      dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 604, sessionTime: null, impactKind: 'tombstone',
    });
    await expect(source.attributesAt(geometry, '24381_145019')).resolves.toEqual({ sesno: 0, exists: false, noun: null, attributes: [] });
    expect(historyQuery).not.toHaveBeenCalled();
  });

  it('ownerMapFromHistoryRows：anc（自身 → 顶层，打包 refno）拆成逐级直接属主表', () => {
    const pack = (w0: number, w1: number) => w0 * 2 ** 32 + w1;
    const owners = ownerMapFromHistoryRows([
      { anc: [pack(24384, 26481), pack(24384, 26480), pack(24384, 100)] }, // BOX → EQUI → ZONE
      { anc: [pack(24384, 26482), pack(24384, 26480)] }, // 另一件成员 → EQUI（链短一截，不覆盖已知的 EQUI → ZONE）
      { anc: [] },
      {},
    ]);
    expect(owners.get('24384_26481')).toBe('24384_26480');
    expect(owners.get('24384_26482')).toBe('24384_26480');
    expect(owners.get('24384_26480')).toBe('24384_100');
    expect(owners.has('24384_100')).toBe(false);
    expect(unpackRefno(pack(24384, 26481))).toBe('24384_26481');
    expect(unpackRefno(-1)).toBe('');
    expect(unpackRefno('x')).toBe('');
  });

  it('historyRowsToGeomInstQueries：规范基本体保留 local_transform、烘焙件用单位阵并标 has_neg', () => {
    const items = historyRowsToGeomInstQueries('24381_145018', [
      {
        id: 'a', snapshot_key: 'k', dbnum: 7997, generic: 'ELBO', source_refno: '24381_1', mesh_id: 'prim', booled: false,
        primitive_key: 'cyl', local_transform: { translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        world_bounds: null, world_transform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      },
      {
        id: 'b', snapshot_key: 'k', dbnum: 7997, generic: 'FLAN', source_refno: '24381_2', mesh_id: 'baked', booled: true,
        world_bounds: null, world_transform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      },
      { id: 'c', snapshot_key: 'k', dbnum: 7997, generic: 'X', source_refno: '24381_3', mesh_id: '', world_bounds: null, world_transform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } },
    ], []);

    expect(items.map((item) => item.refno)).toEqual(['24381_1', '24381_2']);
    expect(items[0]!.insts[0]!.transform.translation).toEqual([1, 2, 3]);
    expect(items[0]!.has_neg).toBe(false);
    expect(items[1]!.insts[0]!.transform.translation).toEqual([0, 0, 0]);
    expect(items[1]!.has_neg).toBe(true);
    expect(items.every((item) => item.owner === '24381_145018')).toBe(true);
  });

  it('attributeHistory：行映成端口形状（refno 归一 a_b、成员 / owner 也归一），truncated 时按最后一条连续拉', async () => {
    const attributeHistory = vi.fn()
      .mockResolvedValueOnce(attributeHistoryResponse({
        truncated: true,
        entries: [{
          sesno: 5, session_time: '2026-07-02T09:00:00+08:00', user: 'dpc', comment: '初始交付', kind: 'created',
          impact: 'delivery', changed_count: 0, changes: [],
        }],
      }))
      .mockResolvedValueOnce(attributeHistoryResponse({
        entries: [{
          sesno: 626, session_time: '2026-09-18T19:31:48+08:00', user: 'dpc', comment: 'up 500mm', kind: 'modified',
          impact: 'mesh', changed_count: 3,
          changes: [{ name: 'POS', value_type: 'vec3', before: '10887, 12332, 2900', after: '10887, 12332, 3400', stamp: false },
            { name: 'CACHID', value_type: 'int', before: '41', after: '42', stamp: true }],
          members: { added: ['24384/9'], removed: [], reordered: false },
          owner: ['24384/1', '24384/2'],
        }],
      }));
    const source = createGenModelV1ModelVersionSource(api({ attributeHistory }));

    const history = await source.attributeHistory(8000, '24384/23262');

    expect(attributeHistory.mock.calls.map(([req]) => (req as { sinceSesno?: number }).sinceSesno)).toEqual([undefined, 5]);
    expect(history.refno).toBe('24384_23262');
    expect(history.unitRefno).toBe('24384_23257');
    expect(history.entries.map((entry) => entry.sesno)).toEqual([5, 626]);
    expect(history.entries[1]).toMatchObject({
      user: 'dpc', comment: 'up 500mm', kind: 'modified', impact: 'mesh', changedCount: 3,
      members: { added: ['24384_9'], removed: [], reordered: false },
      owner: ['24384_1', '24384_2'],
    });
    expect(history.entries[1]!.changes[1]).toEqual({ name: 'CACHID', valueType: 'int', before: '41', after: '42', stamp: true });
    expect(history.entries[0]!.members).toBeNull();
  });

  it('attributeHistory / diffSummary：旧服务端没有这条路由（无信封 404）→ ModelVersionRouteUnavailableError，带信封的 404 原样抛', async () => {
    const missing = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'not_found', status: 404, path: '/api/v1/node/diff-summary', message: 'HTTP 404 Not Found' });
    });
    const source = createGenModelV1ModelVersionSource(api({ attributeHistory: missing as never, diffSummary: missing as never }));

    await expect(source.attributeHistory(8000, '24384_23262')).rejects.toBeInstanceOf(ModelVersionRouteUnavailableError);
    await expect(source.diffSummary(8000, '24384_23257', 573, 626, 'subtree')).rejects.toBeInstanceOf(ModelVersionRouteUnavailableError);

    const real404 = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'SESSION_NOT_FOUND' as never, status: 404, path: '/api/v1/node/diff-summary', message: '会话 9 不在链上' });
    });
    const strict = createGenModelV1ModelVersionSource(api({ diffSummary: real404 as never }));
    await expect(strict.diffSummary(8000, '24384_23257', 9, 626, 'self')).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND' });
  });

  it('attributeDiff：回执映成端口形状（refno / unit / 成员 / owner 归一 a_b、attributes_unavailable → null），旧服务端无路由 → ModelVersionRouteUnavailableError', async () => {
    const attributeDiff = vi.fn().mockResolvedValue(attributeDiffResponse({
      kind: 'modified',
      impact: 'placement',
      changed_count: 2,
      changes: [{ name: 'POS', value_type: 'vec3', before: '10887, 12332, 2900', after: '10887, 12332, 3400', stamp: false }],
      members: { added: ['24384/9'], removed: ['24384/8'], reordered: true },
      owner: ['24384/1', '24384/2'],
      warnings: ['w1'],
    }));
    const source = createGenModelV1ModelVersionSource(api({ attributeDiff }));

    const diff = await source.attributeDiff(8000, '24384/23262', 573, 626);

    // 发给服务端的 refno 归一成 a_b
    expect(attributeDiff.mock.calls.map(([req]) => req)[0]).toMatchObject({ dbnum: 8000, refno: '24384_23262', a: 573, b: 626 });
    expect(diff).toMatchObject({
      refno: '24384_23262',
      unitRefno: '24384_23257',
      unitNoun: 'BRAN',
      kind: 'modified',
      impact: 'placement',
      changedCount: 2,
      members: { added: ['24384_9'], removed: ['24384_8'], reordered: true },
      owner: ['24384_1', '24384_2'],
      attributesUnavailable: null,
      warnings: ['w1'],
    });

    // 旧服务端没有这条路由（无信封 404）→ 回落信号
    const missing = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'not_found', status: 404, path: '/api/v1/element/attribute-diff', message: 'HTTP 404 Not Found' });
    });
    const stale = createGenModelV1ModelVersionSource(api({ attributeDiff: missing as never }));
    await expect(stale.attributeDiff(8000, '24384_23262', 573, 626)).rejects.toBeInstanceOf(ModelVersionRouteUnavailableError);
  });

  it('listNodeVersions：行映成端口形状（impact / self_impact / 两格单元数），scope 原样发给服务端，truncated 时按最后一条连续拉', async () => {
    const nodeVersions = vi.fn()
      .mockResolvedValueOnce(nodeVersionsResponse({
        truncated: true,
        versions: [
          { sesno: 444, session_time: '2026-09-01T00:00:00+08:00', impact: 'delivery', self_impact: 'delivery', units_changed: 449, units_touched: 449 },
          { sesno: 618, session_time: null, impact: 'mesh', self_impact: null, units_changed: 1, units_touched: 2 },
        ],
      }))
      .mockResolvedValueOnce(nodeVersionsResponse({
        versions: [{ sesno: 628, session_time: 't628', impact: 'mesh', self_impact: null, units_changed: 2, units_touched: 2 }],
      }));
    const source = createGenModelV1ModelVersionSource(api({ nodeVersions }));

    const table = await source.listNodeVersions(8000, '24384/22399', 'subtree');

    expect(nodeVersions).toHaveBeenNthCalledWith(1, { dbnum: 8000, refno: '24384_22399', scope: 'subtree', sinceSesno: undefined }, { signal: undefined });
    expect(nodeVersions).toHaveBeenNthCalledWith(2, { dbnum: 8000, refno: '24384_22399', scope: 'subtree', sinceSesno: 618 }, { signal: undefined });
    expect(table).toMatchObject({ dbnum: 8000, refno: '24384_22399', noun: 'SITE', scope: 'subtree', unitRefno: null, unitNoun: null });
    expect(table.versions).toEqual([
      { sesno: 444, sessionTime: '2026-09-01T00:00:00+08:00', impact: 'delivery', selfImpact: 'delivery', unitsChanged: 449, unitsTouched: 449 },
      { sesno: 618, sessionTime: null, impact: 'mesh', selfImpact: null, unitsChanged: 1, unitsTouched: 2 },
      { sesno: 628, sessionTime: 't628', impact: 'mesh', selfImpact: null, unitsChanged: 2, unitsTouched: 2 },
    ]);

    // 构件：所属单元照归一成 a_b
    const leaf = createGenModelV1ModelVersionSource(api({
      nodeVersions: vi.fn(async () => nodeVersionsResponse({ refno: '24384/23262', noun: 'FTUB', scope: 'self', unit_root: '24384/23257', unit_noun: 'BRAN' })),
    }));
    expect(await leaf.listNodeVersions(8000, '24384_23262', 'self')).toMatchObject({ refno: '24384_23262', unitRefno: '24384_23257', unitNoun: 'BRAN', scope: 'self' });
  });

  it('listNodeVersions：调用方给了 sinceSesno 就从它之后列（节点新旧判定问「模型水位之后谁动过」），翻页接着往后', async () => {
    const nodeVersions = vi.fn()
      .mockResolvedValueOnce(nodeVersionsResponse({
        truncated: true,
        versions: [{ sesno: 740, session_time: null, impact: 'mesh', self_impact: null, units_changed: 2, units_touched: 2 }],
      }))
      .mockResolvedValueOnce(nodeVersionsResponse({ versions: [] }));
    const source = createGenModelV1ModelVersionSource(api({ nodeVersions }));

    const table = await source.listNodeVersions(1112, '9304_2', 'subtree', { sinceSesno: 738 });

    expect(nodeVersions).toHaveBeenNthCalledWith(1, { dbnum: 1112, refno: '9304_2', scope: 'subtree', sinceSesno: 738 }, { signal: undefined });
    expect(nodeVersions).toHaveBeenNthCalledWith(2, { dbnum: 1112, refno: '9304_2', scope: 'subtree', sinceSesno: 740 }, { signal: undefined });
    expect(table.versions.map((row) => row.sesno)).toEqual([740]);
  });

  it('listNodeVersions：旧服务端没有这条路由 → ModelVersionRouteUnavailableError(node/versions)，带信封的 404 原样抛', async () => {
    const missing = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'not_found', status: 404, path: '/api/v1/node/versions', message: 'HTTP 404 Not Found' });
    });
    const source = createGenModelV1ModelVersionSource(api({ nodeVersions: missing as never }));
    await expect(source.listNodeVersions(8000, '24384_22399', 'subtree')).rejects.toMatchObject({ name: 'ModelVersionRouteUnavailableError', route: 'node/versions' });

    const real404 = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'REFNO_NOT_FOUND' as never, status: 404, path: '/api/v1/node/versions', message: '整条链上都没有它' });
    });
    const strict = createGenModelV1ModelVersionSource(api({ nodeVersions: real404 as never }));
    await expect(strict.listNodeVersions(8000, '24384_1', 'subtree')).rejects.toMatchObject({ code: 'REFNO_NOT_FOUND' });
  });

  it('diffSummary：分组 / 行归一成 a_b，scope 原样发给服务端', async () => {
    const diffSummary = vi.fn(async () => diffSummaryResponse({
      groups: [{
        unit_root: '24384/23257', unit_noun: 'BRAN', unit_name: '/C-OR-1R345-C',
        counts: { added: 0, deleted: 0, modified: 1, noop: 1 }, geometry_changed: true, rows_truncated: 0,
        rows: [
          { refno: '24384/23257', noun: 'BRAN', status: 'noop', impact: 'noop', is_node: true },
          { refno: '24384/23262', noun: 'FTUB', status: 'modified', impact: 'mesh', is_node: false },
        ],
      }],
      warnings: ['x'],
    }));
    const source = createGenModelV1ModelVersionSource(api({ diffSummary }));

    const summary = await source.diffSummary(8000, '24384/23257', 573, 626, 'self');

    expect(diffSummary).toHaveBeenCalledWith({ dbnum: 8000, refno: '24384_23257', a: 573, b: 626, scope: 'self' }, { signal: undefined });
    expect(summary.refno).toBe('24384_23257');
    expect(summary.units).toEqual({ changed: 1, unchanged: 0, total: 1, complete: true });
    expect(summary.groups[0]).toMatchObject({ unitRefno: '24384_23257', unitName: '/C-OR-1R345-C', geometryChanged: true });
    expect(summary.groups[0]!.rows.map((row) => [row.refno, row.status, row.isNode])).toEqual([
      ['24384_23257', 'noop', true],
      ['24384_23262', 'modified', false],
    ]);
    expect(summary.warnings).toEqual(['x']);
  });
});

describe('genModelV1 ModelVersionSource：快照被服务端回收（条数上限顶掉 / 同键被别处 DELETE）', () => {
  const version: ModelVersion = {
    dbnum: 7997, unitRefno: '24381_145018', unitNoun: 'BRAN', sesno: 66, sessionTime: null, impactKind: 'mesh',
  };
  const generateRequest = { dbnum: 7997, refno: '24381_145018', sesno: 66 };
  const valveRow = {
    id: 'r1', snapshot_key: '24381_145018@66', dbnum: 7997, generic: 'VALV', source_refno: '24381_145020', mesh_id: 'm-valve',
    world_bounds: null, world_transform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  };
  const valveAttributes = {
    snapshot_key: '24381_145018@66', dbnum: 7997, sesno: 66, refno: '24381/145020', exists: true, noun: 'VALV',
    attributes: [{ name: 'NAME', value_type: 'string', display: '/V1', is_unset: false, editable: true, is_uda: false }],
  };
  const snapshotGone = () => new GenModelV1ApiError({
    code: 'SNAPSHOT_NOT_FOUND' as never,
    status: 404,
    path: '/api/v1/model/history/query',
    message: 'snapshot 不存在（已 DELETE 或从未 generate）: 24381_145018@66',
  });
  const succeeded = (snapshotKey: string) => ({ task_id: 't-1', kind: 'model-history', state: 'succeeded', result: { snapshot_key: snapshotKey } }) as TaskEntryDto;
  /** instances 给一行阀门；attributes 交给 `attributes` 桩，按调用先后决定这一发是被回收还是答出来 */
  const queryWith = (attributes: () => unknown) => vi.fn(async (_key: string, tool: string) => {
    if (tool === 'attributes') return attributes();
    return tool === 'instances' ? [valveRow] : [];
  }) as unknown as GenModelV1VersionApi['historyQuery'];

  it('loadVersion：generate 之后取 instances / tubes 时那一格已经没了（两样都空、回执 null）→ 按同一版本重建一次再取', async () => {
    let round = 0;
    const historyGenerate = vi.fn(async () => ({ task_id: `t-${++round}` }));
    const historyQuery = vi.fn(async (_key: string, tool: string) => {
      if (tool === 'snapshot') return round === 2 ? { snapshot_key: _key } : null;
      return tool === 'instances' && round === 2 ? [valveRow] : [];
    }) as unknown as GenModelV1VersionApi['historyQuery'];
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, historyQuery }));

    const geometry = await source.loadVersion(version);

    expect(historyGenerate).toHaveBeenCalledTimes(2);
    expect(historyGenerate).toHaveBeenLastCalledWith(generateRequest, {});
    expect(geometry.refnos).toEqual(['24381_145020']);
    expect(geometry.handle).toBe('24381_145018@66');
  });

  it('loadVersion：两样都空但回执还在 = 这一版本来就没有几何，不重建', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const historyQuery = vi.fn(async (key: string, tool: string) => (tool === 'snapshot' ? { snapshot_key: key } : [])) as unknown as GenModelV1VersionApi['historyQuery'];
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, historyQuery }));

    const geometry = await source.loadVersion(version);

    expect(historyGenerate).toHaveBeenCalledTimes(1);
    expect(historyQuery).toHaveBeenCalledWith('24381_145018@66', 'snapshot', { signal: undefined });
    expect(geometry.refnos).toEqual([]);
    expect(geometry.handle).toBe('24381_145018@66');
  });

  it.each(['instances', 'tubes'])('loadVersion：%s 读完后快照失效，两份数据都按新句柄重读', async (first) => {
    const tube = {
      ...valveRow, source_refno: version.unitRefno, container_refno: version.unitRefno,
      leave_refno: '24381_145020', arrive_refno: '24381_145021', mesh_id: 'm-tube', invalid: false,
    };
    const historyQuery = vi.fn(async (key: string, tool: string) => {
      if (tool === 'snapshot') return null;
      if (key === 'old' && tool !== first) return [];
      return tool === 'instances' ? [valveRow] : [tube];
    }) as unknown as GenModelV1VersionApi['historyQuery'];
    const taskGet = vi.fn().mockResolvedValueOnce(succeeded('old')).mockResolvedValue(succeeded('new'));
    const source = createGenModelV1ModelVersionSource(api({ historyQuery, taskGet }));
    const geometry = await source.loadVersion(version);
    expect(geometry.handle).toBe('new');
    expect(geometry.refnos.sort()).toEqual(['24381_145018', '24381_145020']);
    expect(vi.mocked(historyQuery).mock.calls.map(([key, tool]) => [key, tool])).toEqual([
      ['old', 'instances'], ['old', 'tubes'], ['old', 'snapshot'], ['new', 'instances'], ['new', 'tubes'],
    ]);
  });

  it('loadVersion：重建后查询失败时还新句柄，DELETE 失败也保留查询原错', async () => {
    const failure = new Error('tubes timeout');
    const historyQuery = vi.fn(async (key: string, tool: string) => {
      if (tool === 'snapshot') return null;
      if (key === 'new' && tool === 'tubes') throw failure;
      return [];
    }) as unknown as GenModelV1VersionApi['historyQuery'];
    const taskGet = vi.fn().mockResolvedValueOnce(succeeded('old')).mockResolvedValue(succeeded('new'));
    const historyDelete = vi.fn().mockRejectedValue(new Error('DELETE failed'));
    const source = createGenModelV1ModelVersionSource(api({ historyQuery, taskGet, historyDelete }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(source.loadVersion(version)).rejects.toBe(failure);
      expect(historyDelete.mock.calls).toEqual([['new']]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('loadVersion：重建失败时不对已失效的旧键再发 DELETE', async () => {
    const historyQuery = vi.fn().mockRejectedValue(snapshotGone());
    const historyGenerate = vi.fn().mockResolvedValueOnce({ task_id: 'first' }).mockRejectedValue(new Error('renew failed'));
    const backend = api({ historyQuery, historyGenerate });
    await expect(createGenModelV1ModelVersionSource(backend).loadVersion(version)).rejects.toThrow('renew failed');
    expect(historyGenerate).toHaveBeenCalledTimes(2);
    expect(backend.historyDelete).not.toHaveBeenCalled();
  });

  it('loadVersion：重建之后那一格还是没了 → 报「重建后仍取不到」，不试第三次', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const historyQuery = vi.fn(async (_key: string, tool: string) => (tool === 'snapshot' ? null : [])) as unknown as GenModelV1VersionApi['historyQuery'];
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, historyQuery }));

    await expect(source.loadVersion(version)).rejects.toThrow('服务端已回收这一版的历史投影（24381_145018@66），重建后仍取不到');
    expect(historyGenerate).toHaveBeenCalledTimes(2);
  });

  it('attributesAt：句柄那一格被回收（404 SNAPSHOT_NOT_FOUND）→ 按几何自己的版本重建、换上服务端给的新句柄再查，只多一次 generate；release 删当前句柄', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const taskGet = vi.fn()
      .mockResolvedValueOnce(succeeded('24381_145018@66'))
      .mockResolvedValue(succeeded('24381_145018@66#renewed'));
    const attributes = vi.fn()
      .mockRejectedValueOnce(snapshotGone())
      .mockResolvedValue(valveAttributes);
    const historyQuery = queryWith(attributes);
    const historyDelete = vi.fn(async (key: string) => ({ snapshot_key: key, status: 'deleted' }));
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, taskGet, historyQuery, historyDelete }));
    const geometry = await source.loadVersion(version);

    const side = await source.attributesAt(geometry, '24381_145020');

    expect(side).toEqual({
      sesno: 66, exists: true, noun: 'VALV',
      attributes: [{ name: 'NAME', valueType: 'string', display: '/V1', isUnset: false, isUda: false }],
    });
    expect(historyGenerate).toHaveBeenCalledTimes(2);
    expect(historyGenerate).toHaveBeenLastCalledWith(generateRequest, {});
    const attributeKeys = vi.mocked(historyQuery).mock.calls.filter(([, tool]) => tool === 'attributes').map(([key]) => key);
    expect(attributeKeys).toEqual(['24381_145018@66', '24381_145018@66#renewed']);
    expect(geometry.handle).toBe('24381_145018@66#renewed');

    // 句柄换过之后再查不再重建
    await source.attributesAt(geometry, '24381_145020');
    expect(historyGenerate).toHaveBeenCalledTimes(2);

    await geometry.release();
    await geometry.release();
    expect(historyDelete).toHaveBeenCalledTimes(1);
    expect(historyDelete).toHaveBeenCalledWith('24381_145018@66#renewed');
  });

  it('attributesAt：重建之后还是被回收 → 报「重建后仍取不到」，只重建一次', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const historyQuery = queryWith(() => { throw snapshotGone(); });
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, historyQuery }));
    const geometry = await source.loadVersion(version);

    await expect(source.attributesAt(geometry, '24381_145020')).rejects.toThrow('服务端已回收这一版的历史投影（24381_145018@66），重建后仍取不到');
    expect(historyGenerate).toHaveBeenCalledTimes(2);
  });

  it('attributesAt：同一格同时撞上回收只重建一份；某个调用方中途取消只退出它自己，不打断别人在等的那份重建', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    let openRenewal!: () => void;
    const renewalGate = new Promise<void>((resolve) => { openRenewal = resolve; });
    const taskGet = vi.fn()
      .mockResolvedValueOnce(succeeded('24381_145018@66'))
      .mockImplementationOnce(async () => {
        await renewalGate;
        return succeeded('24381_145018@66');
      });
    const attributes = vi.fn()
      .mockRejectedValueOnce(snapshotGone())
      .mockRejectedValueOnce(snapshotGone())
      .mockResolvedValue(valveAttributes);
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, taskGet, historyQuery: queryWith(attributes) }));
    const geometry = await source.loadVersion(version);
    const controller = new AbortController();

    const switched = source.attributesAt(geometry, '24381_145020', { signal: controller.signal });
    const waiting = source.attributesAt(geometry, '24381_145020');
    await vi.waitFor(() => expect(taskGet).toHaveBeenCalledTimes(2));
    controller.abort(new Error('选中换了'));
    await expect(switched).rejects.toThrow('选中换了');
    openRenewal();

    await expect(waiting).resolves.toMatchObject({ exists: true, noun: 'VALV' });
    expect(historyGenerate).toHaveBeenCalledTimes(2);
    expect(attributes).toHaveBeenCalledTimes(3);
  });

  it('attributesAt：已经 release 的几何撞上回收不重建、原错照抛；别的错（400 INVALID_REFNO）也不重建', async () => {
    const historyGenerate = vi.fn(async () => ({ task_id: 't-1' }));
    const invalidRefno = new GenModelV1ApiError({ code: 'INVALID_REFNO' as never, status: 400, path: '/api/v1/model/history/query', message: 'refno 不属于快照所在的库' });
    const attributes = vi.fn()
      .mockRejectedValueOnce(invalidRefno)
      .mockRejectedValue(snapshotGone());
    const source = createGenModelV1ModelVersionSource(api({ historyGenerate, historyQuery: queryWith(attributes) }));
    const geometry = await source.loadVersion(version);

    await expect(source.attributesAt(geometry, '1_1')).rejects.toBe(invalidRefno);
    await geometry.release();
    await expect(source.attributesAt(geometry, '24381_145020')).rejects.toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' });
    expect(historyGenerate).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 拖动浏览的三条只读路由（tasks.md 14.2）
// ---------------------------------------------------------------------------

/** 一份 200 的几何回执：与 `history/query` 的行同形，另带 `geometryKey` 与三个头。 */
function geometryRaw(partial: Partial<HistoryGeometryRawResult> = {}): HistoryGeometryRawResult {
  return {
    status: 200,
    hasEnvelope: false,
    code: null,
    message: null,
    detail: undefined,
    retryAfterMs: null,
    geometryKey: 'g:0123456789abcdef0123456789abcdef',
    sesno: 66,
    sessionTime: '2022-11-16T09:19:47+00:00',
    body: {
      dbnum: 7997,
      unit_refno: '24381/145018',
      sesno: 66,
      session_time: '2022-11-16T09:19:47+00:00',
      geometryKey: 'g:0123456789abcdef0123456789abcdef',
      instances: [{
        id: 'i-1',
        snapshot_key: '24381_145018@66',
        dbnum: 7997,
        generic: 'VALV',
        source_refno: '24381/145020',
        mesh_id: 'deadbeef',
        world_bounds: null,
        world_transform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        booled: true,
        anc: [],
      }],
      tubes: [],
    },
    ...partial,
  };
}

function errorRaw(status: number, code: string | null, extra: Partial<HistoryGeometryRawResult> = {}): HistoryGeometryRawResult {
  return {
    status,
    hasEnvelope: code !== null,
    code,
    message: code ? `${code} 说明` : null,
    detail: undefined,
    retryAfterMs: null,
    geometryKey: null,
    sesno: null,
    sessionTime: null,
    body: null,
    ...extra,
  };
}

const geometryOpts: HistoryGeometryQueryOptions = { signal: new AbortController().signal };

describe('同一保存的批量历史几何', () => {
  const request = { dbnum: 7997, sesno: 66, revision: 'rev-66', unitRefnos: ['24381_145018', '24381_145019'] };
  const first = geometryRaw().body!;
  const second = { ...first, unit_refno: '24381_145019', instances: [], geometryKey: 'g:other' };

  function fixture(payload: unknown, status = 200) {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _opts?: RequestInit) =>
      new Response(JSON.stringify(payload), { status, headers: { 'Retry-After': '2' } }));
    const source = createGenModelV1ModelVersionSource(api({
      historyGeometryBatch: (req, opts) => genModelV1ModelHistoryGeometryBatch(req, {
        ...opts, fetchImpl, baseUrl: 'https://example.test',
      }),
    }));
    return { fetchImpl, load: () => source.queryHistoryGeometryBatch!(request, geometryOpts.signal) };
  }

  it('请求只传一份来源版本，按各自单元映射几何并保留空单元', async () => {
    const { load, fetchImpl } = fixture({ items: [first, second] });
    const units = await load();
    const [url, options] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://example.test/api/v1/model/history/geometry/batch');
    expect(options).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(options?.body))).toEqual({
      dbnum: 7997, sesno: 66, manifest_revision: 'rev-66', unit_refnos: ['24381/145018', '24381/145019'],
    });
    expect(units?.get('24381_145018')?.refnos).toEqual(['24381_145020']);
    expect(units?.get('24381_145019')).toMatchObject({ geometryKey: 'g:other', refnos: [] });
  });

  it.each([404, 405])('仅无业务错误码的 %i 表示不支持批量读取', async status => {
    await expect(fixture(null, status).load()).resolves.toBeNull();
    await expect(fixture({ message: 'not found' }, status).load()).resolves.toBeNull();
  });

  it.each([[404, 'UNIT_NOT_PRESENT'], [409, 'SOURCE_CHANGED'], [503, 'HISTORY_BUSY']] as const)(
    '保留 %i 业务错误 %s 和重试时间', async (status, code) => {
      await expect(fixture({ code }, status).load()).rejects.toMatchObject({ code, status, retryAfterMs: 2000 });
    });

  it('其他状态码不能触发回退', async () => {
    await expect(fixture(null, 501).load()).rejects.toBeInstanceOf(Error);
  });

  it.each([
    [first], [first, first], [second, first], [first, null], [first, second, second],
    [first, { ...second, dbnum: 7998 }], [first, { ...second, sesno: 65 }],
    [first, { ...second, stats: { failed: 1 } }], [first, { ...second, geometryKey: '' }],
    [first, { ...second, tubes: null }],
  ])('拒绝缺项、重复、乱序、错版或不完整的批次 %#', async (...items) => {
    await expect(fixture({ items }).load()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});

describe('queryHistoryGeometry（spec §4.15.1）', () => {
  it('200：给出 geometryKey、sesno 与按 loadVersion 同一段映射装好的几何，release 是空操作', async () => {
    const historyGeometry = vi.fn(async () => geometryRaw());
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const result = await source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts);

    expect(historyGeometry).toHaveBeenCalledWith(
      { dbnum: 7997, unitRefno: '24381_145018', sesno: 66 },
      { signal: geometryOpts.signal },
    );
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.geometryKey).toBe('g:0123456789abcdef0123456789abcdef');
    expect(result.sesno).toBe(66);
    expect(result.sessionTime).toBe('2022-11-16T09:19:47+00:00');
    expect(result.geometry.refnos).toEqual(['24381_145020']);
    expect(result.geometry.geometryKey).toBe('g:0123456789abcdef0123456789abcdef');
    expect(result.geometry.entries.get('24381_145020')).toHaveLength(1);
    // 实时路由不建快照：release 不该打后端
    await result.geometry.release();
  });

  it('304：不给几何，只给 geometryKey / sesno / sessionTime（调用方与同一键的已装入帧共享）', async () => {
    const historyGeometry = vi.fn(async () => geometryRaw({ status: 304, body: null }));
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const result = await source.queryHistoryGeometry!(
      { dbnum: 7997, unitRefno: '24381_145018', time: '2022-11-16T09:19:47+00:00' },
      { ...geometryOpts, ifNoneMatch: 'g:0123456789abcdef0123456789abcdef' },
    );

    expect(historyGeometry).toHaveBeenCalledWith(
      {
        dbnum: 7997,
        unitRefno: '24381_145018',
        time: '2022-11-16T09:19:47+00:00',
        ifNoneMatch: 'g:0123456789abcdef0123456789abcdef',
      },
      { signal: geometryOpts.signal },
    );
    expect(result).toEqual({
      kind: 'not-modified',
      sesno: 66,
      sessionTime: '2022-11-16T09:19:47+00:00',
      geometryKey: 'g:0123456789abcdef0123456789abcdef',
    });
  });

  it('带码 404（UNIT_NOT_PRESENT）是业务错误：抛 HistoryQueryError 并带 reason，不降级', async () => {
    const historyGeometry = vi.fn(async () => errorRaw(404, 'UNIT_NOT_PRESENT', { detail: { reason: 'deleted' } }));
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const error = await source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(HistoryQueryError);
    expect(error).toMatchObject({ code: 'UNIT_NOT_PRESENT', status: 404, reason: 'deleted' });
    expect(error).not.toBeInstanceOf(ModelVersionRouteUnavailableError);
  });

  it('无码 404（服务端是旧构建）→ ModelVersionRouteUnavailableError，调用方据此降级到 loadVersion', async () => {
    const historyGeometry = vi.fn(async () => errorRaw(404, null));
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    await expect(source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts))
      .rejects.toBeInstanceOf(ModelVersionRouteUnavailableError);
  });

  it('无码 405（路由存在但方法不对）同样按「路由不可用」处理', async () => {
    const historyGeometry = vi.fn(async () => errorRaw(405, null));
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    await expect(source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts))
      .rejects.toMatchObject({ name: 'ModelVersionRouteUnavailableError', route: 'model/history/geometry' });
  });

  it('503 HISTORY_BUSY 带 Retry-After：抛 HistoryQueryError 并原样带出 retryAfterMs', async () => {
    const historyGeometry = vi.fn(async () => errorRaw(503, 'HISTORY_BUSY', { retryAfterMs: 2000 }));
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const error = await source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(HistoryQueryError);
    expect(error).toMatchObject({ code: 'HISTORY_BUSY', status: 503, retryAfterMs: 2000 });
  });

  it('网络失败 → HistoryQueryError(NETWORK)，不降级', async () => {
    const historyGeometry = vi.fn(async () => {
      throw new GenModelV1ApiError({ code: 'network', status: 0, path: '/api/v1/model/history/geometry', message: 'Failed to fetch' });
    });
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const error = await source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(HistoryQueryError);
    expect(error).toMatchObject({ code: 'NETWORK', status: null });
    expect(error).not.toBeInstanceOf(ModelVersionRouteUnavailableError);
  });

  it('客户端超时（60 s 预算用完）→ HistoryQueryError(CLIENT_TIMEOUT)，界面显示「查询超时」', async () => {
    const historyGeometry = vi.fn(async () => {
      throw new GenModelV1ApiError({
        code: 'timeout',
        status: 0,
        path: '/api/v1/model/history/geometry',
        message: 'gen-model 请求超时 60000 ms: /api/v1/model/history/geometry',
      });
    });
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const error = await source.queryHistoryGeometry!({ dbnum: 7997, unitRefno: '24381/145018', sesno: 66 }, geometryOpts)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(HistoryQueryError);
    expect(error).toMatchObject({ code: 'CLIENT_TIMEOUT', status: null });
  });

  it('调用方主动中止 → AbortError（不是 HistoryQueryError，调用方要能与真实失败分开）', async () => {
    const controller = new AbortController();
    const historyGeometry = vi.fn(async () => {
      controller.abort(new Error('游标又动了'));
      throw new GenModelV1ApiError({
        code: 'cancelled',
        status: 0,
        path: '/api/v1/model/history/geometry',
        message: 'aborted',
        abortSource: 'caller',
        cause: new Error('游标又动了'),
      });
    });
    const source = createGenModelV1ModelVersionSource(api({ historyGeometry }));

    const error = await source.queryHistoryGeometry!(
      { dbnum: 7997, unitRefno: '24381/145018', sesno: 66 },
      { signal: controller.signal },
    ).catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(error).not.toBeInstanceOf(HistoryQueryError);
  });
});

describe('attributesAtSesno（spec §4.15.3）', () => {
  it('200 exists:false 不是错误：回空属性表', async () => {
    const attributesAt = vi.fn(async () => ({
      status: 200,
      hasEnvelope: false,
      code: null,
      message: null,
      detail: undefined,
      retryAfterMs: null,
      body: { dbnum: 7997, sesno: 66, refno: '24381/145020', exists: false, noun: null, attributes: [] },
    }));
    const source = createGenModelV1ModelVersionSource(api({ attributesAt }));

    await expect(source.attributesAtSesno!({ dbnum: 7997, refno: '24381/145020', sesno: 66 }))
      .resolves.toEqual({ sesno: 66, exists: false, noun: null, attributes: [] });
    expect(attributesAt).toHaveBeenCalledWith(
      { dbnum: 7997, refno: '24381_145020', sesno: 66 },
      { signal: undefined },
    );
  });

  it('无码 404 → ModelVersionRouteUnavailableError；带码 404 → HistoryQueryError', async () => {
    const missing = vi.fn(async () => ({
      status: 404, hasEnvelope: false, code: null, message: null, detail: undefined, retryAfterMs: null, body: null,
    }));
    await expect(createGenModelV1ModelVersionSource(api({ attributesAt: missing }))
      .attributesAtSesno!({ dbnum: 7997, refno: '24381/145020', sesno: 66 }))
      .rejects.toBeInstanceOf(ModelVersionRouteUnavailableError);

    const coded = vi.fn(async () => ({
      status: 404, hasEnvelope: true, code: 'SESSION_NOT_FOUND', message: '会话不在链上', detail: undefined, retryAfterMs: null, body: null,
    }));
    await expect(createGenModelV1ModelVersionSource(api({ attributesAt: coded }))
      .attributesAtSesno!({ dbnum: 7997, refno: '24381/145020', sesno: 66 }))
      .rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', status: 404 });
  });
});

describe('resolveNodeTime（spec §4.15.2）', () => {
  it('200：回解析出的 sesno 与时刻', async () => {
    const resolveNodeTime = vi.fn(async () => ({
      status: 200,
      hasEnvelope: false,
      code: null,
      message: null,
      detail: undefined,
      retryAfterMs: null,
      body: { sesno: 12, session_time: '2026-09-22T02:00:00+00:00' },
    }));
    const source = createGenModelV1ModelVersionSource(api({ resolveNodeTime }));

    await expect(source.resolveNodeTime!({ dbnum: 7997, refno: '24384/23257', scope: 'subtree', at: '2026-09-22T02:00:00Z' }))
      .resolves.toEqual({ sesno: 12, sessionTime: '2026-09-22T02:00:00+00:00' });
    expect(resolveNodeTime).toHaveBeenCalledWith(
      { dbnum: 7997, refno: '24384_23257', scope: 'subtree', at: '2026-09-22T02:00:00Z' },
      { signal: undefined },
    );
  });

  it('422 TIME_BEFORE_OLDEST_SESSION → HistoryQueryError，界面显示「早于最早版本」', async () => {
    const resolveNodeTime = vi.fn(async () => ({
      status: 422,
      hasEnvelope: true,
      code: 'TIME_BEFORE_OLDEST_SESSION',
      message: '时间点早于全部带时间行',
      detail: undefined,
      retryAfterMs: null,
      body: null,
    }));
    const source = createGenModelV1ModelVersionSource(api({ resolveNodeTime }));

    await expect(source.resolveNodeTime!({ dbnum: 7997, refno: '24384/23257', scope: 'self', at: '2000-01-01T00:00:00Z' }))
      .rejects.toMatchObject({ code: 'TIME_BEFORE_OLDEST_SESSION', status: 422 });
  });

  it('无码 404 → ModelVersionRouteUnavailableError，调用方本面板会话改用前端 resolveAt', async () => {
    const resolveNodeTime = vi.fn(async () => ({
      status: 404, hasEnvelope: false, code: null, message: null, detail: undefined, retryAfterMs: null, body: null,
    }));
    const source = createGenModelV1ModelVersionSource(api({ resolveNodeTime }));

    await expect(source.resolveNodeTime!({ dbnum: 7997, refno: '24384/23257', scope: 'self', at: '2026-09-22T02:00:00Z' }))
      .rejects.toBeInstanceOf(ModelVersionRouteUnavailableError);
  });
});

describe('readRealtimeLimit（spec §4.15.4）', () => {
  it('读 /health 的 model_cache.realtime_history.concurrency_limit', async () => {
    const health = vi.fn(async () => ({ status: 'ok', model_cache: { realtime_history: { concurrency_limit: 6 } } }));
    const source = createGenModelV1ModelVersionSource(api({ health }));

    await expect(source.readRealtimeLimit!()).resolves.toBe(6);
  });

  it('health 里没有这一项 / 值不合法 / 请求失败 → null，不抛（预取按缺省 4 跑）', async () => {
    const empty = createGenModelV1ModelVersionSource(api({ health: vi.fn(async () => ({ status: 'ok' })) }));
    await expect(empty.readRealtimeLimit!()).resolves.toBeNull();

    const bogus = createGenModelV1ModelVersionSource(api({
      health: vi.fn(async () => ({ status: 'ok', model_cache: { realtime_history: { concurrency_limit: 0 } } })),
    }));
    await expect(bogus.readRealtimeLimit!()).resolves.toBeNull();

    const failing = createGenModelV1ModelVersionSource(api({
      health: vi.fn(async () => { throw new Error('health 挂了'); }),
    }));
    await expect(failing.readRealtimeLimit!()).resolves.toBeNull();
  });
});
