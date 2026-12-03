import { describe, expect, it } from 'vitest';

import {
  assignFallbackRuleFingerprints,
  buildBaselineSnapshot,
  buildBaselineStorageKey,
  clearRuleCheckBaseline,
  computeFallbackViolationFingerprint,
  diffViolationsAgainstBaseline,
  loadRuleCheckBaseline,
  resolveViolationFingerprint,
  saveRuleCheckBaseline,
} from './ruleCheckBaseline';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';

function mkViolation(overrides: Partial<UnifiedRuleViolation> = {}): UnifiedRuleViolation {
  return {
    key: 'k1',
    fingerprint: 'v1:111111111111111111111111',
    fingerprintSource: 'server',
    engine: 'spatial',
    ruleId: 'layout-001',
    issue: 178,
    discipline: '布置',
    title: '管道与墙净距',
    requirement: '>=100 mm',
    sourceLabel: 'TUBI 24381_10',
    targetLabel: 'WALL 24381_20',
    measuredMm: 20,
    thresholdMm: 100,
    marginMm: -80,
    unit: 'mm',
    severity: 'violation',
    highlightRefnos: ['24381_10', '24381_20'],
    detail: '实测 20.0 mm',
    ...overrides,
  };
}

describe('ruleCheckBaseline', () => {
  it('computes order-invariant legacy fallback fingerprints for spatial violations', () => {
    const a = computeFallbackViolationFingerprint({
      engine: 'spatial',
      ruleId: 'layout-005',
      sourceLabel: 'PIPE 1',
      targetLabel: 'PIPE 2',
      highlightRefnos: ['24381/100', '24381/200'],
    });
    const b = computeFallbackViolationFingerprint({
      engine: 'spatial',
      ruleId: 'layout-005',
      sourceLabel: 'PIPE 2',
      targetLabel: 'PIPE 1',
      highlightRefnos: ['24381_200', '24381_100'],
    });
    expect(a).toBe(b);
    expect(a.startsWith('legacy:spatial:layout-005:')).toBe(true);
  });

  it('builds deduplicated snapshot, detects truncation, and diffs added/unchanged/resolved accurately', () => {
    const vKeep = mkViolation({ key: 'keep', fingerprint: 'v1:aaaa00000000000000000001' });
    const vKeepDup = mkViolation({ key: 'keep-dup', fingerprint: 'v1:aaaa00000000000000000001' });
    const vResolve = mkViolation({
      key: 'res',
      fingerprint: 'v1:bbbb00000000000000000002',
      ruleId: 'elec-b25',
      engine: 'rooms',
      roomNum: 'R112',
    });

    const snapshot = buildBaselineSnapshot([vKeep, vKeepDup, vResolve], {
      scopeSummary: '全部引擎 · 全项目',
      createdAt: '2026-12-03T00:00:00.000Z',
      results: [
        { engine: 'spatial', truncated: false, violationTotal: 1, violations: [vKeep] },
        { engine: 'rooms', truncated: true, violationTotal: 800, violations: [vResolve] },
      ],
    });

    expect(snapshot.truncated).toBe(true);
    expect(snapshot.totalCount).toBe(2);
    expect(snapshot.engines).toEqual(['spatial', 'rooms']);

    const vAdded = mkViolation({ key: 'add', fingerprint: 'v1:cccc00000000000000000003' });
    const diff = diffViolationsAgainstBaseline([vKeep, vAdded], snapshot);

    expect(diff.counts).toEqual({
      added: 1,
      unchanged: 1,
      resolved: 1,
      uncompared: 0,
      baselineTotal: 2,
      currentTotal: 2,
    });
    expect(diff.statusByFingerprint['v1:aaaa00000000000000000001']).toBe('unchanged');
    expect(diff.statusByFingerprint['v1:cccc00000000000000000003']).toBe('added');
    expect(diff.resolvedEntries.map((e) => e.fingerprint)).toEqual(['v1:bbbb00000000000000000002']);
  });

  it('persists, reloads, handles corrupt JSON, handles QuotaExceededError, and clears storage cleanly', () => {
    const storeMap = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return storeMap.size;
      },
      clear: () => storeMap.clear(),
      getItem: (k) => storeMap.get(k) ?? null,
      key: (i) => Array.from(storeMap.keys())[i] ?? null,
      removeItem: (k) => {
        storeMap.delete(k);
      },
      setItem: (k, v) => {
        storeMap.set(k, v);
      },
    };

    const storageKey = buildBaselineStorageKey('AvevaMarineSample', 'ALL');
    const snap = buildBaselineSnapshot([mkViolation()], {
      scopeSummary: '空间净距',
      results: [{ engine: 'spatial', truncated: false, violationTotal: 1, violations: [mkViolation()] }],
    });

    expect(saveRuleCheckBaseline(storageKey, snap, memoryStorage)).toEqual({ ok: true });
    expect(loadRuleCheckBaseline(storageKey, memoryStorage)?.totalCount).toBe(1);

    memoryStorage.setItem(storageKey, '{bad-json');
    expect(loadRuleCheckBaseline(storageKey, memoryStorage)).toBeNull();

    const quotaStorage: Storage = {
      ...memoryStorage,
      setItem: () => {
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      },
    };
    const fail = saveRuleCheckBaseline(storageKey, snap, quotaStorage);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.reason).toBe('quota');

    clearRuleCheckBaseline(storageKey, memoryStorage);
    expect(loadRuleCheckBaseline(storageKey, memoryStorage)).toBeNull();
  });

  it('resolves legacy fallback when server fingerprint is omitted', () => {
    const v = mkViolation({ fingerprint: undefined, fingerprintSource: undefined });
    const resolved = resolveViolationFingerprint(v);
    expect(resolved.source).toBe('fallback');
    expect(resolved.fingerprint.startsWith('legacy:')).toBe(true);
  });

  it('disambiguates legacy fallback collisions sharing branchRefno or highlightRefnos and excludes uncompared engines from resolved', () => {
    const a = mkViolation({
      key: 'b1',
      fingerprint: undefined,
      fingerprintSource: undefined,
      engine: 'bran',
      ruleId: 'hyd-007',
      branchRefno: '24381_145000',
      sourceLabel: 'ELBO 1',
      targetLabel: 'VALV 2',
      highlightRefnos: ['24381_145000'],
    });
    const b = mkViolation({
      key: 'b2',
      fingerprint: undefined,
      fingerprintSource: undefined,
      engine: 'bran',
      ruleId: 'hyd-007',
      branchRefno: '24381_145000',
      sourceLabel: 'ELBO 3',
      targetLabel: 'VALV 4',
      highlightRefnos: ['24381_145000'],
    });
    const bDup = { ...b, key: 'b2-dup' };
    const stamped = assignFallbackRuleFingerprints([a, b, bDup]);
    expect(new Set(stamped.map((x) => x.fingerprint)).size).toBe(3);
    expect(stamped[2]!.fingerprint?.endsWith('#1')).toBe(true);

    const snap = buildBaselineSnapshot([
      mkViolation({ key: 's1', fingerprint: 'v1:1111', engine: 'spatial', ruleId: 'layout-001' }),
      mkViolation({ key: 'r1', fingerprint: 'v1:2222', engine: 'rooms', ruleId: 'room-001' }),
    ], {
      scopeSummary: 'all',
      results: [
        { engine: 'spatial', truncated: false, violationTotal: 1, violations: [] },
        { engine: 'rooms', truncated: false, violationTotal: 1, violations: [] },
      ],
    });
    const partial = diffViolationsAgainstBaseline([], snap, {
      completedEngines: new Set(['spatial']),
      executedRuleKeys: new Set(['spatial:layout-001']),
    });
    expect(partial.counts.resolved).toBe(1);
    expect(partial.counts.uncompared).toBe(1);
    expect(partial.resolvedEntries.map((x) => x.fingerprint)).toEqual(['v1:1111']);
  });

  it('drops corrupted localStorage entries safely instead of throwing during render', () => {
    const storeMap = new Map<string, string>();
    const storage: Storage = {
      get length() { return storeMap.size; },
      clear: () => storeMap.clear(),
      getItem: (k) => storeMap.get(k) ?? null,
      key: (i) => Array.from(storeMap.keys())[i] ?? null,
      removeItem: (k) => { storeMap.delete(k); },
      setItem: (k, v) => { storeMap.set(k, v); },
    };
    const key = buildBaselineStorageKey('Proj', 'ALL');
    storage.setItem(key, JSON.stringify({
      schemaVersion: 1,
      createdAt: '2026-12-03T00:00:00.000Z',
      entries: {
        bad: { ruleId: 'layout-001', engine: 'invalid-engine' },
        good: { engine: 'spatial', ruleId: 'layout-001', detail: 123, highlightRefnos: ['24381_1', 99] },
      },
    }));
    const loaded = loadRuleCheckBaseline(key, storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.totalCount).toBe(1);
    expect(loaded?.entries.good?.detail).toBe('');
    expect(loaded?.entries.good?.highlightRefnos).toEqual(['24381_1']);
  });
});
