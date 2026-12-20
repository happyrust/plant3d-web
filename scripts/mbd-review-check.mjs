// Run on private host sweep output. Only the aggregate report leaves the source directory.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createServer } from 'vite';

const { values } = parseArgs({ options: {
  'payload-dir': { type: 'string' },
  'out': { type: 'string' },
  'expect-count': { type: 'string' },
} });
if (!values['payload-dir'] || !values.out) {
  throw new Error('Specify --payload-dir <private data> --out <new report directory> [--expect-count N]');
}
const expected = values['expect-count'] === undefined ? null : Number(values['expect-count']);
if (expected !== null && (!Number.isSafeInteger(expected) || expected < 1)) {
  throw new Error('--expect-count must be a positive integer');
}
const input = path.resolve(values['payload-dir']);
const out = path.resolve(values.out);
const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(path.join(input, name), 'utf8').replace(/^\uFEFF/, '');
const index = read('index.jsonl').split(/\r?\n/).filter(row => row.trim()).map(row => JSON.parse(row));
if (index.length === 0 || (expected !== null && index.length !== expected)) {
  throw new Error('Missing or unexpected number of input rows: ' + index.length);
}
const report = {
  inputs: index.length, subjectsWithPackage: 0, excluded: 0, merged: 0, records: 0, linear: 0, chains: 0,
  branchOnly: 0, implicitTube: { slopes: 0, legs: 0, double: 0, single: 0, none: 0 },
  byType: {}, missingGeometry: [], otherErrors: [], failures: [],
};
const seen = new Map();
const refnos = new Set();
const fail = (refno, reason) => report.failures.push({ refno, reason });
mkdirSync(out);
const server = await createServer({
  configFile: false, root, cacheDir: path.join(out, 'vite'), logLevel: 'error', appType: 'custom',
  resolve: { alias: { '@': path.join(root, 'src') } },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const { parseMbdV2PipeData } = await server.ssrLoadModule('/src/dimension/adapters/mbdV2Contract.ts');
  const { mbdV2ToExternalRecords } = await server.ssrLoadModule('/src/dimension/adapters/mbdV2ExternalAnnotations.ts');
  const { indexMbd } = await server.ssrLoadModule('/src/dimension/services/mbdReview.ts');
  const { toRefnoKey } = await server.ssrLoadModule('/src/utils/refnoKey.ts');
  for (const entry of index) {
    const id = toRefnoKey(entry.refno);
    if (!/^\d+_-?\d+$/.test(id) || refnos.has(id)) {
      fail(id, 'duplicate or invalid input');
      continue;
    }
    refnos.add(id);
    const raw = JSON.parse(read(id + '.json'));
    if (entry.status === 422 && raw.code === 'not_annotatable') {
      if (raw.refno && toRefnoKey(raw.refno) !== id) fail(id, 'mismatched exclusion');
      report.excluded++;
      continue;
    }
    if (entry.status !== 200 || toRefnoKey(raw.input_refno) !== id) {
      fail(id, 'unavailable or mismatched input');
      continue;
    }
    const parsed = parseMbdV2PipeData(raw);
    if (!parsed.ok || !parsed.data.subject || !parsed.data.annotation_type) {
      fail(id, 'invalid contract or missing subject/type');
      continue;
    }
    const data = parsed.data;
    const subject = toRefnoKey(data.subject.refno);
    const type = data.annotation_type;
    const signature = createHash('sha256').update(JSON.stringify([
      type, data.subject, data.primitives, data.meta.source_version, data.meta.geometry_space,
      data.meta.source_to_design, data.meta.coverage,
    ])).digest('hex');
    if (seen.has(subject)) {
      if (seen.get(subject) !== signature) fail(id, 'conflicting subject payloads');
      report.merged++;
      continue;
    }
    seen.set(subject, signature);
    report.subjectsWithPackage++;
    const stats = report.byType[type] ??= { subjects: 0, empty: 0, linear: 0, branchOnly: 0 };
    stats.subjects++;
    if (data.primitives.length === 0) stats.empty++;
    const errors = data.issues.filter(issue => issue.severity === 'error');
    for (const issue of errors) {
      if (issue.rule_id === 'civil.geometry_missing' && !data.primitives.length) {
        report.missingGeometry.push(subject);
        if (!data.issues.some(note => note.rule_id === 'data.view_issue')) fail(id, 'missing geometry detail');
      } else {
        report.otherErrors.push({ subject, rule: issue.rule_id ?? null });
        fail(id, 'unresolved error');
      }
    }
    const mapped = mbdV2ToExternalRecords(data);
    if (mapped.skipped.length) fail(id, 'mapping skipped a primitive');
    const review = indexMbd(mapped.records);
    const chains = new Set();
    const primitives = new Map(data.primitives.map(p => [p.id, p]));
    const matched = review.include({ members: [subject] });
    for (const record of mapped.records) {
      const info = record.mbd;
      report.records++;
      if (!info || info.subject !== subject) {
        fail(id, 'missing association metadata');
        continue;
      }
      const primitive = primitives.get(record.id);
      const expectedMembers = new Set(info.primitiveIds.flatMap(pid => {
        const part = primitives.get(pid);
        const span = toRefnoKey(part?.object_refno);
        const endpoints = span.split('~');
        const implicit = ['em4_pipe', 'em9_pipe'].includes(type)
          && (part?.kind === 'slope_mark' || (part?.kind === 'aid_line' && part.function === '坡度'))
          && endpoints.length === 2 && endpoints.every((value, i) =>
          value === (i ? 'Tail' : 'Head') || /^\d+_\d+$/.test(value));
        if (implicit) {
          const expected = [...new Set(endpoints.filter(e => /^\d/.test(e)))];
          if (info.object !== span || JSON.stringify(info.tubeEndpoints) !== JSON.stringify(expected)
            || review.byMember.has(span) || expected.some(e => !review.byTubeEndpoint.get(e)?.has(record.id))) {
            fail(id, 'incorrect tube endpoint association');
          }
          if (part.kind === 'aid_line') report.implicitTube.legs++;
          else {
            report.implicitTube.slopes++;
            report.implicitTube[['none', 'single', 'double'][expected.length]]++;
          }
        }
        return [implicit ? undefined : part?.object_refno, ...(part?.node_refnos ?? [])].map(toRefnoKey).filter(Boolean);
      }));
      if (expectedMembers.size !== info.members.length || info.members.some(member =>
        !expectedMembers.has(member) || !review.byMember.get(member)?.has(record.id))) {
        fail(id, 'incorrect explicit member association');
      }
      if (primitive?.kind === 'linear_dim') {
        report.linear++;
        stats.linear++;
        const chain = review.chainOf(record);
        if (!chain || chain.warning) fail(id, 'missing or inconsistent chain');
        else chains.add(chain.id);
      }
      const branchOnly = !expectedMembers.size && primitive?.kind === 'linear_dim'
        && primitive.sub_kind === 'main' && data.subject.noun === 'BRAN'
        && (type === 'em4_pipe' || type === 'em9_pipe');
      if (Boolean(info.subjectOnlyBranch) !== branchOnly) fail(id, 'wrong branch-only classification');
      if (branchOnly) {
        stats.branchOnly++;
        report.branchOnly++;
        if (info.object || info.members.length || !matched.has(record.id)
          || review.byMember.get(subject)?.has(record.id) || !review.byBranchSubject.get(subject)?.has(record.id)) {
          fail(id, 'branch lookup leaked into member index or failed to resolve');
        }
      }
    }
    report.chains += chains.size;
  }
} finally {
  await server.close();
}
if (!report.linear || !report.chains) fail('', 'no usable dimension chains');
// This gate checks identity, mapping and indexing. Geometry quality remains
// independent: an explained empty package must still be flagged for review.
const ok = report.failures.length === 0;
const geometryComplete = !report.missingGeometry.length && !report.otherErrors.length;
writeFileSync(path.join(out, 'review.json'), JSON.stringify({ ok, geometryComplete, ...report }, null, 2) + '\n');
console.log(JSON.stringify({ ok, geometryComplete, ...report, failures: report.failures.slice(0, 8) }));
if (!ok) process.exitCode = 1;
