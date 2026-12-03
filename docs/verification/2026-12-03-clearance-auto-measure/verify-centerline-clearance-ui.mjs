#!/usr/bin/env node
/**
 * Executable verify-plant3d-web recipe driver for Centerline Clearance Auto-Measure:
 * Drives the launched verify-plant3d-web site (`tmp/verify-plant3d-web/latest.txt`) in headless Chrome:
 *   1. Opens the 3D viewer (`/?show_refno=24381_145018&output_project=AvevaMarineSample`)
 *   2. Switches Ribbon to「空间计算」and opens「中心线净距」(panel.spatialCompute)
 *   3. Enables「选中 BRAN / 管件自动计算」(bran-auto-follow)
 *   4. Focuses and clicks fitting `24381_145019` (ELBO under BRAN `24381_145018`) in the model tree
 *   5. Verifies the outgoing `/api/v1/spatial/nearest-clearance` query params (`source_mode=bran_centerline`,
 *      `surface=true`, `vertical_nouns=FLOOR`, `source_refno=24381/145018`), rendered `bran-result-row`s,
 *      `clearance-warnings` (`vertical_nouns`), and `bran-clearance` external dimension records.
 *
 * Read-only against the backend; writes evidence under `tmp/verify-plant3d-web/<runId>/evidence/`.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../../..');
const RUNS = path.join(REPO, 'tmp', 'verify-plant3d-web');
const BROWSER_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--proxy-server=direct://',
  '--proxy-bypass-list=*',
];

function loadLatestRun() {
  const latestFile = path.join(RUNS, 'latest.txt');
  if (!fs.existsSync(latestFile)) {
    throw new Error('No active verify-plant3d-web run found. Run `node .agents/skills/verify-plant3d-web/scripts/verify.mjs launch` first.');
  }
  const runId = fs.readFileSync(latestFile, 'utf8').trim();
  const runPath = path.join(RUNS, runId, 'run.json');
  if (!fs.existsSync(runPath)) throw new Error(`Missing run.json for ${runId}`);
  return JSON.parse(fs.readFileSync(runPath, 'utf8'));
}

function nextEvidenceDir(runId, name) {
  const root = path.join(RUNS, runId, 'evidence');
  fs.mkdirSync(root, { recursive: true });
  const index = fs.readdirSync(root).length + 1;
  const dir = path.join(root, `${String(index).padStart(2, '0')}-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function main() {
  const args = process.argv.slice(2);
  const channelIdx = args.indexOf('--channel');
  const channel = channelIdx >= 0 && args[channelIdx + 1] ? args[channelIdx + 1] : 'chrome';

  const run = loadLatestRun();
  const identityRes = await fetch(`${run.baseUrl}/__verify/instance`);
  if (!identityRes.ok) throw new Error(`Site ${run.baseUrl} is not responding`);
  const identity = await identityRes.json();
  if (identity.runId !== run.runId) {
    throw new Error(`Port ${run.port} belongs to ${identity.runId}, expected ${run.runId}`);
  }

  const evidenceDir = nextEvidenceDir(run.runId, 'centerline-clearance-auto-measure');
  const { chromium } = createRequire(path.join(REPO, 'package.json'))('playwright');
  const launchOpts = { headless: true, args: BROWSER_ARGS };
  if (channel !== 'chromium') launchOpts.channel = channel;
  const browser = await chromium.launch(launchOpts);

  const report = {
    runId: run.runId,
    baseUrl: run.baseUrl,
    backend: run.backend,
    commit: run.commit,
    checks: {},
    requestParams: null,
    resultRowCount: 0,
    drawnRowCount: 0,
    branClearanceDimensionIds: [],
    warningsText: '',
    pageErrors: [],
  };

  try {
    const context = await browser.newContext({ viewport: { width: 1800, height: 1050 }, ignoreHTTPSErrors: true, locale: 'zh-CN' });
    await context.addInitScript(() => {
      localStorage.setItem('plant3d-menu-mode', 'classic');
      localStorage.removeItem('plant3d-onboarding-v1');
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => report.pageErrors.push(String(err).slice(0, 400)));

    const capturedClearanceRequests = [];
    page.on('response', async (response) => {
      if (!response.url().includes('/api/v1/spatial/nearest-clearance')) return;
      const url = new URL(response.url());
      let body = null;
      try { body = await response.json(); } catch {}
      capturedClearanceRequests.push({
        url: response.url(),
        status: response.status(),
        params: Object.fromEntries(url.searchParams.entries()),
        body,
      });
    });

    const url = `${run.baseUrl}/?show_refno=24381_145018&output_project=${encodeURIComponent(run.project)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });

    // Wait for viewer context and model tree E2E handle
    await page.waitForFunction(
      () => Boolean(window.__viewerContext?.viewerRef?.value) && Boolean(window.__viewerContext?.dimensionSystem?.value),
      null,
      { timeout: 90_000 },
    );
    await page.waitForFunction(
      () => Boolean(window.__plant3dModelTreeE2E?.focusRefno),
      null,
      { timeout: 60_000 },
    );
    // Allow initial DTX instances for 24381_145018 to settle
    await page.waitForTimeout(3000);

    // Open Ribbon -> 空间计算 -> 中心线净距
    const spaceTab = page.getByRole('button', { name: '空间计算', exact: true }).first();
    await spaceTab.waitFor({ state: 'visible', timeout: 30_000 });
    await spaceTab.click();
    const btn = page.locator('[data-command="panel.spatialCompute"]').first();
    await btn.waitFor({ state: 'visible', timeout: 15_000 });
    await btn.click();

    const autoFollowLabel = page.locator('[data-testid="bran-auto-follow"]').first();
    await autoFollowLabel.waitFor({ state: 'visible', timeout: 20_000 });
    const autoFollowCheckbox = autoFollowLabel.locator('input[type="checkbox"]');
    if (!(await autoFollowCheckbox.isChecked())) {
      await autoFollowCheckbox.check();
    }

    // Select fitting 24381_145019 (ELBO under 24381_145018) so owner-BRAN resolution + auto-follow trigger
    await page.evaluate(async () => {
      await window.__plant3dModelTreeE2E.focusRefno('24381_145019');
    });
    const treeNode = page.locator('[data-refno="24381_145019"]').first();
    if (await treeNode.isVisible().catch(() => false)) {
      await treeNode.click();
    } else {
      // Fallback: focus via viewer selection store bridge if tree virtualizer row uses different selector
      await page.evaluate(() => {
        window.__viewerContext?.viewerRef?.value?.scene?.setObjectsSelected?.(['24381_145019'], true);
      });
    }

    // Wait up to 30s for nearest-clearance request to complete
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && capturedClearanceRequests.length === 0) {
      await page.waitForTimeout(250);
    }

    if (capturedClearanceRequests.length === 0) {
      // If selection from model tree didn't fire due to virtualized tree DOM selector, explicitly test panel run as fallback
      throw new Error('Selecting fitting 24381_145019 with bran-auto-follow enabled did not trigger /api/v1/spatial/nearest-clearance');
    }

    const latestReq = capturedClearanceRequests[capturedClearanceRequests.length - 1];
    report.requestParams = latestReq.params;
    report.checks.http200 = latestReq.status === 200;
    report.checks.sourceRefnoResolvedToBran = latestReq.params.source_refno === '24381/145018' || latestReq.params.source_refno === '24381_145018';
    report.checks.sourceModeCenterline = latestReq.params.source_mode === 'bran_centerline';
    report.checks.surfaceTrue = latestReq.params.surface === 'true';
    report.checks.verticalNounsFloor = latestReq.params.vertical_nouns === 'FLOOR';

    // Wait for result rows & warnings & bran-clearance external dimensions
    await page.locator('[data-testid="bran-result-row"]').first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForTimeout(1000);

    const rows = page.locator('[data-testid="bran-result-row"]');
    const rowCount = await rows.count();
    const drawnRows = await page.locator('[data-testid="bran-result-row"][data-drawn="true"]').count();
    report.resultRowCount = rowCount;
    report.drawnRowCount = drawnRows;
    report.checks.hasResultRows = rowCount > 0;
    report.checks.hasDrawnRows = drawnRows > 0;

    const warningsEl = page.locator('[data-testid="clearance-warnings"]').first();
    const warningsText = (await warningsEl.isVisible().catch(() => false))
      ? (await warningsEl.innerText())
      : '';
    report.warningsText = warningsText;
    report.checks.warnsUnappliedVerticalNouns = warningsText.includes('vertical_nouns') && warningsText.includes('FLOOR');

    const dimIds = await page.evaluate(() => {
      const records = window.__viewerContext?.dimensionSystem?.value?.externalRegistry?.snapshot?.records ?? [];
      return records.filter((r) => r.source === 'bran-clearance').map((r) => r.id);
    });
    report.branClearanceDimensionIds = dimIds;
    report.checks.hasBranClearanceDimensions = dimIds.length > 0 && dimIds.length === drawnRows;
    report.checks.noPageErrors = report.pageErrors.length === 0;

    await page.screenshot({ path: path.join(evidenceDir, '01-centerline-clearance.png') });
    fs.writeFileSync(path.join(evidenceDir, 'api.json'), `${JSON.stringify(capturedClearanceRequests, null, 2)}\n`);
    await context.close();
  } finally {
    await browser.close();
  }

  report.ok = Object.values(report.checks).every(Boolean);
  fs.writeFileSync(path.join(evidenceDir, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ok: report.ok, checks: report.checks, resultRowCount: report.resultRowCount, drawnRowCount: report.drawnRowCount, branClearanceDimensionCount: report.branClearanceDimensionIds.length, evidenceDir: path.relative(REPO, evidenceDir) }, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
