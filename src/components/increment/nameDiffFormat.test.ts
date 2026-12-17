import { describe, expect, it } from 'vitest';

import {
  extractNameDiffBatches,
  filterNameDiffRowsLocally,
  formatNameDiffBaseline,
  formatNameDiffChangeBrief,
  formatNameDiffRef,
  formatNameDiffRules,
  formatNameDiffSummary,
  formatNameDiffUnitCell,
  nameDiffTargetRefno,
  parseManualNameDiffInput,
  sortNameDiffUnits,
} from './nameDiffFormat';

import type { NameDiffReportDto, NameDiffRowDto, TaskListEntryDto } from '@/api/genModelV1Api';

function row(overrides: Partial<NameDiffRowDto> = {}): NameDiffRowDto {
  return {
    name: '/BOX-1',
    noun: 'BOX',
    category: 'modified',
    old_refno: '8000/10',
    new_refno: '8000/10',
    renumbered: false,
    never_published: false,
    unit: { refno: '8000/2', noun: 'EQUI', name: '/EQ-A' },
    changes: [{ kind: 'attr', attr: 'DESC', text: 'DESC 由 "" 改为 "NEW"' }],
    changes_truncated: false,
    ...overrides,
  };
}

describe('nameDiffFormat', () => {
  it('只提取已完成且含有效会话区间的 data_batch', () => {
    const tasks: TaskListEntryDto[] = [
      { task_id: 't1', kind: 'data_batch', state: 'succeeded', dbnum: 8000, start_sesno: 1170, end_sesno: 1171, finished_at: '2026-12-01T10:00:00Z' },
      { task_id: 't2', kind: 'room_rebuild', state: 'succeeded', dbnum: 8000, start_sesno: 1170, end_sesno: 1171 },
      { task_id: 't3', kind: 'data_batch', state: 'running', dbnum: 8000, start_sesno: 1171, end_sesno: 1172 },
      { task_id: 't4', kind: 'data_batch', state: 'partial', dbnum: 7997, start_sesno: 500, end_sesno: 505 },
    ];
    expect(extractNameDiffBatches(tasks).map((b) => [b.dbnum, b.from, b.to, b.ok])).toEqual([
      [8000, 1170, 1171, true],
      [7997, 500, 505, false],
    ]);
  });

  it('同库同窗口的数据回执已应用才可以筛选，任务部分完成仍保留原状态', () => {
    const batch = { dbnum: 7352, start_sesno: 58, end_sesno: 59, status: 'applied' };
    const entry: TaskListEntryDto = {
      task_id: 'p', kind: 'data_batch', state: 'partial', dbnum: 7352, start_sesno: 58, end_sesno: 59,
      detail: { intent: 'apply_window' }, result: { batch },
    };
    const options = extractNameDiffBatches([
      entry, { ...entry, state: 'succeeded', task_id: 'success' },
      { ...entry, start_sesno: 1 }, { ...entry, detail: { intent: 'model_only' } },
      { ...entry, detail: { intent: 'reinitialize' } },
      { ...entry, result: { absorbed: true, batch } }, { ...entry, result: { status: 'absorbed_by_running' } },
      { ...entry, task_id: 'failed', state: 'failed' }, { ...entry, task_id: 'missing', result: {} },
      ...[{ status: 'skipped' }, { dbnum: 7333 }, { start_sesno: 57 }, { end_sesno: 60 }].map((patch, i) =>
        ({ ...entry, task_id: String(i), result: { batch: { ...batch, ...patch } } })),
    ]);
    expect(options.map(b => b.taskId)).toEqual(['p', 'success', 'failed', 'missing', '0', '1', '2', '3']);
    expect(options.filter(b => b.applied).map(b => [b.taskId, b.ok])).toEqual([['p', false], ['success', true]]);
  });

  it('校验手动输入：只填库号走 published，填齐两会话检验正整数且 a < b', () => {
    expect(parseManualNameDiffInput('', '', '')).toEqual({ query: null, error: '先填库号（如 8000）' });
    expect(parseManualNameDiffInput('abc', '', '')).toEqual({ query: null, error: '库号必须是正整数' });
    expect(parseManualNameDiffInput('8000', '10', '')).toEqual({
      query: null,
      error: '基准会话与目标会话要么都填，要么都留空（走提资基准）',
    });
    expect(parseManualNameDiffInput('8000', '20', '20')).toEqual({
      query: null,
      error: '基准会话必须早于目标会话（a < b）',
    });
    expect(parseManualNameDiffInput('8000', '', '', '8000/1 8000_2')).toEqual({
      query: { kind: 'published', dbnum: 8000, refnos: ['8000/1', '8000_2'] },
      error: '',
    });
    expect(parseManualNameDiffInput('8000', '787', '788', '')).toEqual({
      query: { kind: 'sessions', dbnum: 8000, a: 787, b: 788, refnos: [] },
      error: '',
    });
  });

  it('格式化摘要、规则清单、基准、参考号换号与本地筛选', () => {
    const report: NameDiffReportDto = {
      dbnum: 8000,
      baseline: 'published',
      a: null,
      target_sesno: 1217,
      rules: {
        auto_name_prefixes: ['/Copy-of-', '/Copy-({n})-of-'],
        pure_metadata: 'manifest',
        read_manifest: { repo: 'happyrust/rs-server', commit: '14368d5837d5e23', path: 'schema/read_set.json' },
      },
      counts: { added: 1, deleted: 0, modified: 2, unchanged: 3, renumbered: 1, never_published: 1 },
      units: [
        {
          refno: '8000/20',
          noun: 'BRAN',
          name: '/B-UNCHANGED',
          category: 'unchanged',
          old_refno: '8000/20',
          new_refno: '8000/20',
          renumbered: false,
          never_published: false,
          renamed_from: null,
          renamed_to: null,
          baseline_sesno: 1200,
          baseline_source: 'published_sesno',
          baseline_problem: null,
          superseded_refno: null,
          changes: [],
          row_counts: { added: 0, deleted: 0, modified: 0, unchanged: 1 },
        },
        {
          refno: '8000/30',
          noun: 'BRAN',
          name: '/B-RENUM',
          category: 'unchanged',
          old_refno: '8000/10',
          new_refno: '8000/30',
          renumbered: true,
          never_published: false,
          renamed_from: null,
          renamed_to: null,
          baseline_sesno: 1200,
          baseline_source: 'superseded_record',
          baseline_problem: null,
          superseded_refno: '8000/10',
          changes: [],
          row_counts: { added: 0, deleted: 0, modified: 0, unchanged: 2 },
        },
      ],
      rows: [],
      duplicates: [],
      same_name_elsewhere: [],
      skipped: { unnamed: 4, auto_named: 2, unnamed_units: 1 },
      truncated: false,
      next_cursor: null,
      elapsed_ms: 1250,
      stats: {
        base_elements: 10,
        target_elements: 11,
        candidates: 3,
        compared: 3,
        index_diff_ms: 12,
        scan_ms: 30,
        compare_ms: 40,
        baseline_groups: 2,
        non_unit_version_records: 0,
      },
    };

    expect(formatNameDiffSummary(report)).toContain('新增 1 · 修改 2 · 删除 0 · 未修改 3 · 换号 1 · 从未提资 1 · 用时 1.3 s');
    expect(formatNameDiffRules(report)).toContain('提资读取清单（schema/read_set.json @ 14368d5）');
    expect(formatNameDiffBaseline(report)).toContain('目标应用水位会话 1217');
    expect(formatNameDiffBaseline(report)).toContain('接替旧单元 1 个');

    const sorted = sortNameDiffUnits(report.units);
    expect(sorted.notable).toBe(1);
    expect(sorted.shown[0]!.name).toBe('/B-RENUM');

    const renumbered = row({
      name: '/EQ-A',
      noun: 'EQUI',
      category: 'unchanged',
      old_refno: '8000/1',
      new_refno: '8000/9',
      renumbered: true,
      renamed_from: '/EQ-OLD',
      changes: [],
    });
    expect(formatNameDiffRef(renumbered)).toBe('8000/1 → 8000/9');
    expect(formatNameDiffUnitCell(renumbered)).toEqual({ text: '/EQ-A', isSelf: true });
    expect(formatNameDiffChangeBrief(renumbered)).toContain('由 /EQ-OLD 改名而来');

    const filtered = filterNameDiffRowsLocally([row(), renumbered], { search: '8000/9', renumberedOnly: true });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.name).toBe('/EQ-A');

    expect(nameDiffTargetRefno({ category: 'modified', old_refno: '8000/1', new_refno: '8000/9' })).toBe('8000/9');
    expect(nameDiffTargetRefno({ category: 'deleted', old_refno: '8000/1', new_refno: null })).toBeNull();
  });
});
