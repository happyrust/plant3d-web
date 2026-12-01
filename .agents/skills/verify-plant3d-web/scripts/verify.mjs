#!/usr/bin/env node
/**
 * verify-plant3d-web 的命令行入口：启动、体检、驱动、清理。用法与约定见上一级的 SKILL.md。
 *
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch  [--backend <url>] [--port <n>]
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs doctor  [--run <id>]
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs forms   [--run <id>] [--user SJ] [--status approved]
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive landing --form <FORM-…> --user <SJ|JH|SH|PZ>
 *        [--open-sheet | --open-ribbon <commandId>] [--expect-testid <id>]… [--expect-text <文字>]… [--reject-text <文字>]…
 *        [--expect-rows <n>]
 *        [--poll-ms <毫秒> --expect-polls <n>] [--bad-token]
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive acceptance <tc1|tc2|resave> --allow-writes
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs cleanup [--run <id>] [--keep-forms]
 *   node .agents/skills/verify-plant3d-web/scripts/verify.mjs status  [--run <id>]
 *
 * 每次 launch 是一轮（run）：产物、日志、证据都在 tmp/verify-plant3d-web/<runId>/ 下（tmp/ 已被 .gitignore 忽略）。
 * 不带 --run 时取最近一轮。
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, '../../../..');
const RUNS = path.join(REPO, 'tmp', 'verify-plant3d-web');
const SERVE = path.join(SCRIPT_DIR, 'serve.mjs');
const ACCEPTANCE = path.join(REPO, 'scripts', 'online-review-acceptance.mjs');
const SUPPLEMENT = path.join(SCRIPT_DIR, 'supplement.mjs');
const DEFAULT_BACKEND = 'http://127.0.0.1:8022';
const PORT_RANGE = [4180, 4199];
const ROLES = { SJ: 'sj', JH: 'jd', SH: 'sh', PZ: 'pz' };
const BOOLEAN_FLAGS = new Set(['allow-writes', 'open-sheet', 'bad-token', 'keep-forms', 'json', 'help']);
const REPEATABLE = new Set(['expect-testid', 'expect-text', 'reject-text']);
// 与仓库里现有的 Playwright 脚本一致：软渲染出图，绕开本机系统代理
const BROWSER_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--proxy-server=direct://',
  '--proxy-bypass-list=*',
];

class VerifyError extends Error {}

function fail(message) {
  throw new VerifyError(message);
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      options[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) fail(`--${key} 需要一个值`);
    i += 1;
    if (REPEATABLE.has(key)) {
      options[key] = [...(options[key] ?? []), value];
    } else {
      options[key] = value;
    }
  }
  return { positional, options };
}

function git(args, encoding = 'utf8') {
  const result = spawnSync('git', args, { cwd: REPO, encoding, maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) fail(`git ${args.join(' ')} 失败：${String(result.stderr).slice(0, 300)}`);
  return result.stdout;
}

/** 构建时与体检时各算一次：HEAD + 工作区状态 + 未提交的差异。对不上就说明产物不是当前代码。 */
function worktreeFingerprint() {
  const hash = crypto.createHash('sha1');
  hash.update(git(['rev-parse', 'HEAD']));
  hash.update(git(['status', '--porcelain', '--untracked-files=all', '--', 'src', 'public', 'index.html', 'pms-review-simulator.html', 'package.json', 'vite.config.ts']));
  hash.update(git(['diff', 'HEAD', '--', 'src', 'public', 'index.html', 'pms-review-simulator.html', 'package.json', 'vite.config.ts'], 'buffer'));
  return hash.digest('hex');
}

async function request(method, url, { body, token, timeoutMs = 20_000 } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 不是 JSON，保留原文
    }
    return { status: response.status, json, text };
  } catch (error) {
    return { status: 0, json: null, text: String(error?.cause?.code ?? error?.message ?? error) };
  }
}

