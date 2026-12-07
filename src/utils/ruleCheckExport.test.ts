import { describe, expect, it, vi } from 'vitest';

import {
  buildRuleCheckCsv,
  buildRuleCheckJson,
  escapeCsvCell,
  formatExportTimestamp,
  triggerTextDownload,
} from './ruleCheckExport';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';

describe('ruleCheckExport', () => {
  it('escapes commas, double quotes, and newlines according to RFC 4180', () => {
    expect(escapeCsvCell('plain')).toBe('plain');
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell(undefined)).toBe('');
  });

  it('builds UTF-8 BOM CSV with Chinese headers, firezone color, hasColumn, and numeric metrics', () => {
    const violations: UnifiedRuleViolation[] = [
      {
        key: 'k1',
        engine: 'rooms',
        ruleId: 'ELEC-250',
        issue: 250,
        discipline: '电气',
        title: '配电室通道',
        requirement: '>=1500mm',
        sourceLabel: '24381_100',
        targetLabel: '24381_101',
        roomNum: 'R101',
        measuredMm: 1100.5,
        thresholdMm: 1500,
        marginMm: -399.5,
        hasColumn: true,
        severity: 'violation',
        highlightRefnos: ['24381_100', '24381_101'],
        detail: '通道局部有柱, 实测不足',
      },
      {
        key: 'k2',
        engine: 'attrs',
        ruleId: 'ELEC-282',
        issue: 282,
        discipline: '电气',
        title: '火灾分区',
        requirement: '扩散性红/局部性黄',
        sourceLabel: 'CTRAY 24381_500',
        targetLabel: '-',
        severity: 'violation',
        highlightColor: 'red',
        highlightRefnos: ['24381_500'],
        detail: '扩散性火灾分区',
      },
    ];

    const csv = buildRuleCheckCsv(violations);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('引擎,规则ID,工单号,专业');
    expect(lines[0]).toContain('实测值,阈值,裕度,单位');
    expect(lines[1]).toContain('房间语义,ELEC-250,#250,电气');
    expect(lines[1]).toContain(',R101,是,');
    expect(lines[1]).toContain('1100.5,1500.0,-399.5,mm,24381_100;24381_101,"通道局部有柱, 实测不足"');
    expect(lines[2]).toContain('红(扩散性火灾)');
    // Line 2 has no numeric metrics -> 实测值,阈值,裕度,单位 are all blank
    expect(lines[2]).toContain('CTRAY 24381_500,-,,,,,24381_500');
  });

  it('writes non-mm unit column values for doors, slopes, angles, and firezone counts and blanks sentinel rows', () => {
    const violations: UnifiedRuleViolation[] = [
      {
        key: 'u1',
        engine: 'rooms',
        ruleId: 'elec-031',
        issue: 272,
        discipline: '电气',
        title: '配电室出口数',
        requirement: '≥2个出口',
        sourceLabel: 'R201',
        targetLabel: '-',
        roomNum: 'R201',
        measuredMm: 1,
        thresholdMm: 2,
        marginMm: -1,
        unit: 'mm',
        severity: 'violation',
        highlightRefnos: [],
        detail: '出口数量不足',
      },
      {
        key: 'u2',
        engine: 'bran',
        ruleId: 'inst-024',
        issue: 224,
        discipline: '仪控',
        title: '仪表管坡度',
        requirement: '≥1%',
        sourceLabel: 'TUBE 1',
        targetLabel: 'TUBE 2',
        measuredMm: 0.4,
        thresholdMm: 1.0,
        marginMm: -0.6,
        unit: '%',
        severity: 'violation',
        highlightRefnos: [],
        detail: '坡度不足',
      },
      {
        key: 'u3',
        engine: 'bran',
        ruleId: 'layout-029',
        issue: 204,
        discipline: '布置',
        title: '垂直管仪表朝向',
        requirement: '不自上而下',
        sourceLabel: 'INST 1',
        targetLabel: 'TUBE 1',
        measuredMm: 90,
        thresholdMm: 85,
        marginMm: -5,
        unit: '项',
        severity: 'violation',
        highlightRefnos: [],
        detail: '向下立管',
      },
      {
        key: 'u4',
        engine: 'attrs',
        ruleId: 'elec-042',
        issue: 282,
        discipline: '电气',
        title: '扩散性火灾分区',
        requirement: '按房间触发数',
        sourceLabel: 'CTRAY 1',
        targetLabel: 'R201',
        measuredMm: 2,
        severity: 'violation',
        highlightRefnos: [],
        detail: '跨区触发',
      },
      {
        key: 'u5',
        engine: 'rooms',
        ruleId: 'elec-027',
        issue: 268,
        discipline: '电气',
        title: '互斥安全序列电气设备',
        requirement: '不混放',
        sourceLabel: 'EQUI 1',
        targetLabel: 'EQUI 2',
        measuredMm: 0,
        thresholdMm: 0,
        marginMm: -1,
        unit: 'mm',
        severity: 'violation',
        highlightRefnos: [],
        detail: '混放互斥设备',
      },
    ];
    const csv = buildRuleCheckCsv(violations);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[1]).toContain('1.0,2.0,-1.0,个,');
    expect(lines[2]).toContain('0.4,1.0,-0.6,%,');
    expect(lines[3]).toContain('90.0,85.0,-5.0,°,');
    expect(lines[4]).toContain('2.0,,,项,');
    expect(lines[5]).toContain('EQUI 1,EQUI 2,,,,,,混放互斥设备');

    const json = JSON.parse(buildRuleCheckJson({
      summary: { rulesRun: 5, totalReported: 5, violations: 5, reminders: 0, semiAuto: 0, firezones: 0, totalElapsedMs: 5 },
      warnings: [],
      batches: [],
      results: [],
      violations,
    }));
    expect(json.violations.map((x: { unit?: string }) => x.unit ?? null)).toEqual(['个', '%', '°', '项', null]);
  });

  it('appends accuracy, exact surface distance and BRAN columns after the detail column', () => {
    const csv = buildRuleCheckCsv([
      {
        key: 'k3',
        engine: 'spatial',
        ruleId: 'hvac-001',
        issue: 287,
        discipline: '通风',
        title: '两风管净距',
        requirement: '≥100 mm',
        sourceLabel: 'STRT 24381_58129',
        targetLabel: 'ELBO 24383_75979',
        measuredMm: 47.1,
        thresholdMm: 100,
        marginMm: -52.9,
        severity: 'violation',
        highlightRefnos: ['24381_58129', '24383_75979'],
        detail: '净距不足',
        accuracy: 'exact',
        exactSurfaceMm: 52.1,
        copyNamed: true,
        fingerprint: 'v1:0123456789abcdef01234567',
        fingerprintSource: 'server',
      },
      {
        key: 'k4',
        engine: 'bran',
        ruleId: 'hyd-007',
        issue: 320,
        discipline: '水工',
        title: '相邻弯管间直管段',
        requirement: '按外径',
        sourceLabel: 'ELBO 24381_145031',
        targetLabel: 'ELBO 24381_145034',
        severity: 'violation',
        highlightRefnos: ['24381_145031'],
        detail: '直管段不足',
        branchRefno: '24381_145018',
      },
    ]);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[0]!.endsWith('详情,口径,网格外表面距(mm),所在BRAN,复制副本,指纹')).toBe(true);
    expect(lines[1]!.endsWith('净距不足,网格精算,52.1,,是,v1:0123456789abcdef01234567')).toBe(true);
    expect(lines[2]!.endsWith('直管段不足,,,24381_145018,,legacy:bran:hyd-007:24381_145018::24381_145031|ELBO 24381_145031->ELBO 24381_145034')).toBe(true);
  });

  it('builds structured schema v1 JSON report and formats timestamp', () => {
    const jsonText = buildRuleCheckJson({
      exportedAt: '2026-11-22T14:00:00.000Z',
      summary: {
        rulesRun: 2,
        totalReported: 1,
        violations: 1,
        reminders: 0,
        semiAuto: 0,
        firezones: 1,
        totalElapsedMs: 14,
      },
      warnings: ['w1'],
      batches: [
        {
          engine: 'spatial',
          treeState: 'ready',
          scopeApplied: ['24381/46775'],
          rulesRun: 1,
          elapsedMs: 10,
          warnings: [],
          precise: true,
          preciseStatus: 'partial',
          precisePairsTotal: 359190,
          precisePairsCapped: 59190,
          results: [],
        },
        {
          engine: 'bran',
          rulesRun: 1,
          elapsedMs: 4,
          warnings: [],
          bransTotal: 1490,
          bransChecked: 1396,
          bransSkipped: 0,
          bransMissingDb: 94,
          bransFailed: 0,
          results: [],
        },
      ],
      results: [
        {
          engine: 'spatial',
          id: 'layout-022',
          issue: 192,
          discipline: '布置',
          title: '双金属温度计管座安装空间',
          requirement: '≥300mm',
          checkedCount: 5,
          violationTotal: 1,
          truncated: false,
          warnings: [],
          violations: [],
          relation: {
            kind: 'exact',
            peerId: 'layout-023',
            isSecondary: false,
            note: '与 layout-023 完全等价',
          },
        },
      ],
      violations: [
        {
          key: 'json-fallback-1',
          engine: 'spatial',
          ruleId: 'LAY-001',
          issue: 178,
          discipline: '布置',
          title: '净距',
          requirement: '>=300mm',
          sourceLabel: 'PIPE 24381_10',
          targetLabel: 'WALL 24381_20',
          unit: 'mm',
          severity: 'violation',
          highlightRefnos: ['24381_10', '24381_20'],
          detail: '实测 50mm',
        },
      ],
    });
    const parsed = JSON.parse(jsonText);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.exportedAt).toBe('2026-11-22T14:00:00.000Z');
    expect(parsed.summary.firezones).toBe(1);
    expect(parsed.violations[0].fingerprint).toContain('legacy:spatial:');
    expect(parsed.violations[0].fingerprintSource).toBe('fallback');
    expect(parsed.batches[0]).toMatchObject({
      scopeApplied: ['24381/46775'],
      preciseStatus: 'partial',
      precisePairsTotal: 359190,
      precisePairsCapped: 59190,
    });
    expect(parsed.batches[1]).toMatchObject({
      bransTotal: 1490,
      bransChecked: 1396,
      bransMissingDb: 94,
      bransFailed: 0,
    });
    expect(parsed.results[0].relation).toEqual({
      kind: 'exact',
      peerId: 'layout-023',
      isSecondary: false,
      note: '与 layout-023 完全等价',
    });
    expect(formatExportTimestamp(new Date(2026, 10, 22, 9, 5, 3))).toBe('20261122-090503');
  });

  it('creates an anchor download and revokes object URL cleanly', () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:rule-check-1');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    triggerTextDownload('hello', 'report.csv', 'text/csv;charset=utf-8;');

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:rule-check-1');

    createSpy.mockRestore();
    revokeSpy.mockRestore();
    clickSpy.mockRestore();
  });
});
