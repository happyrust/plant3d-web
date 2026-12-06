#!/usr/bin/env node
/**
 * plant3d-web 后端 (gen-model http_api + aios-review) SurrealDB 2.1.4-fork vs 3.3.5 (RocksDB, sync=every)
 * 五轮配对交替性能压测脚本。
 */

import { createHash } from 'node:crypto';
import { execSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function parseArgs(argv) {
  const out = {
    url21: 'http://127.0.0.1:18024',
    url335: 'http://127.0.0.1:18025',
    pid21: 0,
    pid335: 0,
    dbPid21: 0,
    dbPid335: 0,
    project: 'fullstack',
    rounds: 5,
    out: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--url-21') { out.url21 = v; i++; }
    else if (k === '--url-335') { out.url335 = v; i++; }
    else if (k === '--pid-21') { out.pid21 = Number(v); i++; }
    else if (k === '--pid-335') { out.pid335 = Number(v); i++; }
    else if (k === '--db-pid-21') { out.dbPid21 = Number(v); i++; }
    else if (k === '--db-pid-335') { out.dbPid335 = Number(v); i++; }
    else if (k === '--project') { out.project = v; i++; }
    else if (k === '--rounds') { out.rounds = Number(v); i++; }
    else if (k === '--out') { out.out = v; i++; }
  }
  if (!out.out) {
    throw new Error('--out is required');
  }
  return out;
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function stableStringify(val) {
  if (Array.isArray(val)) {
    return '[' + val.map(stableStringify).join(',') + ']';
  }
  if (val && typeof val === 'object') {
    const keys = Object.keys(val).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(val[k])).join(',') + '}';
  }
  return JSON.stringify(val);
}

function sha256(obj) {
  return createHash('sha256').update(stableStringify(obj)).digest('hex');
}

function sampleProc(pids) {
  const active = pids.filter((p) => p > 0);
  if (!active.length) return {};
  const res = spawnSync('ps', ['-o', 'pid=,%cpu=,rss=', '-p', active.join(',')], { encoding: 'utf8' });
  const out = {};
  for (const line of (res.stdout || '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length === 3) {
      out[parts[0]] = { cpu_pct: Number(parts[1]), rss_mb: Number((Number(parts[2]) / 1024).toFixed(2)) };
    }
  }
  return out;
}

async function fetchJson(url, opts = {}) {
  const resp = await fetch(url, opts);
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${url}: ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : {};
}

async function obtainToken(baseUrl, project) {
  const res = await fetchJson(`${baseUrl}/api/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'bench_user',
      project,
      role: 'admin',
    }),
  });
  const token = res?.data?.token || res?.token;
  if (!token) {
    throw new Error(`missing token in /api/auth/token response: ${JSON.stringify(res)}`);
  }
  return token;
}

async function runGetLoop(baseUrl, path, count, normalizeFn) {
  let errors = 0;
  let lastNorm = null;
  let lastRows = 0;
  const latencies = [];
  const tAll0 = performance.now();
  for (let i = 0; i < count; i++) {
    const t0 = performance.now();
    try {
      const data = await fetchJson(`${baseUrl}${path}`);
      latencies.push(performance.now() - t0);
      if (i === 0) {
        const norm = normalizeFn(data);
        lastNorm = norm.payload;
        lastRows = norm.rows;
      }
    } catch (err) {
      latencies.push(performance.now() - t0);
      errors++;
    }
  }
  const totalMs = Number((performance.now() - tAll0).toFixed(3));
  return {
    total_ms: totalMs,
    p50_ms: Number(median(latencies).toFixed(3)),
    ops: count,
    rows: lastRows,
    errors,
    sha256: sha256(lastNorm),
  };
}

async function runW5(baseUrl, token, project, count) {
  let errors = 0;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  const latencies = [];
  const fingerprints = [];
  const tAll0 = performance.now();

  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    try {
      const h = await fetchJson(`${baseUrl}/api/review/health`);
      if (i === 0) fingerprints.push({ health_status: h.status || 'ok' });
    } catch {
      errors++;
    }
    latencies.push(performance.now() - t0);
  }

  for (let i = 0; i < count; i++) {
    const t0 = performance.now();
    try {
      const created = await fetchJson(`${baseUrl}/api/review/tasks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: `BENCH_TASK_${i}`,
          description: 'surreal3 perf check',
          modelName: project,
          checkerId: 'checker_01',
          approverId: 'approver_01',
          reviewerId: 'checker_01',
          priority: 'normal',
        }),
      });
      const id = created?.task?.id || created?.id || created?.data?.id;
      if (!id) throw new Error('missing created task id');
      const fetched = await fetchJson(`${baseUrl}/api/review/tasks/${encodeURIComponent(id)}`, {
        headers,
      });
      const taskObj = fetched?.task || fetched?.data || fetched;
      if (i === 0) {
        fingerprints.push({
          title: taskObj?.title,
          modelName: taskObj?.modelName || taskObj?.model_name,
          status: taskObj?.status,
          priority: taskObj?.priority,
        });
      }
      await fetchJson(`${baseUrl}/api/review/tasks/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
    } catch (err) {
      errors++;
    }
    latencies.push(performance.now() - t0);
  }

  const totalMs = Number((performance.now() - tAll0).toFixed(3));
  return {
    total_ms: totalMs,
    p50_ms: Number(median(latencies).toFixed(3)),
    ops: 5 + count * 3,
    rows: fingerprints.length,
    errors,
    sha256: sha256(fingerprints),
  };
}

async function runArm(arm, url, serverPid, dbPid, project) {
  const token = await obtainToken(url, project);
  const procSamples = [];
  const timer = setInterval(() => {
    procSamples.push(sampleProc([serverPid, dbPid, process.pid]));
  }, 150);

  try {
    // 预热
    await fetchJson(`${url}/api/v1/health`);

    const W_HTTP1 = await runGetLoop(url, '/api/v1/health', 20, (d) => ({
      rows: 1,
      payload: { status: d.status ?? 'ok', surreal_connected: d?.surreal?.connected ?? d?.surreal_connected ?? true },
    }));

    const W_HTTP2 = await runGetLoop(url, '/api/v1/tree/roots?source=db', 30, (d) => {
      const nodes = [...(d.nodes || [])].sort((a, b) => String(a.refno).localeCompare(String(b.refno)));
      return { rows: nodes.length, payload: nodes };
    });

    const W_HTTP3 = await runGetLoop(url, '/api/v1/search?query=/1&limit=100&source=db', 30, (d) => {
      const items = [...(d.items || [])].sort((a, b) => String(a.refno).localeCompare(String(b.refno)));
      return { rows: items.length, payload: { total: d.total, items } };
    });

    const W_HTTP4 = await runGetLoop(url, '/api/v1/tree/children?refno=24384/47&source=db', 30, (d) => {
      const nodes = [...(d.nodes || [])].sort((a, b) => String(a.refno).localeCompare(String(b.refno)));
      return { rows: nodes.length, payload: nodes };
    });

    const W_HTTP5 = await runW5(url, token, project, 10);

    return { arm, W_HTTP1, W_HTTP2, W_HTTP3, W_HTTP4, W_HTTP5, proc_samples: procSamples };
  } finally {
    clearInterval(timer);
  }
}

function summarize(rounds, key) {
  const vals = rounds.map((r) => r[key].total_ms);
  return {
    median_ms: Number(median(vals).toFixed(3)),
    min_ms: Math.min(...vals),
    max_ms: Math.max(...vals),
    values_ms: vals,
    errors: rounds.reduce((acc, r) => acc + r[key].errors, 0),
    rows: rounds[rounds.length - 1][key].rows,
    sha256: rounds[rounds.length - 1][key].sha256,
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const uptimeBefore = execSync('uptime', { encoding: 'utf8' }).trim();
  const rounds21 = [];
  const rounds335 = [];

  for (let r = 1; r <= args.rounds; r++) {
    const order = [
      ['2.1.4-fork', args.url21, args.pid21, args.dbPid21],
      ['3.3.5', args.url335, args.pid335, args.dbPid335],
    ];
    if (r % 2 === 0) order.reverse();
    console.log(`Round ${r}/${args.rounds} order=${order.map((x) => x[0]).join(',')}`);
    for (const [arm, url, pid, dbPid] of order) {
      const res = await runArm(arm, url, pid, dbPid, args.project);
      res.round = r;
      if (arm === '2.1.4-fork') rounds21.push(res);
      else rounds335.push(res);
      console.log(
        `  [${arm}] H1=${res.W_HTTP1.total_ms}ms H2=${res.W_HTTP2.total_ms}ms ` +
        `H3=${res.W_HTTP3.total_ms}ms H4=${res.W_HTTP4.total_ms}ms H5=${res.W_HTTP5.total_ms}ms`
      );
    }
  }

  const uptimeAfter = execSync('uptime', { encoding: 'utf8' }).trim();
  const summary = {};
  for (const k of ['W_HTTP1', 'W_HTTP2', 'W_HTTP3', 'W_HTTP4', 'W_HTTP5']) {
    const s21 = summarize(rounds21, k);
    const s335 = summarize(rounds335, k);
    const ratio = s21.median_ms > 0 ? Number((s335.median_ms / s21.median_ms).toFixed(3)) : null;
    const speedup_pct = s21.median_ms > 0 ? Number((((s21.median_ms - s335.median_ms) / s21.median_ms) * 100).toFixed(2)) : null;
    const parity_ok =
      s21.rows === s335.rows &&
      s21.sha256 === s335.sha256 &&
      s21.errors === 0 &&
      s335.errors === 0;
    summary[k] = { '2.1.4-fork': s21, '3.3.5': s335, ratio_335_over_21: ratio, speedup_pct, parity_ok };
  }

  const report = {
    suite: 'plant3d-web-http-api',
    rounds: args.rounds,
    uptime_before: uptimeBefore,
    uptime_after: uptimeAfter,
    summary,
    rounds_21: rounds21,
    rounds_335: rounds335,
  };
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, JSON.stringify(report, null, 2), 'utf8');
  console.log('SUMMARY:', JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
