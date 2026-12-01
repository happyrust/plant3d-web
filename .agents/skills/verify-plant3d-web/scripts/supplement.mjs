#!/usr/bin/env node
/**
 * 补测旅程：《功能测试报告》里三维校审、校审增强与管间净距尚未执行的验证点。
 * 由 verify.mjs 的 `drive supplement <用例> --allow-writes` 调用，不要单独对着服务器运行。
 *
 * 每个验证点给出三种结论之一：
 *   VERIFIED      走了用户的路，并有第二个视角的读回
 *   NOT VERIFIED  走了用户的路，结果与预期不符
 *   INCONCLUSIVE  没能走到，或只靠自动化钩子、没有在模型上真实点选
 *
 * 环境变量：P3D_BASE（本轮站点）、P3D_PROJECT、P3D_BRAN、OUT_DIR、P3D_BROWSER_CHANNEL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

import { chromium } from 'playwright';

const BASE = (process.env.P3D_BASE || '').replace(/\/$/, '');
const PROJECT = process.env.P3D_PROJECT || 'AvevaMarineSample';
const BRAN = process.env.P3D_BRAN || '24381_145018';
const OUT = process.env.OUT_DIR || path.resolve('tmp/verify-plant3d-web/supplement');
const CHANNEL = (process.env.P3D_BROWSER_CHANNEL || 'chrome').trim();
const WHICH = (process.argv[2] || '').toLowerCase();
const BROWSER_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--proxy-server=direct://', '--proxy-bypass-list=*'];

const ROLES = {
  SJ: { id: 'SJ', name: 'SJ', role: 'sj' },
  JH: { id: 'JH', name: 'JH', role: 'jd' },
  SH: { id: 'SH', name: 'SH', role: 'sh' },
  PZ: { id: 'PZ', name: 'PZ', role: 'pz' },
};

const result = { case: WHICH, base: BASE, project: PROJECT, bran: BRAN, startedAt: new Date().toISOString(), backend: null, checks: [], created: [], notes: [] };
let shotNo = 0;
let browser;

function log(...args) {
  console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${args.join(' ')}`);
}

/** 记一个验证点。verdict: true → VERIFIED，false → NOT VERIFIED，字符串原样记（用于 INCONCLUSIVE）。 */
function check(id, name, verdict, detail) {
  const v = verdict === true ? 'VERIFIED' : verdict === false ? 'NOT VERIFIED' : verdict;
  result.checks.push({ id, name, verdict: v, detail });
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  log(`${v === 'VERIFIED' ? '✓' : v === 'NOT VERIFIED' ? '✗' : '?'} [${id}] ${name}: ${v}${text.slice(0, 900)}`);
}

async function api(method, p, body, bearer) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const resp = await fetch(`${BASE}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  const text = await resp.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text.slice(0, 300) };
  }
  return { status: resp.status, json };
}

async function mint(who) {
  const r = await api('POST', '/api/auth/token', { project_id: PROJECT, user_id: who.id, user_name: who.name, role: who.role });
  if (r.status !== 200 || !r.json?.data?.token) throw new Error(`auth/token ${who.id} failed: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
  return r.json.data.token;
}