async function mintToken(origin, project, user) {
  const role = ROLES[user];
  if (!role) fail(`不认识的用户 ${user}，可用：${Object.keys(ROLES).join(' / ')}`);
  const minted = await request('POST', `${origin}/api/auth/token`, { body: { project_id: project, user_id: user, user_name: user, role } });
  const token = minted.json?.data?.token ?? minted.json?.token;
  if (minted.status !== 200 || !token) fail(`领 ${user} 的 token 失败：HTTP ${minted.status} ${minted.text.slice(0, 200)}`);
  return token;
}

async function queryForm(origin, formId, user, token) {
  const response = await request('POST', `${origin}/api/review/workflow/sync`, {
    body: { form_id: formId, token, action: 'query', actor: { id: user, name: user, roles: ROLES[user] } },
    timeoutMs: 30_000,
  });
  const data = response.json?.data ?? {};
  return {
    http: response.status,
    taskId: data.task_id ?? null,
    formStatus: data.form_status ?? null,
    taskStatus: data.task_status ?? null,
    currentNode: data.current_node ?? null,
    records: Array.isArray(data.records) ? data.records.length : 0,
    annotationStates: Array.isArray(data.annotation_states) ? data.annotation_states.length : 0,
  };
}

// ---------------------------------------------------------------------------
// 轮次状态
// ---------------------------------------------------------------------------
function runFile(runId) {
  return path.join(RUNS, runId, 'run.json');
}

function saveRun(run) {
  fs.writeFileSync(runFile(run.runId), `${JSON.stringify(run, null, 2)}\n`);
}

function loadRun(options) {
  const latestFile = path.join(RUNS, 'latest.txt');
  const runId = options.run ?? (fs.existsSync(latestFile) ? fs.readFileSync(latestFile, 'utf8').trim() : null);
  if (!runId) fail('还没有任何一轮。先执行 launch。');
  if (!fs.existsSync(runFile(runId))) fail(`找不到这一轮：${runId}`);
  return JSON.parse(fs.readFileSync(runFile(runId), 'utf8'));
}

async function instanceIdentity(run) {
  const response = await request('GET', `${run.baseUrl}/__verify/instance`, { timeoutMs: 3000 });
  return response.status === 200 ? response.json : null;
}

