#!/usr/bin/env node
/**
 * Experiment E: Insulation surface sensitivity across all 166 BRANs from Exp A/B.
 * Resolves `ISPE -> SELE (TEMP) -> SELE (PBOR) -> SPCO -> CATR -> SCOM.PARA[0]`
 * per E3D Core3D `iparam(1)` rules (diametric addition => radial thickness = PARA[0] / 2).
 *
 * Numbers only; does not choose policy.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAW_AB_DIR = path.join(__dirname, 'raw', 'exp-ab');
const BASE_URL = 'http://127.0.0.1:8022';
const PROJECT = 'AvevaMarineSample';

async function apiGet(apiPath, params = {}) {
  const url = new URL(`${BASE_URL}${apiPath}`);
  url.searchParams.set('output_project', PROJECT);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  return r.json();
}

async function apiPost(apiPath, body) {
  const url = new URL(`${BASE_URL}${apiPath}`);
  url.searchParams.set('output_project', PROJECT);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

function attrMap(res) {
  return Object.fromEntries((res.attributes || []).map((a) => [a.name, a]));
}

function parseNums(val) {
  if (Array.isArray(val)) return val.map(Number).filter(Number.isFinite);
  if (typeof val === 'number' && Number.isFinite(val)) return [val];
  if (typeof val === 'string') {
    return val.split(',').map((s) => Number(s.trim())).filter(Number.isFinite);
  }
  return [];
}

async function resolveSpecTree(ispeRefno, cache) {
  const key = ispeRefno.replace(/\//g, '_');
  if (cache.has(key)) return cache.get(key);

  const specChildren = (await apiGet('/api/v1/tree/children', { refno: key })).nodes || [];
  let rootSele = null;
  for (const ch of specChildren) {
    if (ch.noun === 'TEXT') continue;
    const m = attrMap(await apiPost('/api/v1/element/attributes', { refno: ch.refno }));
    const tans = m.TANS?.value;
    if (tans === 'INSU' || ch.noun === 'SELE') {
      rootSele = ch.refno;
      if (tans === 'INSU') break;
    }
  }
  if (!rootSele) {
    cache.set(key, null);
    return null;
  }

  function toFiniteAttrNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (value === null || value === undefined || value === '') return NaN;
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }

  async function loadNode(refno) {
    const [attrsRes, chRes] = await Promise.all([
      apiPost('/api/v1/element/attributes', { refno }),
      apiGet('/api/v1/tree/children', { refno }),
    ]);
    const m = attrMap(attrsRes);
    const noun = attrsRes.noun || m.TYPE?.value || '';
    const node = {
      refno,
      noun,
      ques: m.QUES?.value || null,
      answ: toFiniteAttrNumber(m.ANSW?.value),
      maxa: toFiniteAttrNumber(m.MAXA?.value),
      catr: m.CATR?.display && m.CATR.display !== '0/0' && m.CATR.display !== 'unset' ? m.CATR.display.replace(/\//g, '_') : null,
      children: [],
      scomPara0: null,
      scomName: null,
    };
    if (noun === 'SPCO' && node.catr) {
      const catAttrs = attrMap(await apiPost('/api/v1/element/attributes', { refno: node.catr }));
      const para = parseNums(catAttrs.PARA?.value);
      node.scomPara0 = para.length > 0 ? para[0] : null;
      node.scomName = catAttrs.NAME?.value || null;
    } else {
      for (const ch of chRes.nodes || []) {
        if (ch.noun === 'TEXT') continue;
        node.children.push(await loadNode(ch.refno));
      }
    }
    return node;
  }

  const tree = await loadNode(rootSele);
  cache.set(key, tree);
  return tree;
}

function selectIparam1(tree, temp, bore) {
  if (!tree) return null;
  let cur = tree;
  for (let depth = 0; depth < 8; depth++) {
    if (!cur) return null;
    if (cur.noun === 'SPCO') return { iparam1: cur.scomPara0, scomName: cur.scomName, spcoRefno: cur.refno };
    if (cur.noun !== 'SELE') return null;
    const q = String(cur.ques || '').toUpperCase();
    const probe = q === 'TEMP' ? temp : (q === 'PBOR' || q === 'BORE' || q === 'HBOR' ? bore : null);
    if (probe === null || !Number.isFinite(probe)) return null;
    let matched = null;
    for (const ch of cur.children) {
      const lo = Number.isFinite(ch.answ) ? ch.answ : -Infinity;
      const hi = Number.isFinite(ch.maxa) ? ch.maxa : lo;
      if (probe >= lo - 0.001 && probe <= hi + 0.001) {
        matched = ch;
        break;
      }
    }
    cur = matched;
  }
  return null;
}

async function main() {
  const files = (await fs.readdir(RAW_AB_DIR)).filter((f) => f.endsWith('.json'));
  if (files.length < 166 && !process.argv.includes('--allow-partial')) {
    throw new Error(
      `Expected 166 BRAN JSON files in raw/exp-ab, found ${files.length}. Run run-exp-ab.mjs first or pass --allow-partial.`,
    );
  }
  const specCache = new Map();
  const branDetails = [];
  let withIspeCount = 0;
  let resolvedThicknessCount = 0;

  for (const file of files) {
    const raw = JSON.parse(await fs.readFile(path.join(RAW_AB_DIR, file), 'utf8'));
    const bran = raw.bran;
    const attrs = attrMap(await apiPost('/api/v1/element/attributes', { refno: bran }));
    const ispe = attrs.ISPE?.display && attrs.ISPE.display !== '0/0' && attrs.ISPE.display !== 'unset' ? attrs.ISPE.display : null;
    const temp = typeof attrs.TEMP?.value === 'number' ? attrs.TEMP.value : null;
    const hbor = typeof attrs.HBOR?.value === 'number' ? attrs.HBOR.value : null;
    const tbor = typeof attrs.TBOR?.value === 'number' ? attrs.TBOR.value : null;
    const bore = hbor ?? tbor;

    let resolved = null;
    let radialThicknessMm = 0;
    if (ispe) {
      withIspeCount++;
      const tree = await resolveSpecTree(ispe, specCache);
      resolved = selectIparam1(tree, temp, bore);
      if (resolved && typeof resolved.iparam1 === 'number' && resolved.iparam1 > 0) {
        resolvedThicknessCount++;
        radialThicknessMm = resolved.iparam1 / 2;
      }
    }

    branDetails.push({
      bran,
      ispe,
      temp,
      hbor,
      tbor,
      iparam1Mm: resolved?.iparam1 ?? null,
      radialThicknessMm,
      scomName: resolved?.scomName ?? null,
      pairs: raw.pairs,
    });
  }

  let totalPairsOnInsulatedBrans = 0;
  let pairsWithDeltaGt10Mm = 0;
  let pairsCrossing10MmBoundary = 0;
  const crossingSamples = [];
  const thicknessHist = {};

  for (const b of branDetails) {
    const tKey = String(b.radialThicknessMm);
    thicknessHist[tKey] = (thicknessHist[tKey] || 0) + 1;
    if (b.radialThicknessMm <= 0) continue;
    for (const p of b.pairs) {
      if (p.exactMm === null || p.exactMm === undefined) continue;
      totalPairsOnInsulatedBrans++;
      const solidMm = p.exactMm;
      const insuMm = Math.max(0, solidMm - b.radialThicknessMm);
      const actualDelta = solidMm - insuMm;
      if (actualDelta > 10.0) pairsWithDeltaGt10Mm++;
      if (solidMm > 10.0 && insuMm <= 10.0) {
        pairsCrossing10MmBoundary++;
        if (crossingSamples.length < 20) {
          crossingSamples.push({
            bran: b.bran,
            targetRefno: p.targetRefno,
            targetNoun: p.targetNoun,
            solidExactMm: solidMm,
            radialInsulationMm: b.radialThicknessMm,
            insulatedExactMm: Math.round(insuMm * 100) / 100,
            deltaMm: Math.round(actualDelta * 100) / 100,
          });
        }
      }
    }
  }

  const summary = {
    totalBrans: branDetails.length,
    bransWithIspeSet: withIspeCount,
    bransWithResolvedPositiveThickness: resolvedThicknessCount,
    radialThicknessHistogramMm: thicknessHist,
    totalPairsAcrossAllBrans: branDetails.reduce((s, b) => s + b.pairs.length, 0),
    totalPairsOnInsulatedBrans,
    pairsWhereActualDeltaExceeds10Mm: pairsWithDeltaGt10Mm,
    pairsCrossing10MmPassFailBoundary: pairsCrossing10MmBoundary,
    crossingBoundarySamples: crossingSamples,
    insulatedBransSample: branDetails
      .filter((b) => b.radialThicknessMm > 0)
      .slice(0, 15)
      .map(({ pairs, ...rest }) => rest),
  };

  await fs.writeFile(path.join(__dirname, 'exp-e-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