/** 模拟 PMS 后端领一张空白单 */
async function embedUrlForm(sjToken) {
  const r = await api('POST', '/api/review/embed-url', { project_id: PROJECT, user_id: 'SJ', workflow_role: 'sj', token: sjToken });
  const formId = r.json?.data?.query?.form_id;
  if (r.status !== 200 || !formId) throw new Error(`embed-url failed: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
  log(`form=${formId}`);
  result.created.push({ formId });
  return formId;
}

const actorOf = (who) => ({ id: who.id, name: who.name, roles: who.role });

async function sync(formId, token, who, action, comments, nextStep) {
  const body = { form_id: formId, token, action, actor: actorOf(who), comments: comments || '' };
  if (nextStep) body.next_step = { assignee_id: nextStep.id, name: nextStep.name, roles: nextStep.role };
  return api('POST', '/api/review/workflow/sync', body);
}

function snap(r) {
  const d = r.json?.data || {};
  return {
    http: r.status,
    code: r.json?.code,
    msg: r.json?.message,
    form_status: d.form_status,
    task_status: d.task_status,
    current_node: d.current_node,
    task_id: d.task_id,
    records: Array.isArray(d.records) ? d.records.length : d.records,
    attachments: Array.isArray(d.attachments) ? d.attachments.length : d.attachments,
  };
}

const embed = (formId, token) => `${BASE}/review/3d-view?form_id=${encodeURIComponent(formId)}&user_token=${encodeURIComponent(token)}&output_project=${encodeURIComponent(PROJECT)}&automation_review=1`;

/** 每个身份一个独立 context。记录 /api/review 与 /files/ 的全部请求。 */
async function openRole(formId, token, tag, { acceptDownloads = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1050 }, ignoreHTTPSErrors: true, locale: 'zh-CN', acceptDownloads });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('plant3d_automation_review', '1');
    } catch {}
  });
  const page = await context.newPage();
  const errors = [];
  const calls = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`);
  });
  const notFound = new Set();
  page.on('response', (resp) => {
    const u = resp.url();
    if (resp.status() === 404) notFound.add(`${resp.request().method()} ${u.replace(BASE, '').split('?')[0]}`);
    if (!/\/api\/review\/|\/files\//.test(u)) return;
    const entry = { method: resp.request().method(), url: u.replace(BASE, ''), status: resp.status(), body: null, request: null };
    calls.push(entry);
    if (entry.method !== 'GET' && !/\/attachments$/.test(u)) entry.request = (resp.request().postData() || '').slice(0, 600);
    if (entry.method !== 'GET' && /\/api\/review\//.test(u)) {
      resp.text().then((t) => {
        entry.body = t.slice(0, 1200);
      }).catch(() => {});
    }
  });
  await page.goto(embed(formId, token), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  return { context, page, errors, calls, tag, notFound };
}

async function shot(page, name) {
  shotNo += 1;
  const fp = path.join(OUT, `${String(shotNo).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: fp, fullPage: false, timeout: 20_000 }).catch((e) => log(`screenshot failed ${name}: ${e.message}`));
  return path.basename(fp);
}

const bodyText = (page) => page.evaluate(() => document.body.innerText).catch(() => '');

async function waitAny(page, selectors, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const s of selectors) {
      if (await page.locator(s).first().isVisible().catch(() => false)) return s;
    }
    await page.waitForTimeout(400);
  }
  return null;
}

/** 等模型加载提示消失、网络空闲，再缓冲一下（注入草稿过早会被任务作用域切换清掉） */
async function waitStable(page, label) {
  const t0 = Date.now();
  const loading = page.getByText(/从 gen-model 加载|正在加载|加载中/).first();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (!(await loading.isVisible().catch(() => false))) break;
    await page.waitForTimeout(500);
  }
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(3000);
  log(`${label}: 页面稳定（${Math.round((Date.now() - t0) / 1000)}s）`);
}

/** 新单不会自动弹发起面板：照人的走法从 Ribbon「校审 → 发起编校审」打开 */
async function openInitiatePanel(page) {
  const panel = '[data-testid="designer-landing-workspace"]';
  const tab = page.locator('[data-ribbon-tab="review"]').first();
  await tab.waitFor({ state: 'visible', timeout: 90_000 });
  await waitStable(page, 'SJ');
  if (await page.locator(panel).first().isVisible().catch(() => false)) return panel;
  await tab.click({ timeout: 5000 }).catch(() => {});
  await page.locator('[data-command="panel.initiateReview"]').first().click({ timeout: 10_000 });
  return waitAny(page, [panel], 30_000);
}

/**
 * 用接口备一张已送审到校对节点的单。只是准备数据，不是被验证的路径；发起与送审的用户路径由 acceptance 用例覆盖。
 * components 缺省是测试管道分支；净距用例要两根管道或弯头加墙，自己传。
 */
async function prepareSubmittedForm(label, components = [{ id: BRAN, name: `BRAN ${BRAN}`, refNo: BRAN, type: 'BRAN' }]) {
  const tokens = {};
  for (const who of Object.values(ROLES)) tokens[who.id] = await mint(who);
  const formId = await embedUrlForm(tokens.SJ);
  const title = `SUPP-${Date.now()}-${label}`;
  const created = await api('POST', '/api/review/tasks', {
    title,
    description: '补测旅程准备的测试单',
    modelName: title,
    formId,
    priority: 'medium',
    components,
  }, tokens.SJ);
  const taskId = created.json?.task?.id;
  if (!taskId) throw new Error(`创建任务失败: ${created.status} ${JSON.stringify(created.json).slice(0, 300)}`);
  log(`task=${taskId}`);
  result.created.push({ taskId });
  const sent = snap(await sync(formId, tokens.SJ, ROLES.SJ, 'active', '补测送审', ROLES.JH));
  if (sent.current_node !== 'jd') throw new Error(`送审失败: ${JSON.stringify(sent)}`);
  return { formId, taskId, tokens, title };
}

/** 打开校审工作台并等模型与面板稳定 */
async function openReviewer(formId, token, tag, options) {
  const s = await openRole(formId, token, tag, options);
  const hit = await waitAny(s.page, ['[data-testid="reviewer-landing-workspace"]', '[data-testid="review-workbench-workflow-zone"]'], 90_000);
  if (!hit) throw new Error(`${tag}: 没有出现校审工作台`);
  await waitStable(s.page, tag);
  return s;
}

/**
 * 把构件包围盒里的一点投影到页面坐标。只用来决定点哪里：点击是真实的鼠标事件，命中哪个构件由应用自己的拾取决定。
 * offset 是包围盒内的相对位置，缺省取中心。
 */
async function modelPoint(page, refno, offset = [0.5, 0.5, 0.5]) {
  return page.evaluate(({ ref, off }) => {
    const compat = window.__xeokitViewer;
    const dtx = window.__dtxViewer;
    if (!compat || !dtx) return { error: 'viewer not ready' };
    const aabb = compat.scene.getAABB([ref]);
    if (!aabb) return { error: `no aabb for ${ref}` };
    const p = [0, 1, 2].map((i) => aabb[i] + (aabb[i + 3] - aabb[i]) * off[i]);
    const cam = dtx.camera;
    cam.updateMatrixWorld?.();
    const mul = (e, x, y, z, w) => [e[0] * x + e[4] * y + e[8] * z + e[12] * w, e[1] * x + e[5] * y + e[9] * z + e[13] * w, e[2] * x + e[6] * y + e[10] * z + e[14] * w, e[3] * x + e[7] * y + e[11] * z + e[15] * w];
    const eye = mul(cam.matrixWorldInverse.elements, p[0], p[1], p[2], 1);
    const clip = mul(cam.projectionMatrix.elements, eye[0], eye[1], eye[2], eye[3]);
    const canvas = dtx.canvas ?? dtx.renderer?.domElement ?? document.querySelector('canvas');
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + (clip[0] / clip[3] * 0.5 + 0.5) * rect.width;
    const y = rect.top + (1 - (clip[1] / clip[3] * 0.5 + 0.5)) * rect.height;
    return { x: Math.round(x), y: Math.round(y), world: p.map((n) => Math.round(n)), inView: clip[3] > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom };
  }, { ref: refno, off: offset });
}

/** 在构件上真实点一下（移动、按下、抬起）；ctrl 为真时按住 Ctrl 点，用来多选 */
async function clickModel(page, refno, offset, { ctrl = false } = {}) {
  const pt = await modelPoint(page, refno, offset);
  if (pt.error || !pt.inView) return { ...pt, clicked: false };
  if (ctrl) await page.keyboard.down('Control');
  await page.mouse.move(pt.x, pt.y);
  await page.waitForTimeout(400);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();
  if (ctrl) await page.keyboard.up('Control');
  await page.waitForTimeout(900);
  return { ...pt, clicked: true };
}

/** 缩小体积的截图，排查时用 */
async function shotJpeg(page, name) {
  const fp = path.join(OUT, `${name}.jpg`);
  await page.screenshot({ path: fp, type: 'jpeg', quality: 45, timeout: 20_000 }).catch((e) => log(`screenshot failed ${name}: ${e.message}`));
  return fp;
}

const closeRole = async (s) => {
  const errors = Array.from(new Set(s.errors));
  if (errors.length || s.notFound.size) result.notes.push({ tag: s.tag, pageErrors: errors.slice(0, 5), notFound: Array.from(s.notFound).slice(0, 8) });
  await s.context.close();
};

const apiCalls = (s, re, method) => s.calls.filter((c) => re.test(c.url) && (!method || c.method === method));

// ---------------------------------------------------------------------------
// 测试文件：内容是各格式的最小合法文件，避免被文件头校验拦下
// ---------------------------------------------------------------------------
function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function pngBytes(r, g, b) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8, 0);
  ihdr.writeUInt32BE(8, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 8 }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: 8 }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** 只含一个存储条目的 ZIP，文件头与真实 .xlsx 一致（PK\x03\x04） */
function zipBytes(name, content) {
  const n = Buffer.from(name);
  const data = Buffer.from(content);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

function fixture(name, bytes) {
  const dir = path.join(OUT, 'fixtures');
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, name);
  fs.writeFileSync(fp, bytes);
  return fp;
}

const MIN_PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
const MIN_DXF = '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0.0\n20\n0.0\n11\n100.0\n21\n100.0\n0\nENDSEC\n0\nEOF\n';

// ---------------------------------------------------------------------------
// 用例 attachments（2.1.5）：其余文件类型的上传，10 个文件与 50 MB 的上限
// ---------------------------------------------------------------------------
async function caseAttachments() {
  const sjToken = await mint(ROLES.SJ);
  const formId = await embedUrlForm(sjToken);
  const s = await openRole(formId, sjToken, 'SJ-attachments');
  const { page } = s;
  try {
    const panel = await openInitiatePanel(page);
    if (!panel) {
      check('A0', '设计从 Ribbon 打开发起面板', 'INCONCLUSIVE', (await bodyText(page)).slice(0, 200));
      return;
    }
    const input = page.locator('[data-testid="file-upload-input"]').first();
    const uploads = () => apiCalls(s, /\/api\/review\/attachments$/, 'POST');
    const listed = async () => Number(((await bodyText(page)).match(/已添加\s*(\d+)\s*个文件/) || [])[1] ?? 0);
    const notices = async () => (await page.locator('[data-testid="file-upload-rejection-notices"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const waitUploads = async (n) => {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline && uploads().length < n) await page.waitForTimeout(300);
      await page.waitForTimeout(800);
    };

    // 1. 其余文件类型
    const typed = [
      fixture('supplement-drawing.dwg', Buffer.concat([Buffer.from('AC1032'), Buffer.alloc(2042)])),
      fixture('supplement-drawing.dxf', MIN_DXF),
      fixture('supplement-sheet.xlsx', zipBytes('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')),
      fixture('supplement-image.png', pngBytes(200, 60, 60)),
      fixture('supplement-photo.jpg', Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')),
    ];
    await input.setInputFiles(typed);
    await waitUploads(typed.length);
    const posted = uploads().map((c) => ({ status: c.status, body: c.body }));
    // 上传是并发的，返回顺序与选择顺序无关：按附件名对照
    const sizeByName = new Map(typed.map((fp) => [path.basename(fp), fs.statSync(fp).size]));
    const readBack = [];
    for (const c of uploads()) {
      let att = null;
      try {
        const j = JSON.parse(c.body || '{}');
        att = j.attachment || j.data?.attachment || j.data || null;
      } catch {}
      if (!att?.url) continue;
      const r = await fetch(`${BASE}${att.url}`, { signal: AbortSignal.timeout(30_000) });
      const size = (await r.arrayBuffer()).byteLength;
      readBack.push({ name: att.name, http: r.status, bytes: size, expected: sizeByName.get(att.name) ?? null });
    }
    await shot(page, 'attachments-typed');
    check('A1', 'DWG、DXF、Excel、PNG、JPG 上传成功并可按地址回取（字节数与原文件一致）',
      posted.length === 5 && posted.every((p) => p.status === 200) && readBack.length === 5 && readBack.every((r) => r.http === 200 && r.bytes === r.expected),
      { post: posted.map((p) => p.status), listed: await listed(), readBack });

    // 2. 第 11 个文件
    const extra = Array.from({ length: 6 }, (_, i) => fixture(`supplement-extra-${i + 1}.csv`, `no,value\n${i + 1},${Date.now()}\n`));
    await input.setInputFiles(extra);
    await waitUploads(10);
    await page.waitForTimeout(1500);
    const afterExtra = { posts: uploads().length, listed: await listed(), notices: await notices() };
    await shot(page, 'attachments-eleventh');
    check('A2', '一张单最多 10 个文件：第 11 个被拒、没有发出上传请求，并有提示',
      afterExtra.posts === 10 && afterExtra.listed === 10 && /最大文件数量限制（10 个）.*supplement-extra-6\.csv/.test(afterExtra.notices), afterExtra);

    // 3. 移除一个，腾出位置
    const deletesBefore = apiCalls(s, /\/api\/review\/attachments\//, 'DELETE').length;
    await page.locator('[data-testid="file-upload-remove-button"]').last().click({ timeout: 10_000 });
    const delDeadline = Date.now() + 20_000;
    while (Date.now() < delDeadline && apiCalls(s, /\/api\/review\/attachments\//, 'DELETE').length === deletesBefore) await page.waitForTimeout(300);
    await page.waitForTimeout(800);
    const del = apiCalls(s, /\/api\/review\/attachments\//, 'DELETE').at(-1);
    check('A3', '移除已上传的文件：DELETE 返回 200，列表减为 9 个', del?.status === 200 && (await listed()) === 9, { delete: del ? { url: del.url, status: del.status } : null, listed: await listed() });

    // 4. 超过 50 MB
    const big = fixture('supplement-big-51mb.pdf', Buffer.concat([Buffer.from(MIN_PDF), Buffer.alloc(51 * 1024 * 1024)]));
    const postsBeforeBig = uploads().length;
    await input.setInputFiles([big]);
    await page.waitForTimeout(4000);
    const text = await bodyText(page);
    const afterBig = { newPosts: uploads().length - postsBeforeBig, listed: await listed(), notices: await notices(), sizeMessage: (text.match(/[^\n]*超过\s*50\s*MB[^\n]*/) || [null])[0] };
    await shot(page, 'attachments-oversize');
    fs.rmSync(big, { force: true });
    check('A4', '单个文件超过 50 MB：被拒、没有发出上传请求，并有提示', afterBig.newPosts === 0 && !!afterBig.sizeMessage, afterBig);
    // 超限文件会以出错条目留在列表里，不移除的话保存会被「附件尚未就绪」拦住
    await page.locator('[aria-label="移除 supplement-big-51mb.pdf"]').first().click({ timeout: 10_000 });
    await page.waitForTimeout(1000);

    // 5. 保存单据，从任务详情读回附件数
    await page.waitForFunction(() => typeof window.__plant3dInitiateReviewE2E?.addMockComponent === 'function', null, { timeout: 45_000 });
    await page.evaluate(async (ref) => {
      await window.__plant3dInitiateReviewE2E.addMockComponent(ref, `BRAN ${ref}`);
    }, BRAN);
    await page.getByPlaceholder('输入编校审数据包名称...').fill(`SUPP-${Date.now()}-attachments`);
    const submitBtn = page.locator('[data-guide="submit-btn"]').first();
    const enableDeadline = Date.now() + 30_000;
    while (Date.now() < enableDeadline && ((await submitBtn.getAttribute('disabled')) !== null || (await submitBtn.getAttribute('aria-disabled')) === 'true')) await page.waitForTimeout(400);
    await submitBtn.click({ timeout: 20_000 });
    let created = null;
    for (let i = 0; i < 60 && !created?.taskId; i += 1) {
      created = await page.evaluate(() => window.__plant3dInitiateReviewE2E?.getLastCreateResult?.() || null).catch(() => null);
      if (!created?.taskId) await page.waitForTimeout(500);
    }
    if (created?.taskId) {
      log(`task=${created.taskId}`);
      result.created.push({ taskId: created.taskId });
    }
    const q = snap(await sync(formId, sjToken, ROLES.SJ, 'query'));
    await shot(page, 'attachments-saved');
    check('A5', '保存后从流转查询接口读回：单据带 9 个附件', !!created?.taskId && q.attachments === 9, { taskId: created?.taskId ?? null, query: q });
  } finally {
    await closeRole(s);
  }
}

// ---------------------------------------------------------------------------
// 三维点选用的公共步骤
// ---------------------------------------------------------------------------
/** 测试构件 BRAN 24381_145018 上四个能被拾取命中的位置：阀门、两个弯头、一段直管 */
const SPOTS = {
  valve: ['24381_145035'],
  elbowA: ['24381_145031'],
  elbowB: ['24381_145029'],
  tube: ['24381_145018', [0.5, 0.2, 0.2]],
};
const clickSpot = (page, name) => clickModel(page, ...SPOTS[name]);

/** 测量工具启动后右侧会切到「测量」页签，要点回「校审」才能继续操作批注单 */
async function backToReviewTab(page) {
  await page.locator('.dv-default-tab').filter({ hasText: /^\s*校审\s*$/ }).last().click({ timeout: 8000 });
  await page.waitForTimeout(600);
}

/** 页面本机状态的快照。只用来观察，不写任何东西。 */
const toolState = (page) => page.evaluate(() => {
  const st = window.__viewerToolStore;
  const brief = (list) => (list ?? []).map((m) => ({ id: m.id, kind: m.kind, sourceAnnotationId: m.sourceAnnotationId ?? null }));
  return {
    mode: st?.toolMode?.value ?? null,
    text: (st?.annotations?.value ?? []).map((a) => ({ id: a.id, title: a.title, refno: a.refno ?? null })),
    rect: (st?.rectAnnotations?.value ?? []).map((a) => ({ id: a.id, title: a.title, refnos: a.refnos ?? [] })),
    cloud: (st?.cloudAnnotations?.value ?? []).map((a) => ({ id: a.id, title: a.title, refnos: a.refnos ?? [], screenshot: a.screenshot?.attachmentId ?? null })),
    measurements: [...brief(st?.xeokitDistanceMeasurements?.value), ...brief(st?.xeokitAngleMeasurements?.value), ...brief(st?.xeokitElevationPointMeasurements?.value), ...brief(st?.xeokitElevationDeltaMeasurements?.value)],
  };
});

const rowCount = (page) => page.locator('[data-testid^="annotation-table-row-"]').count();
const draftStatus = async (page) => (await page.locator('[data-testid="annotation-draft-status-bar"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
const detailCardText = async (page) => (await page.locator('[data-testid="annotation-inline-detail-card"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ');

/** 启动一个工具按钮，在模型上依次真实点选若干位置 */
async function armAndPick(page, buttonTestId, spots) {
  await page.locator(`[data-testid="${buttonTestId}"]`).first().click({ timeout: 10_000 });
  await page.waitForTimeout(500);
  const mode = await page.evaluate(() => window.__viewerToolStore?.toolMode?.value ?? null);
  const clicks = [];
  for (const name of spots) clicks.push({ spot: name, ...(await clickSpot(page, name)) });
  return { mode, clicks: clicks.map((c) => ({ spot: c.spot, x: c.x, y: c.y, clicked: c.clicked })) };
}

/** 点「确认完成」并等 POST /api/review/records */
async function confirmEvidence(page) {
  const posted = page
    .waitForResponse((r) => /\/api\/review\/records$/.test(r.url()) && r.request().method() === 'POST', { timeout: 30_000 })
    .then(async (r) => ({ status: r.status(), body: (await r.text().catch(() => '')).slice(0, 400) }))
    .catch(() => null);
  await page.getByRole('button', { name: /确认完成/ }).first().click({ timeout: 10_000 });
  const res = await posted;
  await page.waitForTimeout(1500);
  return res;
}

async function recordsByTask(taskId, token) {
  const r = await api('GET', `/api/review/records/by-task/${encodeURIComponent(taskId)}`, undefined, token);
  const records = r.json?.records ?? r.json?.data?.records ?? r.json?.data ?? [];
  const text = JSON.stringify(records);
  const n = (re) => (text.match(re) || []).length;
  return {
    http: r.status,
    count: Array.isArray(records) ? records.length : null,
    keys: Array.isArray(records) && records[0] ? Object.keys(records[0]).slice(0, 30) : [],
    nodes: Array.isArray(records) ? records.map((x) => `${x.node ?? x.workflowNode ?? x.currentNode ?? '?'}/${x.operatorId ?? x.operator_id ?? x.createdBy ?? '?'}`) : [],
    kinds: { angle: n(/"kind":"angle"/g), elevation_point: n(/"kind":"elevation_point"/g), elevation_delta: n(/"kind":"elevation_delta"/g), distance: n(/"kind":"distance"/g) },
    raw: records,
  };
}

async function selectByLabel(select, part) {
  const options = await select.locator('option').evaluateAll((els) => els.map((o) => ({ value: o.value, label: (o.textContent || '').trim() })));
  const hit = options.find((o) => o.label.includes(part));
  if (!hit) return { ok: false, options };
  await select.selectOption(hit.value);
  return { ok: true, value: hit.value, options };
}

// ---------------------------------------------------------------------------
// 用例 annotations（2.1.2）：文字批注、矩形批注，点标高 / 高差 / 角度测量证据，批注表格筛选与导出 CSV
// ---------------------------------------------------------------------------
async function caseAnnotations() {
  const { formId, taskId, tokens } = await prepareSubmittedForm('annotations');
  let textId = null;
  let rectId = null;
  let csvSame = null;
  let csvImmediate = null;
  const s = await openReviewer(formId, tokens.JH, 'JH-annotate');
  try {
    const { page } = s;
    // B1 文字批注：启动工具，在弯头上点一下
    const t = await armAndPick(page, 'reviewer-direct-launch-annotation-text', ['elbowB']);
    await page.locator('[data-testid="reviewer-direct-launch-annotation-text"]').first().click({ timeout: 10_000 });
    let st = await toolState(page);
    textId = st.text[0]?.id ?? null;
    await shot(page, 'annotations-text');
    check('B1', '文字批注：在模型上点选后生成 1 条，绑定到被点中的构件，批注表格出现 1 行',
      t.mode === 'annotation' && st.text.length === 1 && st.text[0].refno === SPOTS.elbowB[0] && (await rowCount(page)) === 1,
      { tool: t, annotation: st.text[0] ?? null, rows: await rowCount(page) });

    // B3–B5 测量证据：在批注详情里逐个启动，在模型上点选
    const evidence = [
      ['B3', '点标高', 'annotation-detail-add-elevation-point', ['valve'], 'elevation_point'],
      ['B4', '高差', 'annotation-detail-add-elevation-delta', ['valve', 'elbowA'], 'elevation_delta'],
      ['B5', '角度', 'annotation-detail-add-angle', ['valve', 'elbowA', 'tube'], 'angle'],
    ];
    const linkedCounts = [];
    for (const [id, label, testId, spots, kind] of evidence) {
      const m = await armAndPick(page, testId, spots);
      st = await toolState(page);
      const made = st.measurements.filter((x) => x.kind === kind);
      await backToReviewTab(page);
      const card = await detailCardText(page);
      const listed = Number((card.match(/测量证据\s*(\d+)/) || [])[1] ?? 0);
      linkedCounts.push({ kind, listed });
      check(id, `测量证据「${label}」：在模型上点选 ${spots.length} 个点后生成 1 条，并挂在这条批注下`,
        made.length === 1 && made[0].sourceAnnotationId === textId,
        { tool: m, measurement: made[0] ?? null, listedInCard: listed });
    }
    await shot(page, 'annotations-evidence');
    check('B6', '创建后，批注详情的「测量证据」列出全部 3 条', linkedCounts.at(-1)?.listed === 3, { afterEach: linkedCounts, card: (await detailCardText(page)).slice(0, 500) });

    // B2 矩形批注：启动工具，在另一个弯头上点一下
    const r = await armAndPick(page, 'reviewer-direct-launch-annotation-rect', ['elbowA']);
    await page.locator('[data-testid="reviewer-direct-launch-annotation-rect"]').first().click({ timeout: 10_000 });
    st = await toolState(page);
    rectId = st.rect[0]?.id ?? null;
    await shot(page, 'annotations-rect');
    check('B2', '矩形批注：在模型上点选后生成 1 条，绑定到被点中的构件，批注表格增加到 2 行',
      r.mode === 'annotation_rect' && st.rect.length === 1 && st.rect[0].refnos.includes(SPOTS.elbowA[0]) && (await rowCount(page)) === 2,
      { tool: r, annotation: st.rect[0] ?? null, rows: await rowCount(page) });

    // B7 确认，并从接口读回
    const posted = await confirmEvidence(page);
    const back = await recordsByTask(taskId, tokens.JH);
    fs.writeFileSync(path.join(OUT, 'records-by-task.json'), `${JSON.stringify(back.raw, null, 2)}\n`);
    const rawText = JSON.stringify(back.raw);
    await shot(page, 'annotations-confirmed');
    check('B7', '确认后 POST /api/review/records 返回 200；按任务读回的确认记录含这两条批注和三类测量',
      posted?.status === 200 && back.count === 1 && rawText.includes(textId) && rawText.includes(rectId) && back.kinds.angle >= 1 && back.kinds.elevation_point >= 1 && back.kinds.elevation_delta >= 1,
      { post: posted?.status ?? null, records: back.count, recordKeys: back.keys, kinds: back.kinds, hasText: rawText.includes(textId), hasRect: rawText.includes(rectId), statusBarRightAfter: await draftStatus(page) });
  } finally {
    await closeRole(s);
  }

  // B8 换一个浏览器会话重新打开：批注与测量恢复
  const s2 = await openReviewer(formId, tokens.JH, 'JH-reopen', { acceptDownloads: true });
  try {
    const { page } = s2;
    const st = await toolState(page);
    const kinds = st.measurements.map((m) => m.kind).sort();
    await shot(page, 'annotations-reopened');
    check('B8', '换浏览器会话重开：批注表格 2 行，文字、矩形批注与三条测量恢复',
      (await rowCount(page)) === 2 && st.text.length === 1 && st.rect.length === 1 && kinds.join(',') === 'angle,elevation_delta,elevation_point',
      { rows: await rowCount(page), text: st.text.length, rect: st.rect.length, measurementKinds: kinds });

    // B9 错误类型：给两条批注设成不同的类型
    const sev = [];
    for (const [id, label] of [[textId, '一般错误'], [rectId, '图面错误']]) {
      const patched = page
        .waitForResponse((r) => /\/api\/review\/annotations\/[^/]+\/severity/.test(r.url()) && r.request().method() === 'PATCH', { timeout: 15_000 })
        .then((r) => r.status())
        .catch(() => null);
      const picked = await selectByLabel(page.locator(`[data-testid="annotation-table-severity-editor-${id}"]`).first(), label);
      sev.push({ label, picked: picked.ok, patch: await patched });
      await page.waitForTimeout(800);
    }
    check('B9', '在表格里给两条批注设置错误类型：PATCH …/severity 均返回 200', sev.every((x) => x.picked && x.patch === 200), sev);
    // B11 第一次导出：刚设完错误类型就导，此时表格里已经显示新类型
    csvImmediate = await exportCsv(page, 'right-after-severity');

    // B10 筛选
    const sevFilter = page.locator('[data-testid="annotation-table-severity-filter"]').first();
    const statusFilter = page.locator('[data-testid="annotation-table-status-filter"]').first();
    const seen = {};
    const general = await selectByLabel(sevFilter, '一般错误');
    await page.waitForTimeout(600);
    seen.general = { rows: await rowCount(page), hasText: await page.locator(`[data-testid="annotation-table-row-${textId}"]`).count() };
    await selectByLabel(sevFilter, '原则错误');
    await page.waitForTimeout(600);
    seen.principle = { rows: await rowCount(page) };
    await sevFilter.selectOption({ index: 0 });
    await page.waitForTimeout(600);
    seen.all = { rows: await rowCount(page) };
    const statusOptions = await statusFilter.locator('option').evaluateAll((els) => els.map((o) => (o.textContent || '').trim()));
    await selectByLabel(statusFilter, '待处理');
    await page.waitForTimeout(600);
    seen.pending = { rows: await rowCount(page) };
    await statusFilter.selectOption({ index: statusOptions.length - 1 });
    await page.waitForTimeout(600);
    seen.lastStatus = { label: statusOptions.at(-1), rows: await rowCount(page) };
    await statusFilter.selectOption({ index: 0 });
    await page.waitForTimeout(600);
    await shot(page, 'annotations-filtered');
    check('B10', '按错误类型、处理状态筛选：行数随筛选变化，清除筛选后回到 2 行',
      general.ok && seen.general.rows === 1 && seen.general.hasText === 1 && seen.principle.rows === 0 && seen.all.rows === 2 && seen.pending.rows === 2 && (await rowCount(page)) === 2,
      { severityOptions: general.options.map((o) => o.label), statusOptions, seen });

    // B11 第二次导出：同一个会话里，筛选做完之后（距设置错误类型约 5 秒）
    csvSame = await exportCsv(page, 'same-session');
  } finally {
    await closeRole(s2);
  }

  // 第三个会话：重开后再看测量证据列表，再导出一次
  const s3 = await openReviewer(formId, tokens.JH, 'JH-reopen-2', { acceptDownloads: true });
  try {
    const { page } = s3;
    await page.locator(`[data-testid="annotation-table-comment-${textId}"]`).first().click({ timeout: 10_000 });
    await page.waitForTimeout(1200);
    const card = await detailCardText(page);
    const listed = Number((card.match(/测量证据\s*(\d+)/) || [])[1] ?? 0);
    await shot(page, 'annotations-evidence-after-reopen');
    check('B12', '确认并重开后，批注详情的「测量证据」列出全部 3 条', listed === 3, { listed, card: card.slice(0, 420) });
    const csvReopen = await exportCsv(page, 'after-reopen');
    // 导出是否忠实：文件能下载，行数和标题对，「错误标记」列与导出那一刻表格里显示的一致
    const faithful = (c) => !!c && /\.csv$/.test(c.file) && c.lines === 3 && c.hasText && c.hasRect && JSON.stringify(c.severityColumn) === JSON.stringify(c.shownInTable);
    const brief = (c) => (c ? { lines: c.lines, severityColumn: c.severityColumn, shownInTable: c.shownInTable } : null);
    check('B11', '导出 CSV：下载到文件，表头加 2 行数据，含两条批注的标题，「错误标记」列与导出那一刻表格里显示的一致（共导出三次）',
      faithful(csvImmediate) && faithful(csvSame) && faithful(csvReopen),
      { file: csvReopen?.file ?? null, header: csvReopen?.header ?? null, rightAfterSeverity: brief(csvImmediate), sameSessionLater: brief(csvSame), afterReopen: brief(csvReopen) });
    // 设置的错误类型是否留得住
    const kept = (c) => !!c && c.shownInTable.includes('一般错误') && c.shownInTable.includes('图面错误');
    check('B13', '设置错误类型后，表格里显示的类型在同一个会话里保持不变，重开后也一致',
      kept(csvImmediate) && kept(csvSame) && kept(csvReopen),
      { rightAfterSetting: csvImmediate?.shownInTable ?? null, aFewSecondsLater: csvSame?.shownInTable ?? null, afterReopen: csvReopen?.shownInTable ?? null });
  } finally {
    await closeRole(s3);
  }
}

/** 点「导出 CSV」并把下载到的文件存进证据目录 */
async function exportCsv(page, tag) {
  // 导出那一刻表格里各行显示的错误类型，用来和 CSV 对照
  const shownInTable = await page.locator('[data-testid^="annotation-table-severity-editor-"], [data-testid^="annotation-table-severity-pill-"]').evaluateAll((els) => els.map((e) => (e.tagName === 'SELECT' ? (e.options[e.selectedIndex]?.textContent || '') : (e.textContent || '')).replace(/[×△○\s]/g, '')));
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }).catch(() => null),
    page.locator('[data-testid="annotation-table-export"]').first().click({ timeout: 10_000 }),
  ]);
  if (!download) return null;
  const name = download.suggestedFilename();
  const fp = path.join(OUT, `${tag}-${name}`);
  await download.saveAs(fp);
  const lines = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  return {
    file: name,
    lines: lines.length,
    header: lines[0]?.slice(0, 200),
    severityColumn: lines.slice(1).map((l) => l.split(',')[1]),
    shownInTable,
    hasText: lines.some((l) => l.includes('批注 1')),
    hasRect: lines.some((l) => l.includes('矩形批注 1')),
    hasSeverity: lines.some((l) => l.includes('一般错误')) && lines.some((l) => l.includes('图面错误')),
  };
}

// ---------------------------------------------------------------------------
// 用例 comments（2.1.3）：评论回复，确认记录按单清空
// ---------------------------------------------------------------------------
async function caseComments() {
  const { formId, taskId, tokens } = await prepareSubmittedForm('comments');
  const s = await openReviewer(formId, tokens.JH, 'JH-comments');
  try {
    const { page } = s;
    page.on('dialog', (d) => {
      result.notes.push({ dialog: d.message().slice(0, 120) });
      d.accept().catch(() => {});
    });
    // 准备：真实点选建一条文字批注并确认
    await armAndPick(page, 'reviewer-direct-launch-annotation-text', ['elbowB']);
    await page.locator('[data-testid="reviewer-direct-launch-annotation-text"]').first().click({ timeout: 10_000 });
    const annotationId = (await toolState(page)).text[0]?.id ?? null;
    const posted = await confirmEvidence(page);
    if (!annotationId || posted?.status !== 200) {
      check('C0', '准备：建一条文字批注并确认', 'INCONCLUSIVE', { annotationId, post: posted });
      return;
    }
    const timeline = page.locator('[data-testid="review-comments-timeline"]').first();
    if (!(await timeline.isVisible().catch(() => false))) {
      await page.locator(`[data-testid="annotation-table-comment-${annotationId}"]`).first().click({ timeout: 10_000 });
      await timeline.waitFor({ state: 'visible', timeout: 15_000 });
    }
    const composer = timeline.locator('textarea').first();
    const send = async (textValue) => {
      const resp = page
        .waitForResponse((r) => /\/api\/review\/comments$/.test(r.url()) && r.request().method() === 'POST', { timeout: 20_000 })
        .then(async (r) => ({ status: r.status(), request: (r.request().postData() || '').slice(0, 400) }))
        .catch(() => null);
      await composer.fill(textValue);
      await timeline.getByRole('button', { name: /发表|发送/ }).first().click({ timeout: 10_000 });
      const out = await resp;
      await page.waitForTimeout(1200);
      return out;
    };
    const first = await send('补测评论：请设计核对弯头位置。');
    // C1 回复：点「回复」再发送
    await timeline.getByRole('button', { name: '回复', exact: true }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(500);
    const replyBanner = ((await timeline.innerText().catch(() => '')).match(/回复\s*[^\n:：]{1,20}[:：]/) || [null])[0];
    const second = await send('补测回复：已核对，位置无误。');
    const shownNow = /回复\s*JH\s*[:：]\s*"补测评论/.test((await timeline.innerText().catch(() => '')).replace(/\s+/g, ' '));
    await shot(page, 'comments-reply');
    const unwrap = (v) => String(v ?? '').replace(/^String\("(.*)"\)$/, '$1');
    const listed = await api('GET', `/api/review/comments/by-annotation/${encodeURIComponent(annotationId)}?form_id=${encodeURIComponent(formId)}&task_id=${encodeURIComponent(taskId)}&annotation_type=text`, undefined, tokens.JH);
    const comments = listed.json?.comments ?? listed.json?.data?.comments ?? listed.json?.data ?? [];
    const reply = Array.isArray(comments) ? comments.find((c) => (c.content || '').includes('补测回复')) : null;
    const parent = Array.isArray(comments) ? comments.find((c) => (c.content || '').includes('补测评论')) : null;
    check('C1', '评论回复：点「回复」后发送，请求带被回复评论的编号，接口读回的回复指向那条评论，页面当时显示回复关系',
      first?.status === 200 && second?.status === 200 && /"replyToId":"comment-/.test(second?.request ?? '') && !!reply && !!parent && unwrap(reply.replyToId ?? reply.reply_to_id) === unwrap(parent.id) && shownNow,
      { posts: [first?.status ?? null, second?.status ?? null], replyBanner, shownNow, listHttp: listed.status, comments: Array.isArray(comments) ? comments.length : null, replyToId: reply ? (reply.replyToId ?? reply.reply_to_id ?? null) : null, parentIdAsListed: parent?.id ?? null });
  } finally {
    await closeRole(s);
  }

  // 换一个浏览器会话：评论从接口重新加载后的回复关系、编辑、删除，然后清空确认记录
  const s2 = await openReviewer(formId, tokens.JH, 'JH-comments-reopen');
  try {
    const { page } = s2;
    const s = s2;
    page.on('dialog', (d) => {
      result.notes.push({ dialog: d.message().slice(0, 120) });
      d.accept().catch(() => {});
    });
    const annotationId = await page.locator('[data-testid^="annotation-table-row-"]').first().getAttribute('data-testid').then((v) => (v || '').replace('annotation-table-row-', ''));
    await page.locator(`[data-testid="annotation-table-comment-${annotationId}"]`).first().click({ timeout: 10_000 });
    const timeline = page.locator('[data-testid="review-comments-timeline"]').first();
    await timeline.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(2500);
    const reloaded = (await timeline.innerText().catch(() => '')).replace(/\s+/g, ' ');
    await shot(page, 'comments-reopened');
    check('C3', '重新打开后，回复仍显示它回复的是哪一条评论',
      reloaded.includes('补测回复') && /回复\s*JH\s*[:：]\s*"补测评论/.test(reloaded),
      { bothCommentsShown: reloaded.includes('补测评论') && reloaded.includes('补测回复'), replyReferenceShown: /回复\s*JH\s*[:：]/.test(reloaded), timeline: reloaded.slice(0, 400) });

    // C4 编辑第一条评论
    const itemCalls = (method) => s.calls.filter((c) => c.method === method && /\/api\/review\/comments\/item\//.test(c.url));
    await timeline.getByRole('button', { name: '编辑', exact: true }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(500);
    const editIndex = await timeline.locator('textarea').evaluateAll((els) => els.findIndex((e) => (e.value || '').includes('补测评论')));
    const editBox = timeline.locator('textarea').nth(Math.max(editIndex, 0));
    await editBox.fill('补测评论（已改）：请设计核对弯头位置和标高。');
    await timeline.getByRole('button', { name: '保存', exact: true }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(2500);
    const patch = itemCalls('PATCH').at(-1) ?? null;
    const afterEdit = (await timeline.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const reread = await api('GET', `/api/review/comments/by-annotation/${encodeURIComponent(annotationId)}?form_id=${encodeURIComponent(formId)}&task_id=${encodeURIComponent(taskId)}&annotation_type=text`, undefined, tokens.JH);
    const stored = (reread.json?.comments ?? []).map((c) => c.content);
    check('C4', '重新打开后编辑评论：PATCH 返回 200，接口读回和页面都是新内容',
      patch?.status === 200 && stored.some((c) => (c || '').includes('补测评论（已改）')) && afterEdit.includes('补测评论（已改）'),
      { editBoxIndex: editIndex, patch: patch ? { url: decodeURIComponent(patch.url), status: patch.status, request: patch.request, body: (patch.body || '').slice(0, 200) } : null, storedAfterPatch: stored, shownOnPage: afterEdit.includes('补测评论（已改）'), editedMark: afterEdit.includes('已编辑') });
    // 页面每 15 秒轮询一次：再等一会儿，记下新内容什么时候出现
    let shownAfter = null;
    for (let i = 0; i < 12 && shownAfter === null; i += 1) {
      if ((await timeline.innerText().catch(() => '')).includes('补测评论（已改）')) shownAfter = 2.5 + i * 2;
      else await page.waitForTimeout(2000);
    }
    result.notes.push({ editedCommentShownAfterSeconds: shownAfter });

    // C5 删除回复
    await timeline.getByRole('button', { name: '删除', exact: true }).last().click({ timeout: 10_000 });
    await page.waitForTimeout(2500);
    const del0 = itemCalls('DELETE').at(-1) ?? null;
    const afterDelete = (await timeline.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const left = await api('GET', `/api/review/comments/by-annotation/${encodeURIComponent(annotationId)}?form_id=${encodeURIComponent(formId)}&task_id=${encodeURIComponent(taskId)}&annotation_type=text`, undefined, tokens.JH);
    const leftList = left.json?.comments ?? [];
    await shot(page, 'comments-edited-deleted');
    check('C5', '重新打开后删除评论：DELETE 返回 200，该条从页面和接口读回中消失', del0?.status === 200 && !afterDelete.includes('补测回复') && leftList.length === 1,
      { delete: del0 ? { url: decodeURIComponent(del0.url), status: del0.status, body: (del0.body || '').slice(0, 200) } : null, stillShown: afterDelete.includes('补测回复'), remaining: leftList.length });

    // C2 按单清空确认记录
    const before = await recordsByTask(taskId, tokens.JH);
    const clearBtn = page.getByRole('button', { name: /清空/ }).filter({ hasNotText: '全部' }).first();
    if (!(await clearBtn.isVisible().catch(() => false))) {
      await page.getByText('审核档案', { exact: false }).first().click({ timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(800);
    }
    const deletesBefore = s.calls.filter((c) => c.method === 'DELETE' && /\/api\/review\/records/.test(c.url)).length;
    await clearBtn.click({ timeout: 10_000 });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && s.calls.filter((c) => c.method === 'DELETE' && /\/api\/review\/records/.test(c.url)).length === deletesBefore) await page.waitForTimeout(300);
    await page.waitForTimeout(1500);
    const del = s.calls.filter((c) => c.method === 'DELETE' && /\/api\/review\/records/.test(c.url)).at(-1) ?? null;
    const after = await recordsByTask(taskId, tokens.JH);
    const pageText = await bodyText(page);
    await shot(page, 'comments-records-cleared');
    check('C2', '审核档案里点「清空」并确认：DELETE 返回 200，按任务读回的确认记录从 1 条变为 0 条',
      before.count === 1 && del?.status === 200 && after.count === 0,
      { before: before.count, delete: del ? { url: del.url, status: del.status } : null, after: after.count, toast: (pageText.match(/已清空[^\n]{0,40}/) || [null])[0], batches: (pageText.match(/(\d+)\s*批次/) || [null])[0] });
  } finally {
    await closeRole(s2);
  }
}

// ---------------------------------------------------------------------------
// 用例 approver（2.6.4）：批准节点的确认
// ---------------------------------------------------------------------------
async function caseApprover() {
  const { formId, taskId, tokens } = await prepareSubmittedForm('approver');
  const jh = snap(await sync(formId, tokens.JH, ROLES.JH, 'agree', '补测：校对同意', ROLES.SH));
  const sh = snap(await sync(formId, tokens.SH, ROLES.SH, 'agree', '补测：审核同意', ROLES.PZ));
  if (sh.current_node !== 'pz') {
    check('D0', '准备：用接口把单据推进到批准节点', 'INCONCLUSIVE', { jh, sh });
    return;
  }
  const s = await openReviewer(formId, tokens.PZ, 'PZ-confirm');
  try {
    const { page } = s;
    const t = await armAndPick(page, 'reviewer-direct-launch-annotation-text', ['elbowB']);
    await page.locator('[data-testid="reviewer-direct-launch-annotation-text"]').first().click({ timeout: 10_000 });
    const st = await toolState(page);
    const posted = await confirmEvidence(page);
    const back = await recordsByTask(taskId, tokens.PZ);
    const rec = Array.isArray(back.raw) ? back.raw.find((r) => JSON.stringify(r).includes(st.text[0]?.id ?? '###')) : null;
    await shot(page, 'approver-confirmed');
    check('D1', '批准人员在批准节点建一条批注并确认：POST /api/review/records 返回 200，读回的确认记录所在节点为 pz、操作人为 PZ',
      st.text.length === 1 && posted?.status === 200 && rec?.currentNode === 'pz' && rec?.operatorId === 'PZ',
      { tool: t.mode, annotation: st.text[0] ?? null, post: posted?.status ?? null, record: rec ? { currentNode: rec.currentNode, operatorId: rec.operatorId, recordRevision: rec.recordRevision } : null });
    await page.waitForTimeout(6000);
    const bar = await draftStatus(page);
    await shot(page, 'approver-status-after-confirm');
    check('D2', '确认成功 6 秒后，状态条显示已确认，不再提示「有未确认修改」「未落库」', /已确认到修订/.test(bar) && !/有未确认修改|未落库/.test(bar), { statusBar: bar });
  } finally {
    await closeRole(s);
  }
  const s2 = await openReviewer(formId, tokens.PZ, 'PZ-reopen');
  try {
    const bar = await draftStatus(s2.page);
    await shot(s2.page, 'approver-reopened');
    check('D3', '批准人员换浏览器会话重开：批注还在，状态条不提示「有未确认修改」', (await rowCount(s2.page)) === 1 && !/有未确认修改/.test(bar), { rows: await rowCount(s2.page), statusBar: bar });
  } finally {
    await closeRole(s2);
  }
}

// ---------------------------------------------------------------------------
// 用例 softdelete（2.1.6）：软删接口 POST /api/review/delete
// ---------------------------------------------------------------------------
async function caseSoftDelete() {
  const { formId, tokens, title } = await prepareSubmittedForm('softdelete');
  const before = snap(await sync(formId, tokens.SJ, ROLES.SJ, 'query'));
  const bad = await api('POST', '/api/review/delete', { form_ids: [formId], operator_id: 'SJ', token: `${tokens.SJ}x` });
  const del = await api('POST', '/api/review/delete', { form_ids: [formId], operator_id: 'SJ', token: tokens.SJ });
  const after = await sync(formId, tokens.SJ, ROLES.SJ, 'query');
  const list = await api('GET', `/api/review/tasks?form_id=${encodeURIComponent(formId)}`, undefined, tokens.SJ);
  const tasks = list.json?.tasks ?? list.json?.data ?? [];
  check('E1', '软删接口：带错误令牌被拒；带正确令牌返回成功，流转查询显示单据状态为 deleted，任务列表里查不到这张单',
    bad.status === 401 && del.status === 200 && del.json?.results?.[0]?.success === true && after.json?.data?.form_status === 'deleted' && Array.isArray(tasks) && tasks.length === 0,
    { before: { form_status: before.form_status, current_node: before.current_node }, badToken: bad.status, delete: { http: del.status, code: del.json?.code, results: del.json?.results }, after: { http: after.status, form_exists: after.json?.data?.form_exists, form_status: after.json?.data?.form_status, task_status: after.json?.data?.task_status }, tasksListed: Array.isArray(tasks) ? tasks.length : null });

  const s = await openRole(formId, tokens.JH, 'JH-deleted');
  try {
    const { page } = s;
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(8000);
    const text = (await bodyText(page)).replace(/\s+/g, ' ');
    const testids = await page.evaluate(() => ['reviewer-landing-workspace', 'designer-landing-workspace', 'embed-session-error', 'annotation-table-view'].filter((id) => document.querySelector(`[data-testid="${id}"]`)));
    await shot(page, 'softdelete-landing');
    check('E2', '软删后用校对身份打开嵌入页：页面不再展示这张单的内容', !text.includes(title),
      { titleShown: text.includes(title), testids, hint: (text.match(/[^。 ]{0,24}(已删除|不存在|无效|失败|未找到)[^。 ]{0,24}/) || [null])[0] });
  } finally {
    await closeRole(s);
  }
}

// ---------------------------------------------------------------------------
// 用例 cloud（2.6.1、2.6.2）：云线重拍、自动截图失败后的提示与补拍、历史未绑定批注的提示
// ---------------------------------------------------------------------------
const cloudHint = async (page) => (await page.locator('[data-testid="annotation-cloud-hint"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120);
const screenshotPosts = (s) => apiCalls(s, /\/api\/review\/attachments$/, 'POST');

/** 照人的走法画一条云线：关联元素（点选、Enter）→ 选锚点 → 拖拽画轮廓 */
async function drawCloud(page, targets, anchor) {
  const steps = {};
  if ((await page.evaluate(() => window.__viewerToolStore?.toolMode?.value)) !== 'annotation_cloud') {
    await page.locator('[data-testid="reviewer-direct-launch-annotation-cloud"]').first().click({ timeout: 10_000 });
    await page.waitForTimeout(600);
  }
  await page.locator('[data-testid="annotation-cloud-target-clear"]').first().click({ timeout: 2000 }).catch(() => {});
  await page.locator('[data-testid="annotation-cloud-target-pick"]').first().click({ timeout: 10_000 });
  await page.waitForTimeout(500);
  for (const name of targets) await clickSpot(page, name);
  steps.picking = await cloudHint(page);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  steps.targets = await cloudHint(page);
  await clickSpot(page, anchor);
  steps.anchor = await cloudHint(page);
  const pt = await modelPoint(page, ...SPOTS[anchor]);
  await page.mouse.move(pt.x - 60, pt.y - 55);
  await page.mouse.down();
  await page.mouse.move(pt.x, pt.y, { steps: 6 });
  await page.mouse.move(pt.x + 70, pt.y + 60, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  steps.created = await cloudHint(page);
  return steps;
}

async function openDetailOf(page, id) {
  const expanded = page.locator(`[data-testid="annotation-table-expanded-${id}"]`).first();
  if (!(await expanded.isVisible().catch(() => false))) {
    await page.locator(`[data-testid="annotation-table-comment-${id}"]`).first().click({ timeout: 10_000 });
    await expanded.waitFor({ state: 'visible', timeout: 15_000 });
  }
  return expanded;
}

async function caseCloud() {
  const { formId, tokens } = await prepareSubmittedForm('cloud');
  let legacyId = null;
  const s = await openReviewer(formId, tokens.JH, 'JH-cloud');
  try {
    const { page } = s;
    // 已有截图时点「重拍」会弹「该批注已有截图，是否重新拍摄并替换？」；不接受的话什么都不会发生
    page.on('dialog', (d) => {
      result.notes.push({ dialog: d.message().slice(0, 120) });
      d.accept().catch(() => {});
    });
    // F1 画第一条云线（报告里已通过的路径，这里是后面几步的前提）
    const steps1 = await drawCloud(page, ['valve', 'tube'], 'valve');
    const deadline1 = Date.now() + 20_000;
    while (Date.now() < deadline1 && screenshotPosts(s).length < 1) await page.waitForTimeout(300);
    await page.waitForTimeout(1500);
    let st = await toolState(page);
    const c1 = st.cloud[0] ?? null;
    await shot(page, 'cloud-created');
    check('F1', '云线：关联 2 个元素、选锚点、拖拽画轮廓后生成 1 条，自动截图上传返回 200 并挂到这条批注上',
      st.cloud.length === 1 && c1.refnos.length === 2 && screenshotPosts(s)[0]?.status === 200 && !!c1.screenshot,
      { steps: steps1, cloud: c1, upload: screenshotPosts(s)[0]?.status ?? null });
    if (!c1) return;

    // F2 重拍：只换截图，不动绑定
    await page.locator('[data-testid="reviewer-direct-launch-annotation-cloud"]').first().click({ timeout: 10_000 }).catch(() => {});
    const card1 = await openDetailOf(page, c1.id);
    const postsBefore = screenshotPosts(s).length;
    await card1.locator('[aria-label="重拍"], [data-testid="annotation-detail-screenshot-capture"]').first().click({ timeout: 10_000 });
    const deadline2 = Date.now() + 20_000;
    while (Date.now() < deadline2 && screenshotPosts(s).length === postsBefore) await page.waitForTimeout(300);
    await page.waitForTimeout(2000);
    st = await toolState(page);
    const c1b = st.cloud.find((c) => c.id === c1.id);
    await shot(page, 'cloud-retaken');
    check('F2', '重拍：再次上传返回 200，截图换成新的附件，关联元素不变',
      screenshotPosts(s).length === postsBefore + 1 && screenshotPosts(s).at(-1)?.status === 200 && !!c1b?.screenshot && c1b.screenshot !== c1.screenshot && JSON.stringify(c1b.refnos) === JSON.stringify(c1.refnos),
      { before: c1.screenshot, after: c1b?.screenshot ?? null, upload: screenshotPosts(s).at(-1)?.status ?? null, refnos: c1b?.refnos ?? null });

    // F3 自动截图失败：拦掉上传请求再画一条
    await page.route('**/api/review/attachments', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
    const steps2 = await drawCloud(page, ['elbowA', 'elbowB'], 'elbowA');
    let toast = null;
    for (let i = 0; i < 20 && !toast; i += 1) {
      toast = ((await bodyText(page)).match(/云线已创建，但自动截图失败[^\n]{0,20}/) || [null])[0];
      if (!toast) await page.waitForTimeout(300);
    }
    await page.unroute('**/api/review/attachments');
    st = await toolState(page);
    const c2 = st.cloud.find((c) => c.id !== c1.id) ?? null;
    await shot(page, 'cloud-screenshot-failed');
    check('F3', '自动截图上传失败时：提示「云线已创建，但自动截图失败」，云线仍然建成、没有截图',
      !!toast && st.cloud.length === 2 && !!c2 && !c2.screenshot, { steps: steps2, toast, cloud: c2 });

    // F4 失败后补拍
    if (c2) {
      await page.locator('[data-testid="reviewer-direct-launch-annotation-cloud"]').first().click({ timeout: 10_000 }).catch(() => {});
      const card2 = await openDetailOf(page, c2.id);
      const n = screenshotPosts(s).length;
      await card2.locator('[data-testid="annotation-detail-screenshot-capture"], [aria-label="重拍"]').first().click({ timeout: 10_000 });
      const deadline4 = Date.now() + 20_000;
      while (Date.now() < deadline4 && screenshotPosts(s).length === n) await page.waitForTimeout(300);
      await page.waitForTimeout(2000);
      st = await toolState(page);
      const c2b = st.cloud.find((c) => c.id === c2.id);
      check('F4', '截图失败的云线可以在批注详情里补拍：上传返回 200，截图挂上', screenshotPosts(s).at(-1)?.status === 200 && !!c2b?.screenshot, { upload: screenshotPosts(s).at(-1)?.status ?? null, screenshot: c2b?.screenshot ?? null });
    }

    // F5 准备：造一条没有关联元素的历史云线（现在的界面必须先关联元素才能画，只能直接写进本机草稿），然后确认
    legacyId = await page.evaluate(() => {
      const id = `cloud-legacy-${Date.now()}`;
      window.__viewerToolStore.addCloudAnnotation({ id, objectIds: [], refnos: [], anchorWorldPos: [0, 0, 0], visible: true, title: '历史云线（无关联元素）', description: '', createdAt: Date.now() });
      return id;
    });
    await page.waitForTimeout(1000);
    const posted = await confirmEvidence(page);
    result.notes.push({ legacyCloud: legacyId, confirm: posted?.status ?? null });
  } finally {
    await closeRole(s);
  }

  // F5 驳回后设计人员打开：无关联元素的历史批注只提示、不猜目标
  const back = snap(await sync(formId, tokens.JH, ROLES.JH, 'return', '补测：驳回以便设计查看批注', ROLES.SJ));
  const s2 = await openRole(formId, tokens.SJ, 'SJ-legacy');
  try {
    const { page } = s2;
    await waitAny(page, ['[data-testid="annotation-table-view"]', '[data-testid="annotation-overlay-details-toggle"]', '[data-testid="designer-landing-workspace"]'], 90_000);
    await waitStable(page, 'SJ');
    const table = page.locator('[data-testid="annotation-table-view"]').first();
    for (let i = 0; i < 20 && !(await table.isVisible().catch(() => false)); i += 1) {
      await page.locator('[data-testid="annotation-overlay-details-toggle"]').first().click({ timeout: 3000 }).catch(() => {});
      await page.locator('[data-ribbon-tab="review"]').first().click({ timeout: 2000 }).catch(() => {});
      await page.locator('[data-command="panel.resubmissionTasks"]').first().click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(1500);
    }
    if (!legacyId || !(await table.isVisible().catch(() => false))) {
      check('F5', '设计人员查看没有关联元素的历史批注', 'INCONCLUSIVE', { returned: back, legacyId, tableVisible: await table.isVisible().catch(() => false), text: (await bodyText(page)).replace(/\s+/g, ' ').slice(0, 300) });
      return;
    }
    const card = await openDetailOf(page, legacyId);
    const text = (await card.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const selBefore = await page.evaluate(() => Array.from(window.__xeokitViewer?.scene?.selectedObjectIds ?? []));
    await card.locator('[data-testid="annotation-detail-locate"]').first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const selAfter = await page.evaluate(() => Array.from(window.__xeokitViewer?.scene?.selectedObjectIds ?? []));
    await shot(page, 'cloud-legacy-unbound');
    check('F5', '设计人员查看没有关联元素的历史批注：详情显示「历史批注未关联元素」，没有添加元素的入口，点「定位」不会选中任何构件',
      text.includes('历史批注未关联元素') && (await card.locator('[data-testid="annotation-cloud-add-members"]').count()) === 0 && selAfter.length === selBefore.length,
      { returned: back.current_node, message: (text.match(/历史批注未关联元素|尚未关联元素[^ ]{0,20}/) || [null])[0], addMembersButton: await card.locator('[data-testid="annotation-cloud-add-members"]').count(), selectedBefore: selBefore.length, selectedAfter: selAfter.length });
  } finally {
    await closeRole(s2);
  }
}

// ---------------------------------------------------------------------------
// 用例 bindinglost（2.6.1）：云线关联的元素在模型里找不到时的提示，点「定位」不误选
// ---------------------------------------------------------------------------
async function caseBindingLost() {
  // 模型里没有的两个编号，用来代替「上一轮还在、这一轮已经不在模型里」的元素
  const GHOSTS = ['24381_999998', '24381_999999'];
  const { formId, tokens } = await prepareSubmittedForm('bindinglost');
  let realId = null;
  let lostId = null;
  let realRefnos = [];
  const s = await openReviewer(formId, tokens.JH, 'JH-binding');
  try {
    const { page } = s;
    // 准备：照人的走法画一条云线作对照；再由脚本复制它，把关联的元素换成模型里没有的编号。
    // 界面只能关联模型里有的元素，这一条造不出来；被验证的是重开后查看它时的显示。
    await drawCloud(page, ['valve', 'tube'], 'valve');
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && screenshotPosts(s).length < 1) await page.waitForTimeout(300);
    await page.waitForTimeout(1500);
    const real = (await toolState(page)).cloud[0] ?? null;
    realId = real?.id ?? null;
    realRefnos = real?.refnos ?? [];
    lostId = await page.evaluate(({ realId, GHOSTS }) => {
      const store = window.__viewerToolStore;
      const base = store.cloudAnnotations.value.find((c) => c.id === realId);
      if (!base || (base.refnos ?? []).length < 2) return null;
      let json = JSON.stringify({ ...base, screenshot: undefined, comments: undefined });
      base.refnos.forEach((refno, i) => {
        json = json.split(refno).join(GHOSTS[i]).split(refno.replace('_', '/')).join(GHOSTS[i].replace('_', '/'));
      });
      const copy = JSON.parse(json);
      copy.id = `cloud-lost-${Date.now()}`;
      copy.title = '关联元素已不在模型里的云线';
      copy.createdAt = Date.now();
      store.addCloudAnnotation(copy);
      return copy.id;
    }, { realId, GHOSTS });
    await page.waitForTimeout(800);
    const posted = await confirmEvidence(page);
    result.notes.push({ realCloud: realId, lostCloud: lostId, confirm: posted?.status ?? null });
    if (!realId || !lostId || posted?.status !== 200) {
      check('M1', '关联的元素在模型里找不到时给出提示', 'INCONCLUSIVE', { reason: '没能备出两条云线并确认', realId, lostId, confirm: posted?.status ?? null });
      return;
    }
  } finally {
    await closeRole(s);
  }

  // 换一个浏览器会话重新打开
  const s2 = await openReviewer(formId, tokens.JH, 'JH-binding-reopen');
  try {
    const { page } = s2;
    const selection = () => page.evaluate(() => Array.from(window.__xeokitViewer?.scene?.selectedObjectIds ?? []).sort());
    const camera = () => page.evaluate(() => window.__dtxViewer.camera.position.toArray().map((n) => Math.round(n * 1000) / 1000));
    const badge = async (id) => {
      const el = page.locator(`[data-testid="annotation-table-binding-badge-${id}"]`).first();
      if (!(await el.count())) return null;
      return { label: ((await el.textContent().catch(() => '')) || '').trim(), title: await el.getAttribute('title').catch(() => null) };
    };
    const cardText = async (card) => ((await card.innerText().catch(() => '')) || '').replace(/\s+/g, ' ');

    // M1、M2 关联失效的那一条：展开详情，点「定位到模型」
    const lostCard = await openDetailOf(page, lostId);
    await page.waitForTimeout(1200);
    const textBefore = await cardText(lostCard);
    const selBefore = await selection();
    const camBefore = await camera();
    await lostCard.locator('[data-testid="annotation-detail-locate"]').first().click({ timeout: 8000 });
    const until = Date.now() + 20_000;
    let textAfter = await cardText(lostCard);
    while (Date.now() < until && !/元素不存在/.test(textAfter)) {
      await page.waitForTimeout(500);
      textAfter = await cardText(lostCard);
    }
    await page.waitForTimeout(1500);
    const selAfter = await selection();
    const camAfter = await camera();
    const lostBadge = await badge(lostId);
    await shot(page, 'binding-lost');
    check('M1', '关联失效的提示：云线关联的 2 个元素在模型里找不到。重开后展开详情点「定位到模型」，关联元素标出「元素不存在」，标题旁写明可用 0 个；批注表格这一行出现「绑定构件已缺失」，说明是模型中未找到该构件',
      /元素不存在/.test(textAfter) && /可用 0\/\d/.test(textAfter) && GHOSTS.every((g) => textAfter.includes(g)) && lostBadge?.label === '绑定构件已缺失' && /模型中未找到该构件/.test(lostBadge?.title ?? ''),
      { before: (textBefore.match(/关联元素[^拍]{0,120}/) || [''])[0], after: (textAfter.match(/关联元素[^拍]{0,160}/) || [''])[0], badge: lostBadge });
    check('M2', '不误定位：点「定位到模型」前后，选中的构件和相机位置都没有变',
      selAfter.join('|') === selBefore.join('|') && camAfter.join(',') === camBefore.join(','),
      { selectedBefore: selBefore.length, selectedAfter: selAfter.length, sameSelection: selAfter.join('|') === selBefore.join('|'), cameraBefore: camBefore, cameraAfter: camAfter });

    // M3 对照：关联正常的那一条，点「定位到模型」会选中它关联的元素，表格没有失效角标
    const realCard = await openDetailOf(page, realId);
    await realCard.locator('[data-testid="annotation-detail-locate"]').first().click({ timeout: 8000 });
    await page.waitForTimeout(4000);
    const selReal = await selection();
    const realText = await cardText(realCard);
    const realBadge = await badge(realId);
    await shot(page, 'binding-ok');
    check('M3', '对照：关联正常的云线点「定位到模型」，选中的构件换成它关联的元素，详情里没有「元素不存在」，表格这一行没有失效角标',
      realRefnos.length === 2 && realRefnos.every((r) => selReal.includes(r)) && !/元素不存在/.test(realText) && realBadge === null,
      { bound: realRefnos, selectedIncludesBound: realRefnos.map((r) => selReal.includes(r)), selectedCount: selReal.length, badge: realBadge });
  } finally {
    await closeRole(s2);
  }
}

// ---------------------------------------------------------------------------
// 净距用例的公共步骤（2.5.2 管间净距；2.6.4 净距随记录保存、本机备份）
// ---------------------------------------------------------------------------
/** 样例工程里外表面相距约 0.8 m 的两根管道，以及各自能被点中的管件（阀门、弯头） */
const PIPES = {
  a: { bran: '24381_145946', parts: ['24381_145954'] },
  b: { bran: '24381_145264', parts: ['24381_145272', '24381_145267', '24381_145265'] },
};
const branComponent = (refno) => ({ id: refno, name: `BRAN ${refno}`, refNo: refno, type: 'BRAN' });
const near = (value, expected, tolerance = 1) => typeof value === 'number' && Math.abs(value - expected) <= tolerance;
const nearList = (values, expected, tolerance = 1) => values.length === expected.length && values.every((v, i) => near(v, expected[i], tolerance));
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/** 在一根管道的管件上点一下：候选里第一个在画面里的算数。点到的是管件，面板按它所属的管道带入。 */
async function clickPipe(page, pipe, options) {
  for (const part of pipe.parts) {
    const c = await clickModel(page, part, undefined, options);
    if (c.clicked) return { part, x: c.x, y: c.y, clicked: true };
  }
  return { clicked: false };
}

/** 记下页面发出的空间接口请求：路径、状态、耗时；净距接口另记返回的距离 */
function watchSpatialCalls(page) {
  const calls = [];
  page.on('requestfinished', async (req) => {
    const u = req.url();
    if (!/\/api\/v1\/spatial\//.test(u)) return;
    const resp = await req.response().catch(() => null);
    const entry = { path: u.replace(BASE, '').split('?')[0], query: decodeURIComponent(u.split('?')[1] || ''), status: resp?.status() ?? null, ms: Math.round(req.timing().responseEnd), distanceMm: null };
    calls.push(entry);
    if (/surface-clearance/.test(u) && resp) {
      const json = await resp.json().catch(() => null);
      entry.distanceMm = json?.result?.distance_mm ?? null;
    }
  });
  return calls;
}

/** 「管道距离」面板的本机状态。只读：页面上的文字是一个视角，这里是另一个。 */
const pipePanelState = (page) => page.evaluate(() => {
  const hook = window.__plant3dPipeDistanceE2E;
  if (!hook) return null;
  const x = hook.getSnapshot();
  const brief = (r) => ({ id: r.id, a: r.inputs?.sourceRefno ?? null, b: r.inputs?.targetRefno ?? null, mm: r.snapshot?.distanceM != null ? Math.round(r.snapshot.distanceM * 10000) / 10 : null });
  return { selected: x.selectedBranRefnos, error: x.detectError, notice: x.detectNotice, results: x.results.map(brief), visible: x.visibleResults.length };
});
const sortedMm = (results) => results.map((r) => r.mm).sort((x, y) => x - y);

/** 面板标题「检测结果 (n)」或「(n / m)」里的数字，和结果区的文字 */
async function pipePanelText(page) {
  const body = await bodyText(page);
  const at = body.search(/检测结果\s*\(/);
  const text = at >= 0 ? body.slice(at, at + 700).replace(/\s+/g, ' ') : '';
  const m = text.match(/检测结果\s*\(\s*(\d+)\s*(?:\/\s*(\d+)\s*)?\)/);
  return { visible: m ? Number(m[1]) : null, listed: m ? Number(m[2] ?? m[1]) : null, text };
}

async function waitPipeDetect(page) {
  await page.waitForTimeout(700);
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (!(await page.getByText('检测中...').first().isVisible().catch(() => false))) break;
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(1500);
}

/** 照人的走法从功能区「测量 → 管道距离」打开面板；三维里已选中的管道会被带入 */
async function openPipeDrawer(page) {
  await page.locator('[data-ribbon-tab="measurement"]').first().click({ timeout: 10_000 });
  await page.locator('[data-command="panel.pipeDistance"]').first().click({ timeout: 10_000 });
  await waitPipeDetect(page);
}

async function setPipeMaxDistance(page, mm) {
  const input = page.locator('[data-testid="pipe-distance-max-distance"]').first();
  await input.fill(String(mm));
  await input.press('Tab');
}

/** 点面板上的一个检测按钮，等检测结束，返回面板状态 */
async function detectPipes(page, buttonText) {
  await page.locator('button', { hasText: buttonText }).first().click({ timeout: 8000 });
  await waitPipeDetect(page);
  return pipePanelState(page);
}

/** 把一根管道从面板的已选列表里去掉（点它标签上的叉） */
async function removePipeChip(page, bran) {
  await page.locator('span.font-mono', { hasText: bran }).locator('button').first().click({ timeout: 8000 });
  await page.waitForTimeout(400);
}

/** 确认记录里的净距快照：三类各有几条，构件净距一类的距离（mm）、两端和隐藏的编号 */
function clearanceOf(record) {
  const cs = record?.clearanceSnapshot ?? null;
  if (!cs) return null;
  const records = cs.component?.records ?? [];
  return {
    component: records.length,
    componentMm: records.map((r) => (r.snapshot?.distanceM != null ? Math.round(r.snapshot.distanceM * 10000) / 10 : null)).sort((x, y) => x - y),
    componentKinds: Array.from(new Set(records.map((r) => r.kind ?? null))),
    pairs: records.map((r) => [r.inputs?.sourceRefno ?? null, r.inputs?.targetRefno ?? null]),
    hiddenIds: [...(cs.component?.hiddenIds ?? []), ...(cs.pipe?.hiddenIds ?? [])],
    pipe: (cs.pipe?.results ?? []).length,
    bran: (cs.bran?.branGroups ?? []).reduce((n, g) => n + (g.candidates?.length ?? 0), 0),
  };
}

// ---------------------------------------------------------------------------
// 用例 pipedistance（2.5.2、2.6.4）：管间净距的去重、周边查找接口、显隐、随记录保存与重开
// ---------------------------------------------------------------------------
async function casePipeDistance() {
  const A = PIPES.a.bran;
  const B = PIPES.b.bran;
  // 报告 2.5.2 在 r11 上量到的值：两根之间 802 mm；第一根周边 2000 mm 内 802、993、1046、1433 mm
  const PAIR_MM = 801.8;
  const NEARBY_MM = [801.8, 992.6, 1046.5, 1433.5];
  const isPair = (r) => sameSet([r.a, r.b], [A, B]);
  const { formId, taskId, tokens } = await prepareSubmittedForm('pipedistance', [branComponent(A), branComponent(B)]);
  let hiddenId = null;
  const s = await openReviewer(formId, tokens.JH, 'JH-pipes');
  try {
    const { page } = s;
    const spatial = watchSpatialCalls(page);

    // G1 所有管对：三维里先点第一根的阀门，再按住 Ctrl 点第二根的弯头，打开面板
    const pickA = await clickPipe(page, PIPES.a);
    const pickB = await clickPipe(page, PIPES.b, { ctrl: true });
    await openPipeDrawer(page);
    await setPipeMaxDistance(page, 1000);
    let st = await detectPipes(page, '重新检测');
    let panel = await pipePanelText(page);
    const first = st?.results[0] ?? null;
    await shot(page, 'pipes-pair');
    check('G1', '所有管对：在三维里选中两根管道的管件，打开「管道距离」带入 2 根；最大距离 1000 mm 时出 1 条，外表面净距 802 mm',
      pickA.clicked && pickB.clicked && !!st && sameSet(st.selected, [A, B]) && st.results.length === 1 && isPair(first) && near(first.mm, PAIR_MM) && panel.visible === 1 && /802\s*mm/.test(panel.text),
      { clicks: [pickA, pickB], selected: st?.selected ?? null, results: st?.results ?? null, panel: panel.text.slice(0, 160), surfaceRequests: spatial.filter((c) => /surface-clearance/.test(c.path)).map((c) => `${c.status} ${c.distanceMm}`) });

    // G2 多次生成
    const repeats = [];
    for (let i = 0; i < 2; i += 1) repeats.push((await detectPipes(page, '重新检测'))?.results ?? []);
    check('G2', '多次生成：同样的选择再检测两次，还是那 1 条记录，没有多出来',
      !!first && repeats.every((list) => list.length === 1 && list[0].id === first.id && near(list[0].mm, PAIR_MM)),
      { firstId: first?.id ?? null, repeats: repeats.map((list) => list.map((r) => `${r.id} ${r.mm}`)), header: (await pipePanelText(page)).visible });

    // G3 反向管对
    const revB = await clickPipe(page, PIPES.b);
    const revA = await clickPipe(page, PIPES.a, { ctrl: true });
    st = await detectPipes(page, '当前选中并检测');
    check('G3', '反向管对：先选第二根再选第一根，「当前选中并检测」带入的顺序反过来，结果还是同一条记录',
      revA.clicked && revB.clicked && !!st && st.selected.join('|') === [B, A].join('|') && st.results.length === 1 && st.results[0].id === first?.id && near(st.results[0].mm, PAIR_MM),
      { selected: st?.selected ?? null, results: st?.results ?? null });

    // G4 单根周边：去掉第二根，只留第一根
    await removePipeChip(page, B);
    await setPipeMaxDistance(page, 2000);
    st = await detectPipes(page, '检测这根管道的周边净距');
    panel = await pipePanelText(page);
    const group = ((await page.locator('[data-testid="pipe-distance-nearby-group"]').first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
    const nearbyCall = spatial.filter((c) => /nearby\/branches/.test(c.path)).at(-1) ?? null;
    await shot(page, 'pipes-nearby');
    check('G4', '单根周边：只留第一根，最大距离 2000 mm，「检测这根管道的周边净距」找到 4 根，净距 802、993、1046、1433 mm；页面发出的周边查找请求返回 200',
      !!st && st.selected.join('|') === A && nearList(sortedMm(st.results), NEARBY_MM) && panel.visible === 4 && /4 根在 2000 mm 内/.test(group) && nearbyCall?.status === 200,
      { selected: st?.selected ?? null, mm: st ? sortedMm(st.results) : null, group: group.slice(0, 60), notice: st?.notice ?? null, nearbyRequest: nearbyCall });

    // G5 跨次去重
    check('G5', '跨次去重：做过管对检测再做周边检测，这两根管道之间仍只有 1 条结果',
      !!st && st.results.length === 4 && st.results.filter(isPair).length === 1,
      { total: st?.results.length ?? null, betweenTheTwo: st?.results.filter(isPair) ?? null });

    // G6 周边查找接口：直接请求，记状态、候选数和耗时
    const sweep = [];
    for (const radius of [500, 2000, 5000, 10000]) {
      const ms = [];
      let ok = true;
      let counts = null;
      for (let i = 0; i < 5; i += 1) {
        const t0 = performance.now();
        const r = await api('GET', `/api/v1/spatial/nearby/branches?refno=${A.replace('_', '/')}&radius=${radius}&page=1&per_page=1000`);
        ms.push(Math.round(performance.now() - t0));
        if (r.status !== 200) ok = false;
        counts = { returned: r.json?.returned_count ?? null, total: r.json?.total_count ?? null, hasMore: r.json?.has_more ?? null };
      }
      sweep.push({ radius, ok, ms, medianMs: [...ms].sort((x, y) => x - y)[2], ...counts });
    }
    check('G6', '周边查找接口（GET /api/v1/spatial/nearby/branches）在样例工程上：半径 500、2000、5000、10000 mm 各请求 5 次都返回 200，2000 mm 返回的候选不少于面板出结果的 4 根。耗时只记录，报告和验收计划都没有给门槛',
      sweep.every((x) => x.ok) && (sweep.find((x) => x.radius === 2000)?.returned ?? 0) >= 4,
      { sweep });

    // G7 显隐：隐藏最远的那一条
    const farthest = st?.results.find((r) => near(r.mm, NEARBY_MM[3])) ?? null;
    hiddenId = farthest?.id ?? null;
    const other = farthest ? (farthest.a === A ? farthest.b : farthest.a) : null;
    if (other) {
      const row = page.locator('div.group', { hasText: other }).first();
      await row.hover().catch(() => {});
      await row.locator('button[title="隐藏该条标注"]').first().click({ timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(800);
    }
    panel = await pipePanelText(page);
    const hiddenNote = /已隐藏 1 条/.test(await bodyText(page));
    await shot(page, 'pipes-hidden');
    check('G7', '显隐：隐藏最远的那一条后，标题变成「检测结果 (3 / 4)」，并提示已隐藏 1 条',
      !!other && panel.visible === 3 && panel.listed === 4 && hiddenNote,
      { hidden: other, header: `${panel.visible} / ${panel.listed}`, hiddenNote });

    // G8 随记录保存
    const posted = await confirmEvidence(page);
    const back = await recordsByTask(taskId, tokens.JH);
    fs.writeFileSync(path.join(OUT, 'records-by-task.json'), `${JSON.stringify(back.raw, null, 2)}\n`);
    const saved = clearanceOf(back.raw?.[0]);
    check('G8', '随记录保存：确认后 POST /api/review/records 返回 200；按任务读回的确认记录净距快照里有这 4 条，含两根管道之间的 802 mm，隐藏的那一条也记着',
      posted?.status === 200 && back.count === 1 && !!saved && nearList(saved.componentMm, NEARBY_MM) && saved.pairs.filter((p) => sameSet(p, [A, B])).length === 1 && saved.hiddenIds.length === 1 && saved.hiddenIds[0] === hiddenId,
      { post: posted?.status ?? null, records: back.count, snapshot: saved, hiddenId });
  } finally {
    await closeRole(s);
  }

  // G9、G10 换一个浏览器会话重新打开
  const s2 = await openReviewer(formId, tokens.JH, 'JH-pipes-reopen');
  try {
    const { page } = s2;
    const conflict = await page.locator('[data-testid="review-clearance-conflict"]').count();
    await openPipeDrawer(page);
    let st = await pipePanelState(page);
    let panel = await pipePanelText(page);
    const hiddenNote = /已隐藏 1 条/.test(await bodyText(page));
    await shot(page, 'pipes-reopened');
    check('G9', '重开一致：换浏览器会话重开，「管道距离」面板恢复这 4 条，隐藏的仍是那 1 条，没有出现本机与云端不一致的提示',
      !!st && nearList(sortedMm(st.results), NEARBY_MM) && panel.listed === 4 && panel.visible === 3 && hiddenNote && conflict === 0,
      { mm: st ? sortedMm(st.results) : null, header: `${panel.visible} / ${panel.listed}`, hiddenNote, conflictNotice: conflict, rows: panel.text.slice(0, 260) });

    st = await detectPipes(page, '检测这根管道的周边净距');
    panel = await pipePanelText(page);
    check('G10', '重开后再检测：在恢复出来的结果上再做一次周边检测，还是 4 条，两根管道之间仍只有 1 条',
      !!st && nearList(sortedMm(st.results), NEARBY_MM) && st.results.filter(isPair).length === 1 && panel.listed === 4,
      { selected: st?.selected ?? null, mm: st ? sortedMm(st.results) : null, header: `${panel.visible} / ${panel.listed}` });
  } finally {
    await closeRole(s2);
  }
}

// ---------------------------------------------------------------------------
// 用例 walldistance（2.6.4）：功能区「构件→墙净距」的结果随记录保存
// ---------------------------------------------------------------------------
async function caseWallDistance() {
  // 报告 2.5.1 步骤 1 的那一对：弯头到弧形墙外表面 269.5 mm，接口返回 269.55 mm
  const ELBOW = '24384_22582';
  const WALL = '24381_1776';
  const EXPECT_MM = 269.55;
  const { formId, taskId, tokens } = await prepareSubmittedForm('walldistance', [
    { id: ELBOW, name: `ELBO ${ELBOW}`, refNo: ELBOW, type: 'ELBO' },
    { id: WALL, name: `WALL ${WALL}`, refNo: WALL, type: 'WALL' },
  ]);
  const s = await openReviewer(formId, tokens.JH, 'JH-wall');
  try {
    const { page } = s;
    const spatial = watchSpatialCalls(page);
    const picking = () => page.evaluate(() => ({ mode: window.__viewerToolStore?.toolMode?.value ?? null, picked: window.__viewerToolStore?.pickedRefnos?.value ?? [] }));

    // H1 选中弯头，点命令，点墙，回车
    // 打开时相机对着哪个构件不固定，弯头又只有几十毫米，在三维里直接点它不稳：从「任务详情」的模型清单里点它，页面选中并飞到它
    const zone = page.locator('[data-testid="review-workbench-context-zone"]').first();
    await zone.locator('button', { hasText: '任务详情' }).first().click({ timeout: 8000 });
    await zone.locator('div.cursor-pointer', { hasText: ELBOW }).first().click({ timeout: 8000 });
    await page.waitForTimeout(4000);
    const selected = await page.evaluate(() => Array.from(window.__xeokitViewer?.scene?.selectedObjectIds ?? []));
    await page.locator('[data-ribbon-tab="measurement"]').first().click({ timeout: 10_000 });
    await page.locator('[data-command="clearance.componentToWall"]').first().click({ timeout: 10_000 });
    const prompt = ((await page.getByText(/请点选一堵墙/).first().textContent({ timeout: 8000 }).catch(() => null)) || '').replace(/\s+/g, ' ').trim();
    // 墙离弯头不到 0.3 m，飞到弯头之后墙面就在它周围：绕着弯头在画面上试几个点，直到应用拾取到墙
    const center = await modelPoint(page, ELBOW);
    const area = await page.evaluate(() => {
      const dtx = window.__dtxViewer;
      const canvas = dtx?.canvas ?? dtx?.renderer?.domElement ?? document.querySelector('canvas');
      const r = canvas.getBoundingClientRect();
      return { left: r.left + 90, right: r.right - 90, top: r.top + 70, bottom: r.bottom - 150 };
    });
    let wallClick = null;
    let afterPick = await picking();
    for (const [dx, dy] of [[0, 150], [-170, 90], [170, 90], [-230, 0], [230, 0], [0, -150], [-170, -130], [170, -130], [0, 260], [-320, 160], [320, 160]]) {
      const x = Math.round((center.x ?? (area.left + area.right) / 2) + dx);
      const y = Math.round((center.y ?? (area.top + area.bottom) / 2) + dy);
      if (x < area.left || x > area.right || y < area.top || y > area.bottom) continue;
      await page.mouse.move(x, y);
      await page.waitForTimeout(300);
      await page.mouse.down();
      await page.waitForTimeout(80);
      await page.mouse.up();
      await page.waitForTimeout(700);
      afterPick = await picking();
      if (afterPick.picked.length > 0) {
        wallClick = { x, y, offsetFromElbow: [dx, dy] };
        break;
      }
    }
    await shot(page, 'wall-picked');
    const toast = page.getByText(/外表面净距\s*[\d.]+\s*mm/).first();
    await page.keyboard.press('Enter');
    const toastText = ((await toast.textContent({ timeout: 20_000 }).catch(() => null)) || '').replace(/\s+/g, ' ').trim();
    await page.waitForTimeout(1500);
    await shot(page, 'wall-result');
    const call = spatial.filter((c) => /surface-clearance/.test(c.path)).at(-1) ?? null;
    check('H1', '功能区「构件→墙净距」：在任务详情的模型清单里点弯头把它选中，点命令，提示点选一堵墙；在墙上点一下并回车，提示外表面净距 269.5 mm，页面发出的净距请求返回 269.55 mm',
      selected.join('|') === ELBOW && prompt.includes(`源构件 ${ELBOW}`) && /请点选一堵墙/.test(prompt) && !!wallClick && afterPick.picked.join('|') === WALL && /外表面净距 269\.5 mm/.test(toastText) && call?.status === 200 && near(call.distanceMm, EXPECT_MM, 0.5),
      { selected, prompt, wallClick, picked: afterPick.picked, toast: toastText, request: call });

    // H2 随记录保存
    const posted = await confirmEvidence(page);
    const back = await recordsByTask(taskId, tokens.JH);
    fs.writeFileSync(path.join(OUT, 'records-by-task.json'), `${JSON.stringify(back.raw, null, 2)}\n`);
    const saved = clearanceOf(back.raw?.[0]);
    check('H2', '随记录保存：确认后 POST /api/review/records 返回 200；按任务读回的确认记录净距快照里有这 1 条「构件→墙」净距，269.5 mm，两端是弯头和墙',
      posted?.status === 200 && back.count === 1 && !!saved && saved.component === 1 && near(saved.componentMm[0], EXPECT_MM, 0.5) && saved.componentKinds.join('|') === 'component-to-wall' && sameSet(saved.pairs[0], [ELBOW, WALL]),
      { post: posted?.status ?? null, records: back.count, snapshot: saved });
  } finally {
    await closeRole(s);
  }

  // H3 换一个浏览器会话重新打开
  const s2 = await openReviewer(formId, tokens.JH, 'JH-wall-reopen');
  try {
    const { page } = s2;
    await page.locator('[data-ribbon-tab="space_calc"]').first().click({ timeout: 10_000 });
    await page.locator('[data-command="panel.spatialQuery"]').first().click({ timeout: 10_000 });
    await page.getByText('已保存的构件净距').first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    const body = await bodyText(page);
    const at = body.indexOf('已保存的构件净距');
    const savedText = at >= 0 ? body.slice(at, at + 200).replace(/\s+/g, ' ') : '';
    await shot(page, 'wall-reopened');
    check('H3', '重开恢复：换浏览器会话重开，功能区「空间计算 → 空间查询」面板的「已保存的构件净距」里列出弯头到墙这一条，270 mm',
      savedText.includes(`${ELBOW} → ${WALL}`) && /270 mm/.test(savedText) && (await page.locator('[data-testid="review-clearance-conflict"]').count()) === 0,
      { saved: savedText });
  } finally {
    await closeRole(s2);
  }
}

// ---------------------------------------------------------------------------
// 用例 clearancebackup（2.6.4）：本机净距与云端不一致时的处置，下载本机备份，备份空间不足
// ---------------------------------------------------------------------------
async function caseClearanceBackup() {
  const A = PIPES.a.bran;
  const B = PIPES.b.bran;
  const CLOUD_MM = [801.8];
  const LOCAL_MM = [801.8, 992.6, 1046.5, 1433.5];
  const { formId, taskId, tokens } = await prepareSubmittedForm('clearancebackup', [branComponent(A), branComponent(B)]);
  const s = await openReviewer(formId, tokens.JH, 'JH-backup', { acceptDownloads: true });
  try {
    const { page } = s;
    const box = '[data-testid="review-clearance-conflict"]';
    const notice = async () => ((await page.locator(box).first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    const noticeButton = (text) => page.locator(`${box} button`, { hasText: text }).first();
    const panelMm = async () => {
      const st = await pipePanelState(page);
      return st ? sortedMm(st.results) : null;
    };

    // 准备：确认 1 条管对结果（云端 1 条），再把本机改成周边 4 条，不确认
    await clickPipe(page, PIPES.a);
    await clickPipe(page, PIPES.b, { ctrl: true });
    await openPipeDrawer(page);
    await setPipeMaxDistance(page, 1000);
    await detectPipes(page, '重新检测');
    const posted = await confirmEvidence(page);
    const cloudMm = await panelMm();
    await removePipeChip(page, B);
    await setPipeMaxDistance(page, 2000);
    await detectPipes(page, '检测这根管道的周边净距');
    const localMm = await panelMm();
    if (posted?.status !== 200 || !nearList(cloudMm ?? [], CLOUD_MM) || !nearList(localMm ?? [], LOCAL_MM)) {
      check('K1', '本机净距与云端不一致时给出提示', 'INCONCLUSIVE', { reason: '没能备出「云端 1 条、本机 4 条」的状态', post: posted?.status ?? null, cloudMm, localMm });
      return;
    }

    // K1 同一个浏览器会话里刷新：本机结果还在这个浏览器里，和云端的确认记录不一样
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 });
    await waitAny(page, ['[data-testid="reviewer-landing-workspace"]', '[data-testid="review-workbench-workflow-zone"]'], 90_000);
    await waitStable(page, 'JH-backup-reload');
    await page.locator(box).first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
    await openPipeDrawer(page);
    let text = await notice();
    await shot(page, 'backup-conflict');
    check('K1', '本机与云端不一致：确认 1 条后把本机改成 4 条不确认，在同一个浏览器会话里刷新，提示「本机净距结果与云端不同，本机结果已保留」，表里构件净距一行是本机 4 条、云端 1 条，面板里本机的 4 条还在',
      /本机净距结果与云端不同，本机结果已保留/.test(text) && /构件净距 4 \/ [\d.]+ mm 1 \/ [\d.]+ mm/.test(text) && nearList((await panelMm()) ?? [], LOCAL_MM),
      { notice: text.slice(0, 220), panelMm: await panelMm() });

    // K2 备份本机并恢复云端
    await noticeButton('备份本机并恢复云端').click({ timeout: 8000 });
    await noticeButton('下载本机备份').waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    text = await notice();
    const afterCloud = await panelMm();
    const backupEntries = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('plant3d-review-clearance-conflict-backup-v1:')).length);
    await shot(page, 'backup-use-cloud');
    check('K2', '备份本机并恢复云端：面板回到云端的 1 条，提示「本次恢复前的本机结果已备份」，并给出「撤销本次云端恢复」和「下载本机备份」',
      nearList(afterCloud ?? [], CLOUD_MM) && /本次恢复前的本机结果已备份/.test(text) && /撤销本次云端恢复/.test(text) && /下载本机备份/.test(text) && backupEntries === 1,
      { panelMm: afterCloud, notice: text, backupEntriesInBrowserStorage: backupEntries });

    // K3 下载本机备份
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20_000 }).catch(() => null),
      noticeButton('下载本机备份').click({ timeout: 8000 }).catch(() => {}),
    ]);
    let backup = null;
    if (download) {
      const fp = path.join(OUT, download.suggestedFilename());
      await download.saveAs(fp);
      backup = { file: download.suggestedFilename(), ...clearanceOf({ clearanceSnapshot: JSON.parse(fs.readFileSync(fp, 'utf8')) }) };
    }
    check('K3', '下载本机备份：下载到「校审净距本机备份.json」，里面是恢复之前本机的 4 条',
      !!backup && backup.file === '校审净距本机备份.json' && nearList(backup.componentMm ?? [], LOCAL_MM),
      { backup });

    // K4 撤销本次云端恢复
    await noticeButton('撤销本次云端恢复').click({ timeout: 8000 });
    await page.getByText('已选择保留本机净距结果').first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    text = await notice();
    const afterUndo = await panelMm();
    check('K4', '撤销本次云端恢复：面板回到本机的 4 条，提示「已选择保留本机净距结果，保存后才会更新云端」',
      nearList(afterUndo ?? [], LOCAL_MM) && /已选择保留本机净距结果，保存后才会更新云端/.test(text),
      { panelMm: afterUndo, notice: text });

    // K5、K6 备份空间不足。界面上造不出这个状态，由脚本把这个浏览器会话的本机存储填满；点按钮是用户的路。
    await noticeButton('重新比较').click({ timeout: 8000 });
    await noticeButton('备份本机并恢复云端').waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    const filled = await page.evaluate(() => {
      let fillers = 0;
      let size = 1024 * 1024;
      while (size >= 16) {
        try {
          localStorage.setItem(`supp-filler-${fillers}`, 'x'.repeat(size));
          fillers += 1;
        } catch {
          size = Math.floor(size / 2);
        }
      }
      let full = false;
      try {
        localStorage.setItem('supp-filler-probe', 'y'.repeat(2048));
        localStorage.removeItem('supp-filler-probe');
      } catch {
        full = true;
      }
      return { fillers, full };
    });
    await noticeButton('备份本机并恢复云端').click({ timeout: 8000 });
    await page.waitForTimeout(4000);
    text = await notice();
    const afterFull = await panelMm();
    const shown = ((await bodyText(page)).match(/[^\n]*重试回放/) || [''])[0].replace(/\s+/g, ' ').trim();
    await shot(page, 'backup-storage-full');
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage)) if (k.startsWith('supp-filler-')) localStorage.removeItem(k);
    });
    check('K5', '备份空间不足（脚本把这个浏览器会话的本机存储填满）：再点「备份本机并恢复云端」，本机的 4 条不变，云端没有被套用，不一致的提示还在',
      filled.full && nearList(afterFull ?? [], LOCAL_MM) && /本机净距结果与云端不同，本机结果已保留/.test(text),
      { filled, panelMm: afterFull, notice: text.slice(0, 60) });
    check('K6', '备份空间不足时页面的说明：用中文说明是本机存储空间不足、备份没有成功，不把浏览器的英文报错和内部存储键直接给人看',
      /空间不足/.test(shown) && !/Failed to execute|plant3d-review-clearance-conflict-backup/.test(shown),
      { shown: shown.slice(0, 260) });

    // K7 保留本机结果后确认
    await noticeButton('保留本机结果').click({ timeout: 8000 });
    await page.getByText('已选择保留本机净距结果').first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    const posted2 = await confirmEvidence(page);
    const back = await recordsByTask(taskId, tokens.JH);
    fs.writeFileSync(path.join(OUT, 'records-by-task.json'), `${JSON.stringify(back.raw, null, 2)}\n`);
    const saved = clearanceOf(back.raw?.[0]);
    check('K7', '保留本机结果后确认：POST /api/review/records 返回 200，按任务读回的确认记录净距快照更新成本机的 4 条',
      posted2?.status === 200 && back.count === 1 && !!saved && nearList(saved.componentMm, LOCAL_MM),
      { post: posted2?.status ?? null, records: back.count, snapshot: saved });
  } finally {
    await closeRole(s);
  }
}

/** 探路：运行 SUPP_PROBE_FILE 指向的文件（默认导出一个接收 ctx 的异步函数），用来在写正式用例之前摸清页面 */
async function caseProbe() {
  const file = process.env.SUPP_PROBE_FILE;
  if (!file) throw new Error('probe 需要环境变量 SUPP_PROBE_FILE');
  const mod = await import(pathToFileURL(path.resolve(file)).href);
  await mod.default({ BASE, PROJECT, BRAN, OUT, ROLES, SPOTS, result, log, check, api, mint, sync, snap, embedUrlForm, prepareSubmittedForm, openRole, openReviewer, closeRole, apiCalls, shot, shotJpeg, bodyText, waitAny, waitStable, modelPoint, clickModel, clickSpot, armAndPick, backToReviewTab, toolState, confirmEvidence, recordsByTask, detailCardText, rowCount, fixture, PIPES, clickPipe, watchSpatialCalls, pipePanelState, pipePanelText, openPipeDrawer, setPipeMaxDistance, detectPipes, removePipeChip, clearanceOf });
}

const CASES = {
  attachments: caseAttachments,
  annotations: caseAnnotations,
  comments: caseComments,
  approver: caseApprover,
  softdelete: caseSoftDelete,
  cloud: caseCloud,
  bindinglost: caseBindingLost,
  pipedistance: casePipeDistance,
  walldistance: caseWallDistance,
  clearancebackup: caseClearanceBackup,
  probe: caseProbe,
};

async function main() {
  if (!CASES[WHICH]) {
    console.log(`用法：由 verify.mjs 的 drive supplement <${Object.keys(CASES).join('|')}> --allow-writes 调用`);
    process.exit(2);
  }
  if (!BASE) {
    console.error('缺少 P3D_BASE。请经 verify.mjs 的 drive supplement 调用，它会指向本轮启动的站点。');
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const health = await api('GET', '/api/v1/health');
  result.backend = { version: health.json?.version ?? null, build: health.json?.build_id ?? null };
  log(`case=${WHICH} base=${BASE} backend=${result.backend.build}`);
  browser = await chromium.launch({ channel: CHANNEL || undefined, headless: true, args: BROWSER_ARGS });
  let crashed = null;
  try {
    await CASES[WHICH]();
  } catch (e) {
    crashed = String(e?.stack ?? e);
    log(`用例中断：${crashed.slice(0, 600)}`);
  } finally {
    await browser.close().catch(() => {});
  }
  result.finishedAt = new Date().toISOString();
  result.crashed = crashed;
  const count = (v) => result.checks.filter((c) => c.verdict === v).length;
  result.summary = { verified: count('VERIFIED'), notVerified: count('NOT VERIFIED'), inconclusive: count('INCONCLUSIVE') };
  fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  log(`汇总：VERIFIED ${result.summary.verified}，NOT VERIFIED ${result.summary.notVerified}，INCONCLUSIVE ${result.summary.inconclusive}${crashed ? '，用例中断' : ''}`);
  process.exitCode = crashed || result.summary.notVerified ? 1 : 0;
}

main();