function nextEvidenceDir(run, name) {
  const root = path.join(RUNS, run.runId, 'evidence');
  fs.mkdirSync(root, { recursive: true });
  const index = fs.readdirSync(root).length + 1;
  const dir = path.join(root, `${String(index).padStart(2, '0')}-${name.replace(/[^A-Za-z0-9._-]+/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------------------
// launch
// ---------------------------------------------------------------------------
function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function pickPort(requested) {
  if (requested) {
    if (!(await portFree(Number(requested)))) fail(`端口 ${requested} 已被占用`);
    return Number(requested);
  }
  for (let port = PORT_RANGE[0]; port <= PORT_RANGE[1]; port += 1) {
    if (await portFree(port)) return port;
  }
  return fail(`${PORT_RANGE[0]}-${PORT_RANGE[1]} 没有空闲端口，用 --port 指定一个`);
}

function runLogged(command, args, logFile, extra = {}) {
  const fd = fs.openSync(logFile, 'a');
  try {
    return spawnSync(command, args, { cwd: REPO, stdio: ['ignore', fd, fd], ...extra }).status;
  } finally {
    fs.closeSync(fd);
  }
}

async function launch(options) {
  const backend = (options.backend || process.env.VERIFY_BACKEND || DEFAULT_BACKEND).replace(/\/$/, '');
  const viteBin = path.join(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) fail('没有 node_modules。先在仓库根目录执行 npm ci。');

  const health = await request('GET', `${backend}/api/v1/health`);
  if (health.status !== 200) {
    fail(`后端 ${backend} 不可用（/api/v1/health → ${health.status || health.text}）。联调后端是本机 8022；本技能不负责起停后端。`);
  }
  const project = health.json?.project || 'AvevaMarineSample';

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const runId = `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
  const runDir = path.join(RUNS, runId);
  const distDir = path.join(runDir, 'dist');
  fs.mkdirSync(runDir, { recursive: true });
  const port = await pickPort(options.port);
  const buildLog = path.join(runDir, 'build.log');

  // Word 预览要用的 Zrimo 运行时资源；npm run build 的 prebuild 会拷，build-only 不会
  if (!fs.existsSync(path.join(REPO, 'public', 'vendor', 'zrimo', 'workers'))) {
    const status = runLogged('npm run zrimo:assets', [], buildLog, { shell: true });
    if (status !== 0) fail(`npm run zrimo:assets 失败，见 ${buildLog}`);
  }
  console.log(`[verify] 构建 ${git(['rev-parse', '--short=8', 'HEAD']).trim()} → ${path.relative(REPO, distDir)}`);
  const buildStatus = runLogged(process.execPath, [viteBin, 'build', '--outDir', distDir, '--emptyOutDir'], buildLog);
  if (buildStatus !== 0 || !fs.existsSync(path.join(distDir, 'index.html'))) fail(`vite build 失败，见 ${buildLog}`);

  const commit = git(['rev-parse', 'HEAD']).trim();
  const dirty = git(['status', '--porcelain']).trim().length > 0;
  const fingerprint = worktreeFingerprint();
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  fs.writeFileSync(
    path.join(distDir, 'version.json'),
    `${JSON.stringify({ version: pkg.version, commit, buildDate: new Date().toISOString(), verifyRun: runId, dirty }, null, 2)}\n`,
  );

  const serverLog = fs.openSync(path.join(runDir, 'server.log'), 'a');
  const child = spawn(
    process.execPath,
    [SERVE, '--dist', distDir, '--port', String(port), '--backend', backend, '--run', runId],
    { cwd: REPO, detached: true, stdio: ['ignore', serverLog, serverLog], windowsHide: true },
  );
  child.unref();
  fs.closeSync(serverLog);

  const baseUrl = `http://127.0.0.1:${port}`;
  const run = {
    runId,
    createdAt: new Date().toISOString(),
    repo: REPO,
    commit,
    dirty,
    fingerprint,
    backend,
    backendVersion: health.json?.version ?? null,
    backendBuild: health.json?.build_id ?? null,
    project,
    port,
    baseUrl,
    pid: child.pid,
    distDir,
    localEnvFiles: fs.readdirSync(REPO).filter((name) => /^\.env(\.|$)/.test(name) && name !== '.env.example'),
    created: [],
    stoppedAt: null,
  };
  saveRun(run);
  fs.writeFileSync(path.join(RUNS, 'latest.txt'), `${runId}\n`);

  const deadline = Date.now() + 20_000;
  let identity = null;
  while (Date.now() < deadline && !identity) {
    identity = await instanceIdentity(run);
    if (!identity) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (identity?.runId !== runId) fail(`站点进程没有起来，见 ${path.join(runDir, 'server.log')}`);

  if (run.localEnvFiles.length) {
    console.log(`[verify] 注意：检出里有本地环境文件 ${run.localEnvFiles.join(', ')}，构建会读它们，产物可能与部署的不同。`);
  }
  console.log(JSON.stringify({ runId, baseUrl, backend, backendVersion: run.backendVersion, project, commit, dirty, runDir: path.relative(REPO, runDir) }, null, 2));
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------
function loadPlaywright() {
  try {
    return createRequire(path.join(REPO, 'package.json'))('playwright');
  } catch {
    return fail('仓库依赖里没有 playwright。先执行 npm ci。');
  }
}

async function openBrowser(channel) {
  const { chromium } = loadPlaywright();
  const launchOptions = { headless: true, args: BROWSER_ARGS };
  // chrome = 本机装的 Chrome（仓库的 playwright.config.ts 同样用它）；chromium = Playwright 自带的浏览器
  if (channel !== 'chromium') launchOptions.channel = channel;
  return chromium.launch(launchOptions);
}

async function doctor(options) {
  const run = loadRun(options);
  const channel = options.channel || 'chrome';
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

  const identity = await instanceIdentity(run);
  add('instance', identity?.runId === run.runId && identity?.pid === run.pid, identity ?? `${run.baseUrl} 没有应答；这一轮${run.stoppedAt ? '已清理' : '的站点进程不在了'}`);

  const version = await request('GET', `${run.baseUrl}/version.json`, { timeoutMs: 5000 });
  const head = git(['rev-parse', 'HEAD']).trim();
  const fresh = version.json?.commit === head && run.fingerprint === worktreeFingerprint();
  add('build', version.status === 200 && fresh, {
    served: version.json?.commit?.slice(0, 8) ?? null,
    head: head.slice(0, 8),
    note: fresh ? '产物与当前代码一致' : '代码在构建之后变过，重新 launch',
  });

  const health = await request('GET', `${run.baseUrl}/api/v1/health`);
  add('backend', health.status === 200 && health.json?.status === 'ok', {
    via: `${run.baseUrl}/api → ${run.backend}`,
    http: health.status,
    version: health.json?.version ?? null,
    build: health.json?.build_id ?? null,
    project: health.json?.project ?? null,
  });

  const reviewHealth = await request('GET', `${run.baseUrl}/api/review/health`);
  add('review-api', reviewHealth.status === 200, { http: reviewHealth.status, body: reviewHealth.json ?? reviewHealth.text.slice(0, 120) });

  try {
    const token = await mintToken(run.baseUrl, run.project, 'SJ');
    const verified = await request('POST', `${run.baseUrl}/api/auth/verify`, { body: { token } });
    const tasks = await request('GET', `${run.baseUrl}/api/review/tasks`, { token });
    const claims = verified.json?.data?.claims ?? null;
    add('auth', verified.json?.data?.valid === true && tasks.status === 200, {
      verify: verified.status,
      claims: claims ? { userId: claims.userId ?? claims.user_id ?? null, role: claims.role ?? null } : null,
      forms: Array.isArray(tasks.json?.tasks) ? tasks.json.tasks.length : null,
    });
  } catch (error) {
    add('auth', false, error.message);
  }

  try {
    const browser = await openBrowser(channel);
    const versionText = browser.version();
    await browser.close();
    add('browser', true, { channel, version: versionText });
  } catch (error) {
    add('browser', false, { channel, error: String(error.message).split('\n')[0] });
  }

  const ok = checks.every((check) => check.ok);
  console.log(JSON.stringify({ runId: run.runId, ok, checks }, null, 2));
  process.exitCode = ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// forms：列出后端上已有的校审单，供只读旅程挑单
// ---------------------------------------------------------------------------
async function forms(options) {
  const run = loadRun(options);
  const user = options.user || 'SJ';
  const token = await mintToken(run.backend, run.project, user);
  const response = await request('GET', `${run.backend}/api/review/tasks`, { token, timeoutMs: 60_000 });
  if (response.status !== 200) fail(`GET /api/review/tasks → ${response.status}`);
  const list = (response.json?.tasks ?? [])
    .filter((task) => !options.status || task.status === options.status)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  if (options.json) {
    console.log(JSON.stringify(list.map((task) => ({ formId: task.formId, taskId: task.id, status: task.status, currentNode: task.currentNode, title: task.title, updatedAt: task.updatedAt })), null, 2));
    return;
  }
  console.log(`${list.length} 张单（后端 ${run.backend}，身份 ${user}${options.status ? `，状态 ${options.status}` : ''}）`);
  for (const task of list.slice(0, Number(options.limit || 40))) {
    const returned = task.returnReason || task.return_reason ? ' [退回]' : '';
    console.log(`${task.formId}  ${String(task.status).padEnd(10)} ${String(task.currentNode).padEnd(3)} ${new Date(task.updatedAt ?? 0).toISOString().slice(0, 16)}  ${task.title}${returned}`);
  }
}

// ---------------------------------------------------------------------------
// drive landing：以某个身份打开一张已有的单，只看不改
// ---------------------------------------------------------------------------
function watchPage(page, startedAt) {
  const seen = { api: [], bad: [], pageErrors: [], consoleErrors: [] };
  page.on('pageerror', (error) => seen.pageErrors.push(String(error).slice(0, 400)));
  page.on('console', (message) => {
    if (message.type() === 'error') seen.consoleErrors.push(message.text().slice(0, 300));
  });
  page.on('response', (response) => {
    let url;
    try {
      url = new URL(response.url());
    } catch {
      return;
    }
    const entry = { t: Date.now() - startedAt, method: response.request().method(), path: url.pathname, status: response.status() };
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/')) seen.api.push(entry);
    if (response.status() >= 400) seen.bad.push(entry);
  });
  return seen;
}

/** 等页面稳定：模型加载提示消失、网络空闲，再留一点余量（做法取自 scripts/online-review-acceptance.mjs） */
async function waitStable(page) {
  await page.waitForFunction(() => document.querySelectorAll('[data-testid]').length >= 3, null, { timeout: 60_000 }).catch(() => undefined);
  const loading = page.getByText(/从 gen-model 加载|正在加载|加载中/).first();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && (await loading.isVisible().catch(() => false))) {
    await page.waitForTimeout(500);
  }
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(3000);
}

async function snapshotDom(page) {
  return page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[data-testid]')).map((element) => element.getAttribute('data-testid') || '');
    return {
      title: document.title,
      testIds: Array.from(new Set(ids)).sort(),
      rows: ids.filter((id) => /^annotation-table-row-/.test(id)),
      text: (document.body?.innerText || '').replace(/\n{2,}/g, '\n'),
    };
  });
}

async function driveLanding(run, options) {
  const user = options.user;
  const formId = options.form;
  if (!formId || !user) fail('drive landing 需要 --form <FORM-…> 和 --user <SJ|JH|SH|PZ>');
  const pollMs = Number(options['poll-ms'] || 0);
  const suffix = options['open-sheet'] ? '-sheet' : options['open-ribbon'] ? `-${options['open-ribbon']}` : '';
  const evidence = nextEvidenceDir(run, `landing-${user}-${formId}${suffix}`);
  const result = {
    journey: 'landing',
    runId: run.runId,
    user,
    formId,
    openSheet: Boolean(options['open-sheet']),
    openRibbon: options['open-ribbon'] ?? null,
    badToken: Boolean(options['bad-token']),
    baseUrl: run.baseUrl,
    backend: run.backend,
    commit: run.commit,
    startedAt: new Date().toISOString(),
    checks: {},
  };
  const expectedIds = options['expect-testid'] ?? [];

  const token = await mintToken(run.baseUrl, run.project, user);
  result.before = await queryForm(run.baseUrl, formId, user, token);
  if (result.before.http !== 200 || !result.before.taskId) {
    fail(`后端上没有这张单的任务（workflow/sync query → ${JSON.stringify(result.before)}）。用 forms 列出可用的单。`);
  }

  const browser = await openBrowser(options.channel || 'chrome');
  try {
    const context = await browser.newContext({ viewport: { width: 1800, height: 1050 }, ignoreHTTPSErrors: true, locale: 'zh-CN' });
    const page = await context.newPage();
    const startedAt = Date.now();
    const seen = watchPage(page, startedAt);
    // --bad-token：把签名尾巴改坏，页面应当报「嵌入链接校验失败」而不是照常打开
    const pageToken = options['bad-token'] ? `${token.slice(0, -6)}AAAAAA` : token;
    const url = `${run.baseUrl}/review/3d-view?form_id=${encodeURIComponent(formId)}&user_token=${encodeURIComponent(pageToken)}&output_project=${encodeURIComponent(run.project)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await waitStable(page);
    await page.screenshot({ path: path.join(evidence, '01-landing.png') }).catch(() => undefined);
    result.landing = await snapshotDom(page);

    if (options['open-sheet']) {
      const toggle = page.locator('[data-testid="annotation-overlay-details-toggle"]').first();
      const visible = await toggle.isVisible().catch(() => false);
      if (visible) {
        await toggle.click({ timeout: 5000 });
        await page.waitForTimeout(3000);
        await page.screenshot({ path: path.join(evidence, '02-sheet.png') }).catch(() => undefined);
      }
      result.checks.sheetOpened = visible;
    }
    if (options['open-ribbon']) {
      // Ribbon「校审」页签下的按钮，例如 panel.resubmissionTasks（批注处理）、panel.initiateReview（发起编校审）
      const tab = page.locator('[data-ribbon-tab="review"]').first();
      if (await tab.isVisible().catch(() => false)) await tab.click({ timeout: 5000 }).catch(() => undefined);
      const button = page.locator(`[data-command="${options['open-ribbon']}"]`).first();
      const visible = await button.isVisible().catch(() => false);
      if (visible) {
        await button.click({ timeout: 5000 });
        await page.waitForTimeout(3000);
        await page.screenshot({ path: path.join(evidence, '02-panel.png') }).catch(() => undefined);
      }
      result.checks.ribbonCommandClicked = visible;
    }
    const settledAt = Date.now() - startedAt;
    const dom = await snapshotDom(page);
    result.dom = dom;

    if (pollMs > 0) {
      await page.waitForTimeout(pollMs);
      const taskPath = `/api/review/tasks/${result.before.taskId}`;
      const polls = seen.api.filter((entry) => entry.t >= settledAt && entry.method === 'GET' && entry.path === taskPath);
      result.polling = { windowMs: pollMs, taskGets: polls.map((entry) => `${Math.round(entry.t / 1000)}s:${entry.status}`) };
      if (options['expect-polls']) {
        result.checks.polls = polls.filter((entry) => entry.status === 200).length >= Number(options['expect-polls']);
      }
    }

    result.after = await queryForm(run.baseUrl, formId, user, token);
    if (!expectedIds.includes('embed-session-error')) result.checks.noSessionError = !dom.testIds.includes('embed-session-error');
    for (const id of expectedIds) result.checks[`testid:${id}`] = dom.testIds.includes(id);
    for (const text of options['expect-text'] ?? []) result.checks[`text:${text}`] = dom.text.includes(text);
    for (const text of options['reject-text'] ?? []) result.checks[`no-text:${text}`] = !dom.text.includes(text);
    if (options['expect-rows'] !== undefined) result.checks.rows = dom.rows.length === Number(options['expect-rows']);
    result.checks.no5xx = !seen.bad.some((entry) => entry.status >= 500);
    result.checks.noPageError = seen.pageErrors.length === 0;
    result.checks.backendUnchanged = JSON.stringify(result.before) === JSON.stringify(result.after);
    result.nonGetCalls = Array.from(new Set(seen.api.filter((entry) => entry.method !== 'GET' && entry.method !== 'OPTIONS').map((entry) => `${entry.method} ${entry.path} -> ${entry.status}`)));
    result.badResponses = Array.from(new Set(seen.bad.map((entry) => `${entry.method} ${entry.path} -> ${entry.status}`)));
    result.pageErrors = seen.pageErrors.slice(0, 10);
    result.consoleErrors = seen.consoleErrors.slice(0, 20);
    fs.writeFileSync(path.join(evidence, 'api.json'), `${JSON.stringify(seen.api, null, 1)}\n`);
    await context.close();
  } finally {
    await browser.close();
  }

  result.ok = Object.values(result.checks).every(Boolean);
  result.finishedAt = new Date().toISOString();
  for (const snapshot of [result.landing, result.dom]) {
    if (snapshot) snapshot.text = snapshot.text.slice(0, 8000);
  }
  fs.writeFileSync(path.join(evidence, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ ok: result.ok, checks: result.checks, rows: result.dom.rows.length, before: result.before, evidence: path.relative(REPO, evidence) }, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// drive acceptance：整条写入旅程，复用仓库里的 scripts/online-review-acceptance.mjs
// drive supplement：功能测试报告里未执行验证点的补测旅程，脚本是同目录的 supplement.mjs
// ---------------------------------------------------------------------------
async function driveAcceptance(run, which, options, journey = 'acceptance') {
  const script = journey === 'supplement' ? SUPPLEMENT : ACCEPTANCE;
  if (journey === 'acceptance' && !['tc1', 'tc2', 'resave'].includes(which)) fail('drive acceptance 后面跟 tc1、tc2 或 resave');
  if (journey === 'supplement' && !/^[a-z][a-z0-9-]*$/.test(which ?? '')) fail('drive supplement 后面跟用例名，用例见 features/ 下各功能文件');
  if (!options['allow-writes']) {
    fail(`${journey} ${which} 会在后端 ${run.backend} 上真建校审单。确认可以写再加 --allow-writes；服务器未经负责人同意不要写。`);
  }
  const evidence = nextEvidenceDir(run, `${journey}-${which}`);
  const env = {
    ...process.env,
    P3D_BASE: run.baseUrl,
    P3D_PROJECT: run.project,
    P3D_BROWSER_CHANNEL: options.channel || 'chrome',
    OUT_DIR: evidence,
  };
  const log = fs.createWriteStream(path.join(evidence, 'stdout.log'));
  const child = spawn(process.execPath, [script, which], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const created = new Map();
  const remember = (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text);
    log.write(text);
    // 脚本只碰它自己建的单：输出里出现的 task / form 编号都记下来，中途崩了也能清
    for (const match of text.matchAll(/task-[0-9a-f]{8}-[0-9a-f-]{27}/g)) created.set(match[0], { taskId: match[0] });
    for (const match of text.matchAll(/FORM-[0-9A-F]{12}/g)) created.set(match[0], { formId: match[0] });
  };
  child.stdout.on('data', remember);
  child.stderr.on('data', remember);
  const code = await new Promise((resolve) => child.on('close', resolve));
  log.end();

  // 编号没打到输出里的单也要能清：补测旅程把自己建的单记在 result.json 的 created 里（探路脚本自己建单时常常不打日志）
  try {
    const recorded = JSON.parse(fs.readFileSync(path.join(evidence, 'result.json'), 'utf8')).created ?? [];
    for (const item of recorded) {
      const key = item.taskId ?? item.formId;
      if (key && !created.has(key)) created.set(key, item.taskId ? { taskId: item.taskId } : { formId: item.formId });
    }
  } catch {
    // acceptance 旅程不写 result.json，只用输出里记到的
  }

  const fresh = loadRun({ run: run.runId });
  for (const entry of created.values()) {
    const key = entry.taskId ?? entry.formId;
    if (!fresh.created.some((item) => (item.taskId ?? item.formId) === key)) fresh.created.push({ ...entry, journey: `${journey} ${which}` });
  }
  saveRun(fresh);
  console.log(JSON.stringify({ ok: code === 0, exitCode: code, created: Array.from(created.keys()), evidence: path.relative(REPO, evidence) }, null, 2));
  process.exitCode = code === 0 ? 0 : 1;
}

async function drive(positional, options) {
  const run = loadRun(options);
  const identity = await instanceIdentity(run);
  if (identity?.runId !== run.runId) fail(`这一轮（${run.runId}）的站点不在了。先 doctor，必要时重新 launch。`);
  const [journey, which] = positional;
  if (journey === 'landing') return driveLanding(run, options);
  if (journey === 'acceptance') return driveAcceptance(run, which, options);
  if (journey === 'supplement') return driveAcceptance(run, which, options, 'supplement');
  return fail('drive 后面跟 landing、acceptance 或 supplement');
}

// ---------------------------------------------------------------------------
// cleanup：只收自己起的、自己建的；证据留着
// ---------------------------------------------------------------------------
async function cleanup(options) {
  const run = loadRun(options);
  const report = { runId: run.runId, deletedForms: [], server: null, removedDist: false };

  const tasks = run.created.filter((item) => item.taskId && !item.deleted);
  if (tasks.length && !options['keep-forms']) {
    const token = await mintToken(run.backend, run.project, 'SJ');
    for (const item of tasks) {
      const response = await request('DELETE', `${run.backend}/api/review/tasks/${encodeURIComponent(item.taskId)}`, { token });
      item.deleted = response.status === 200 && response.json?.success !== false;
      report.deletedForms.push({ taskId: item.taskId, http: response.status, ok: item.deleted, message: response.json?.message ?? response.json?.error_message ?? null });
    }
  }

  const identity = await instanceIdentity(run);
  if (identity?.runId === run.runId) {
    await request('POST', `${run.baseUrl}/__verify/shutdown?run=${encodeURIComponent(run.runId)}`, { timeoutMs: 3000 });
    const deadline = Date.now() + 5000;
    let alive = true;
    while (Date.now() < deadline && alive) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      alive = Boolean(await instanceIdentity(run));
    }
    if (alive) {
      try {
        process.kill(identity.pid);
      } catch {
        // 进程已经不在
      }
    }
    report.server = alive ? 'killed by pid after shutdown timed out' : 'stopped';
  } else {
    report.server = identity ? `port ${run.port} now belongs to another run (${identity.runId}); left alone` : 'already gone';
  }

  if (fs.existsSync(run.distDir)) {
    fs.rmSync(run.distDir, { recursive: true, force: true });
    report.removedDist = true;
  }
  run.stoppedAt = new Date().toISOString();
  saveRun(run);

  const evidenceRoot = path.join(RUNS, run.runId, 'evidence');
  report.evidence = fs.existsSync(evidenceRoot)
    ? { dir: path.relative(REPO, evidenceRoot), entries: fs.readdirSync(evidenceRoot) }
    : { dir: null, entries: [] };
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.deletedForms.every((item) => item.ok) ? 0 : 1;
}

async function status(options) {
  const run = loadRun(options);
  const identity = await instanceIdentity(run);
  const evidenceRoot = path.join(RUNS, run.runId, 'evidence');
  const evidence = fs.existsSync(evidenceRoot) ? fs.readdirSync(evidenceRoot) : [];
  console.log(JSON.stringify({ ...run, alive: identity?.runId === run.runId, evidenceDir: path.relative(REPO, evidenceRoot), evidence }, null, 2));
}

const HELP = `verify-plant3d-web

  launch  [--backend <url>] [--port <n>]      构建当前检出并起一个本机站点（默认后端 ${DEFAULT_BACKEND}）
  doctor  [--run <id>] [--channel chrome]     只读体检：实例、构建、后端、校审接口、身份、浏览器
  forms   [--user SJ] [--status approved]     列出后端上已有的校审单
  drive landing --form <FORM-…> --user <SJ|JH|SH|PZ> [--open-sheet | --open-ribbon <commandId>]
        [--expect-testid <id>]… [--expect-text <文字>]… [--reject-text <文字>]… [--expect-rows <n>]
        [--poll-ms <毫秒> --expect-polls <n>] [--bad-token]
  drive acceptance <tc1|tc2|resave> --allow-writes   整条写入旅程（会建单，cleanup 时删除）
  drive supplement <用例> --allow-writes            报告里未执行验证点的补测旅程（会建单，cleanup 时删除）
  cleanup [--run <id>] [--keep-forms]         删除本轮建的单、停掉本轮的站点、删构建产物；证据保留
  status  [--run <id>]

说明：.agents/skills/verify-plant3d-web/SKILL.md`;

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, options } = parseArgs(rest);
  if (!command || command === 'help' || command === '--help' || options.help) {
    console.log(HELP);
    return;
  }
  if (command === 'launch') return launch(options);
  if (command === 'doctor') return doctor(options);
  if (command === 'forms') return forms(options);
  if (command === 'drive') return drive(positional, options);
  if (command === 'cleanup') return cleanup(options);
  if (command === 'status') return status(options);
  return fail(`不认识的命令 ${command}\n\n${HELP}`);
}

main().catch((error) => {
  if (error instanceof VerifyError) {
    console.error(`[verify] ${error.message}`);
    process.exitCode = 2;
    return;
  }
  console.error(error);
  process.exitCode = 2;
});
