import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';

import NameDiffView from './NameDiffView.vue';

import type { NameDiffReportDto, TaskListEntryDto } from '@/api/genModelV1Api';

const locateRefnoSpy = vi.fn(async (refno: string) => refno);
vi.mock('@/composables/useLocateRefno', () => ({
  useLocateRefno: () => ({ locateRefno: locateRefnoSpy }),
}));

vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => ({ selectedRefno: { value: '8000_99' } }),
}));

async function flushUi(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const SAMPLE_REPORT: NameDiffReportDto = {
  dbnum: 8000,
  baseline: 'sessions',
  a: 1170,
  target_sesno: 1171,
  rules: {
    auto_name_prefixes: ['/Copy-of-'],
    pure_metadata: 'manifest',
    read_manifest: { repo: 'happyrust/rs-server', commit: '14368d58', path: 'schema/read_set.json' },
  },
  counts: { added: 1, deleted: 0, modified: 1, unchanged: 2, renumbered: 1, never_published: 0 },
  units: [
    {
      refno: '8000/12',
      noun: 'BRAN',
      name: '/BRAN-S',
      category: 'unchanged',
      old_refno: '8000/10',
      new_refno: '8000/12',
      renumbered: true,
      never_published: false,
      renamed_from: null,
      renamed_to: null,
      baseline_sesno: 1170,
      baseline_source: 'published_sesno',
      baseline_problem: null,
      superseded_refno: '8000/10',
      changes: [],
      row_counts: { added: 0, deleted: 0, modified: 0, unchanged: 2 },
    },
  ],
  rows: [
    {
      name: '/EQ-A',
      noun: 'EQUI',
      category: 'modified',
      old_refno: '8000/2',
      new_refno: '8000/2',
      renumbered: false,
      never_published: false,
      unit: { refno: '8000/2', noun: 'EQUI', name: '/EQ-A' },
      changes: [{ kind: 'attr', attr: 'DESC', text: 'DESC 由 "A" 改为 "B"' }],
      changes_truncated: false,
    },
    {
      name: '/BRAN-S',
      noun: 'BRAN',
      category: 'unchanged',
      old_refno: '8000/10',
      new_refno: '8000/12',
      renumbered: true,
      never_published: false,
      unit: { refno: '8000/12', noun: 'BRAN', name: '/BRAN-S' },
      changes: [],
      changes_truncated: false,
    },
  ],
  duplicates: [],
  same_name_elsewhere: [],
  skipped: { unnamed: 3, auto_named: 1, unnamed_units: 0 },
  truncated: false,
  next_cursor: null,
  elapsed_ms: 88,
  stats: {
    base_elements: 10,
    target_elements: 11,
    candidates: 2,
    compared: 2,
    index_diff_ms: 10,
    scan_ms: 20,
    compare_ms: 30,
    baseline_groups: 0,
    non_unit_version_records: 0,
  },
};

describe('NameDiffView', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    locateRefnoSpy.mockClear();
  });

  it('先显示 200 个单元，再展开剩余单元和变化原因', async () => {
    const units = Array.from({ length: 201 }, (_, i) => ({
      ...SAMPLE_REPORT.units[0], name: '/U' + i, refno: '8000/' + i, changes: ['移入成员 BOX'],
    }));
    const fetcher = vi.fn(async () => ({ ...SAMPLE_REPORT, units, stale_predecessors: ['8000/400'] }));
    const tasks: TaskListEntryDto[] = [
      { task_id: 'a', kind: 'data_batch', state: 'succeeded', dbnum: 8000, start_sesno: 1170, end_sesno: 1171 },
    ];
    const host = document.createElement('div');
    const app = createApp(NameDiffView, { tasks, fetcher });
    app.mount(host);
    await flushUi();
    const click = async (selector: string) => {
      host.querySelector<HTMLButtonElement>(selector)!.click();
      await flushUi();
    };
    await click('[data-testid="name-diff-batch-chip"]');
    await click('[data-testid="name-diff-units"] button');
    expect(host.textContent).toContain('变化及换号');
    expect(host.textContent).toContain('8000/400');
    expect(host.querySelectorAll('[data-testid="name-diff-unit-row"]')).toHaveLength(200);
    await click('[data-testid="name-diff-more-units"]');
    expect(host.querySelectorAll('[data-testid="name-diff-unit-row"]')).toHaveLength(201);
    expect(host.textContent).toContain('/U200');
    expect(host.textContent).toContain('移入成员 BOX');
    app.unmount();
  });

  it('渲染批次、规则清单、换号行，支持只看换号与三维定位', async () => {
    const fetcher = vi.fn(async () => SAMPLE_REPORT);
    const tasks: TaskListEntryDto[] = [
      { task_id: 't1', kind: 'data_batch', state: 'succeeded', dbnum: 8000, start_sesno: 1170, end_sesno: 1171 },
    ];

    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(NameDiffView, { tasks, fetcher });
    app.mount(host);
    await flushUi();

    expect(host.querySelector('[data-testid="name-diff-idle"]')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="name-diff-batch-chip"]')!.click();
    await flushUi();

    expect(fetcher).toHaveBeenCalledWith(
      { dbnum: 8000, from: 1170, b: 1171, limit: 100 },
      expect.any(Object),
    );
    expect(host.querySelector('[data-testid="name-diff-rules"]')?.textContent).toContain('提资读取清单');
    expect(host.querySelectorAll('[data-testid="name-diff-row"]')).toHaveLength(2);

    // 勾选只看换号
    const renumCheckbox = host.querySelector<HTMLInputElement>('[data-testid="name-diff-renumbered-only"]')!;
    renumCheckbox.checked = true;
    renumCheckbox.dispatchEvent(new Event('change'));
    await flushUi();
    expect(host.querySelectorAll('[data-testid="name-diff-row"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="name-diff-row"]')?.textContent).toContain('/BRAN-S');

    // 点击三维定位
    host.querySelector<HTMLButtonElement>('[data-testid="name-diff-locate"]')!.click();
    expect(locateRefnoSpy).toHaveBeenCalledWith('8000/12');

    // 点击「+选中」填入 scope refno
    host.querySelector<HTMLButtonElement>('[data-testid="name-diff-add-selection"]')!.click();
    await flushUi();
    expect(host.querySelector<HTMLInputElement>('[data-testid="name-diff-input-scope"]')!.value).toContain('8000_99');

    app.unmount();
  });
});
