import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';

import { useNameDiff } from './useNameDiff';

import { GenModelV1ApiError, type NameDiffReportDto } from '@/api/genModelV1Api';
import {
  __resetGenModelV1ServiceLifecycleForTests,
  observeGenModelV1Health,
} from '@/model-source/genModelV1/serviceLifecycle';

function makeReport(overrides: Partial<NameDiffReportDto> = {}): NameDiffReportDto {
  return {
    dbnum: 8000,
    baseline: 'sessions',
    a: 1170,
    target_sesno: 1171,
    rules: {
      auto_name_prefixes: ['/Copy-of-'],
      pure_metadata: 'manifest',
      read_manifest: { repo: 'happyrust/rs-server', commit: '14368d5', path: 'schema/read_set.json' },
    },
    counts: { added: 1, deleted: 0, modified: 1, unchanged: 4, renumbered: 1, never_published: 0 },
    units: [],
    rows: [
      {
        name: '/EQ-A',
        noun: 'EQUI',
        category: 'modified',
        old_refno: '8000/1',
        new_refno: '8000/2',
        renumbered: true,
        never_published: false,
        unit: { refno: '8000/2', noun: 'EQUI', name: '/EQ-A' },
        changes: [{ kind: 'attr', attr: 'DESC', text: 'DESC 修改' }],
        changes_truncated: false,
      },
      {
        name: '/BOX-1',
        noun: 'BOX',
        category: 'added',
        old_refno: null,
        new_refno: '8000/3',
        renumbered: false,
        never_published: false,
        unit: { refno: '8000/2', noun: 'EQUI', name: '/EQ-A' },
        changes: [],
        changes_truncated: false,
      },
    ],
    duplicates: [],
    same_name_elsewhere: [],
    skipped: { unnamed: 2, auto_named: 1, unnamed_units: 0 },
    truncated: false,
    next_cursor: null,
    elapsed_ms: 42,
    stats: {
      base_elements: 10,
      target_elements: 11,
      candidates: 2,
      compared: 2,
      index_diff_ms: 5,
      scan_ms: 15,
      compare_ms: 20,
      baseline_groups: 0,
      non_unit_version_records: 0,
    },
    ...overrides,
  };
}

describe('useNameDiff', () => {
  it('服务重启后清除旧结果和会话，并拒绝迟到的旧响应', async () => {
    __resetGenModelV1ServiceLifecycleForTests();
    const scope = effectScope();
    try {
      observeGenModelV1Health({ status: 'ok', started_at: 'first' }, 'model');
      const fetcher = vi.fn(async () => makeReport());
      const store = scope.run(() => useNameDiff({ fetcher }))!;
      store.formDb.value = '8000';
      await store.runManual();
      expect(store.report.value?.dbnum).toBe(8000);
      const pending = store.load();
      observeGenModelV1Health({ status: 'ok', started_at: 'second' }, 'model');
      await pending;
      expect(store.report.value).toBeNull();
      expect(store.query.value).toBeNull();
      expect(store.formDb.value).toBe('');
      expect(store.formError.value).toContain('重新选择');
      expect(store.loading.value).toBe(false);
    } finally {
      scope.stop();
      __resetGenModelV1ServiceLifecycleForTests();
    }
  });

  it('批次点击走 from/b；点未修改类别自动带 unchanged=all；支持翻页与本地只看换号', async () => {
    const fetcher = vi.fn(async (req) => {
      if (req.cursor === '100') {
        return makeReport({ truncated: false, next_cursor: null });
      }
      return makeReport({ truncated: true, next_cursor: '100' });
    });

    const scope = effectScope();
    const store = scope.run(() => useNameDiff({ fetcher, pageSize: 50 }))!;

    await store.pickBatch({
      key: 'b1',
      taskId: 't1',
      dbnum: 8000,
      from: 1170,
      to: 1171,
      ok: true,
      at: '',
    });

    expect(fetcher).toHaveBeenCalledWith(
      { dbnum: 8000, from: 1170, b: 1171, limit: 50 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(store.visibleRows.value).toHaveLength(2);
    expect(store.canGoNext.value).toBe(true);

    store.renumberedOnly.value = true;
    expect(store.visibleRows.value.map((r) => r.name)).toEqual(['/EQ-A']);

    store.goPage(1);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(fetcher).toHaveBeenLastCalledWith(
      { dbnum: 8000, from: 1170, b: 1171, limit: 50, cursor: '100' },
      expect.any(Object),
    );
    expect(store.pageNumber.value).toBe(2);
    expect(store.canGoPrev.value).toBe(true);
    expect(store.canGoNext.value).toBe(false);

    store.setCategory('unchanged');
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    expect(fetcher).toHaveBeenLastCalledWith(
      { dbnum: 8000, from: 1170, b: 1171, categories: ['unchanged'], unchanged: 'all', limit: 50 },
      expect.any(Object),
    );
    scope.stop();
  });

  it('旧版后端返回裸 404 时给出明确中文提示；并发请求只认最新一代', async () => {
    let resolveOld: ((v: NameDiffReportDto) => void) | undefined;
    let call = 0;
    const fetcher = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return new Promise<NameDiffReportDto>((resolve) => {
          resolveOld = resolve;
        });
      }
      return makeReport({ target_sesno: 999 });
    });

    const scope = effectScope();
    const store = scope.run(() => useNameDiff({ fetcher }))!;

    store.formDb.value = '8000';
    store.formA.value = '10';
    store.formB.value = '11';
    const first = store.runManual();
    store.formA.value = '';
    store.formB.value = '';
    const second = store.runManual();

    await second;
    if (resolveOld) resolveOld(makeReport({ target_sesno: 11 }));
    await first;
    expect(store.report.value?.target_sesno).toBe(999);

    const errFetcher = vi.fn(async () => {
      throw new GenModelV1ApiError({
        code: 'not_found',
        status: 404,
        path: '/api/v1/name-diff',
        message: 'Not Found',
        hasEnvelope: false,
      });
    });
    const store2 = scope.run(() => useNameDiff({ fetcher: errFetcher }))!;
    store2.formDb.value = '8000';
    await store2.runManual();
    expect(store2.error.value).toContain('尚未提供按名称对比接口');
    scope.stop();
  });
});
