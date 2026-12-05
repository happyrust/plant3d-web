#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checkDocLinks = process.argv.includes('--check-doc-links');
const problems = [];

function fail(message) {
  problems.push(message);
}

function listTrackedFiles() {
  const res = spawnSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' });
  if (res.status !== 0) {
    fail(`git ls-files 执行失败: ${res.stderr || res.status}`);
    return [];
  }
  return res.stdout.split(/\r?\n/).filter(Boolean);
}

function checkTypeCheckBaselineZero() {
  const baselinePath = path.join(repoRoot, 'scripts', 'type-check-baseline.txt');
  if (!fs.existsSync(baselinePath)) {
    fail('缺少 scripts/type-check-baseline.txt');
    return;
  }
  const activeLines = fs
    .readFileSync(baselinePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (activeLines.length > 0) {
    fail(`scripts/type-check-baseline.txt 必须保持 0 条基线错误，当前存在 ${activeLines.length} 条`);
  }
}

function checkTrackedSecurityAndArtifacts(tracked) {
  for (const rel of tracked) {
    const base = path.posix.basename(rel);
    if (base.startsWith('.env') && base !== '.env.example') {
      fail(`禁止跟踪密钥环境文件: ${rel}`);
    }
    if (
      rel.startsWith('dist/')
      || rel.startsWith('coverage/')
      || rel.startsWith('test-results/')
      || rel.startsWith('public/files/')
    ) {
      fail(`禁止跟踪构建产物或静态代理冲突目录: ${rel}`);
    }
  }

  const publicFilesDir = path.join(repoRoot, 'public', 'files');
  if (fs.existsSync(publicFilesDir)) {
    fail('存在 public/files 目录，会遮蔽后端 /files 代理');
  }

  const binaryExts = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf',
    '.eot', '.wasm', '.bin', '.glb', '.gltf', '.pdf', '.zip', '.gz', '.tar', '.exe', '.dll',
  ]);
  const placeholderRe = /^(?:\u2026|<[^>]+>|placeholder|example|changeme|xxx+|\*+|\.{3,}|your[_-].*|你的密码)$/i;
  const assignRe = /PMS_E2E_PASSWORD\s*=\s*['"]?([^'"\s`<>]+)/g;

  for (const rel of tracked) {
    if (rel === 'scripts/check-repo-invariants.mjs') continue;
    if (binaryExts.has(path.posix.extname(rel).toLowerCase())) continue;
    const full = path.join(repoRoot, rel);
    let content;
    try {
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    for (const match of content.matchAll(assignRe)) {
      const value = match[1].trim();
      if (!value || value.startsWith('$') || placeholderRe.test(value)) continue;
      fail(`疑似明文 PMS_E2E_PASSWORD 出现在 ${rel}`);
    }
  }
}

function walkFiles(dir, predicate, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function checkNamingConventions() {
  const componentsDir = path.join(repoRoot, 'src', 'components');
  for (const full of walkFiles(componentsDir, (p) => p.endsWith('.vue'))) {
    const base = path.basename(full);
    if (!/^[A-Z][A-Za-z0-9]*\.vue$/.test(base)) {
      fail(`Vue 组件文件名须为 PascalCase: ${path.relative(repoRoot, full)}`);
    }
  }

  const composablesDir = path.join(repoRoot, 'src', 'composables');
  for (const full of walkFiles(composablesDir, (p) => path.basename(p).startsWith('use') && p.endsWith('.ts'))) {
    const base = path.basename(full);
    if (base.endsWith('.test.ts') || base.endsWith('.spec.ts')) continue;
    if (!/^use[A-Z][A-Za-z0-9]*\.ts$/.test(base)) {
      fail(`use* composable 文件名不符合 useXxx 约定: ${path.relative(repoRoot, full)}`);
    }
  }
}

function checkSkillMap() {
  const checkMap = path.join(repoRoot, '.agents', 'skills', 'verify-plant3d-web', 'scripts', 'check-map.mjs');
  const skillMd = path.join(repoRoot, '.agents', 'skills', 'verify-plant3d-web', 'SKILL.md');
  if (!fs.existsSync(checkMap) || !fs.existsSync(skillMd)) return;
  const res = spawnSync(process.execPath, [checkMap], { cwd: repoRoot, encoding: 'utf8' });
  if (res.status !== 0) {
    fail(`verify-plant3d-web check-map.mjs 失败:\n${res.stdout}${res.stderr}`.trim());
  }
}

function checkAgentDocLinks() {
  const repoPathRe = /^(?:CONTEXT\.md|package\.json|eslint\.config\.js|vite\.config\.ts|(?:src|scripts|e2e|docs|deploy|\.agents|\.github)\/[^\s`<>*…{}|]+)$/;
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const docPath = path.join(repoRoot, name);
    if (!fs.existsSync(docPath)) continue;
    const text = fs.readFileSync(docPath, 'utf8');
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^(https?:|#)/.test(target)) continue;
      if (!fs.existsSync(path.resolve(path.dirname(docPath), target))) {
        fail(`${name} 存在断链: ${match[1]}`);
      }
    }
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
      const candidate = match[1].trim();
      if (!repoPathRe.test(candidate)) continue;
      if (!fs.existsSync(path.join(repoRoot, candidate))) {
        fail(`${name} 引用的路径不存在: ${candidate}`);
      }
    }
  }
}

const tracked = listTrackedFiles();
checkTypeCheckBaselineZero();
checkTrackedSecurityAndArtifacts(tracked);
checkNamingConventions();
checkSkillMap();
if (checkDocLinks) {
  checkAgentDocLinks();
}

if (problems.length > 0) {
  console.error(problems.map((p) => `✗ ${p}`).join('\n'));
  process.exit(1);
}

console.log(`✓ check-repo-invariants 通过（基线=0, 命名与安全检查=${tracked.length} 个跟踪文件）`);
