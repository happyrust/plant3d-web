#!/usr/bin/env node
/**
 * 检查本技能的文档有没有破坏约定。不启动应用，不访问网络。
 *
 *   node .agents/skills/verify-plant3d-web/scripts/check-map.mjs
 *
 * 查五件事，任何一件不成立都以退出码 1 结束并列出原因：
 *   1. SKILL.md 有 frontmatter（name、description）和 Launch / Doctor / Drive / Evidence / Cleanup / Helpers 六个 H2。
 *   2. features/README.md 的索引和 features/ 下的文件一一对应。
 *   3. 每个功能文件是一个 H1 加四个固定顺序的 H2，驱动一节以 Preconditions: 开头。
 *   4. 文档里的相对链接、反引号里的仓库路径都指向存在的文件。
 *   5. 文档里出现的 verify.mjs 子命令和参数，verify.mjs 都认识。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(SKILL_DIR, '../../..');
const FEATURES_DIR = path.join(SKILL_DIR, 'features');
const SKILL_H2 = ['Launch', 'Doctor', 'Drive', 'Evidence', 'Cleanup', 'Helpers'];
const FEATURE_H2 = ['Sub-features', 'How to get to it (user POV)', 'Driving it with verify.mjs', 'Gotchas'];
const REPO_PATH = /^(?:AGENTS\.md|(?:src|scripts|e2e|docs|deploy|\.agents)\/[^\s`<>*…]+)$/;

const problems = [];
const problem = (file, message) => problems.push(`${path.relative(REPO, file)}: ${message}`);
const read = (file) => fs.readFileSync(file, 'utf8');
const headings = (text, level) => text.split('\n').filter((line) => line.startsWith(`${'#'.repeat(level)} `)).map((line) => line.slice(level + 1).trim());

function checkLinksAndPaths(file, text) {
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|#)/.test(target)) continue;
    if (!fs.existsSync(path.resolve(path.dirname(file), target.split('#')[0]))) problem(file, `链接指向不存在的文件：${target}`);
  }
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const candidate = match[1].trim();
    if (!REPO_PATH.test(candidate)) continue;
    if (!fs.existsSync(path.join(REPO, candidate))) problem(file, `提到的仓库路径不存在：${candidate}`);
  }
}

function checkCommands(file, text, known) {
  for (const match of text.matchAll(/verify\.mjs ([^`\n]+)/g)) {
    const words = match[1].trim().split(/\s+/);
    const command = words[0];
    if (command.startsWith('<')) continue;
    if (!known.commands.has(command)) problem(file, `verify.mjs 没有这个命令：${command}`);
    for (const word of words) {
      if (word.startsWith('--') && !known.options.has(word.replace(/[。，,.]+$/, ''))) problem(file, `verify.mjs 不认识这个参数：${word}`);
    }
  }
}

// verify.mjs 认识的命令和参数，从它的源码里读，不另外维护一份
const verifySource = read(path.join(SKILL_DIR, 'scripts', 'verify.mjs'));
const known = {
  commands: new Set(Array.from(verifySource.matchAll(/command === '([a-z]+)'/g), (match) => match[1])),
  options: new Set(Array.from(verifySource.matchAll(/options(?:\.([a-z]+)|\['([a-z-]+)'\])/g), (match) => `--${match[1] ?? match[2]}`)),
};

const skillFile = path.join(SKILL_DIR, 'SKILL.md');
const skill = read(skillFile);
const frontmatter = skill.match(/^---\n([\s\S]*?)\n---\n/);
if (!frontmatter) {
  problem(skillFile, '缺 frontmatter');
} else {
  if (!/^name: verify-plant3d-web$/m.test(frontmatter[1])) problem(skillFile, 'frontmatter 的 name 应为 verify-plant3d-web');
  if (!/^description: \S/m.test(frontmatter[1])) problem(skillFile, 'frontmatter 缺 description');
}
const skillH2 = headings(skill, 2);
for (const name of SKILL_H2) {
  if (!skillH2.includes(name)) problem(skillFile, `缺 H2「${name}」`);
}
checkLinksAndPaths(skillFile, skill);
checkCommands(skillFile, skill, known);

const indexFile = path.join(FEATURES_DIR, 'README.md');
const index = read(indexFile);
checkLinksAndPaths(indexFile, index);
checkCommands(indexFile, index, known);
const indexed = new Set(Array.from(index.matchAll(/\]\(\.\/([^)]+\.md)\)/g), (match) => match[1]));
const featureFiles = fs.readdirSync(FEATURES_DIR).filter((name) => name.endsWith('.md') && name !== 'README.md');
for (const name of featureFiles) {
  if (!indexed.has(name)) problem(indexFile, `索引里没有列出 ${name}`);
}
for (const name of indexed) {
  if (!featureFiles.includes(name)) problem(indexFile, `索引列出了不存在的 ${name}`);
}

for (const name of featureFiles) {
  const file = path.join(FEATURES_DIR, name);
  const text = read(file);
  if (headings(text, 1).length !== 1) problem(file, '应当恰好一个 H1');
  const h2 = headings(text, 2);
  if (JSON.stringify(h2) !== JSON.stringify(FEATURE_H2)) problem(file, `H2 应依次为 ${FEATURE_H2.join(' / ')}，实际是 ${h2.join(' / ')}`);
  const driving = text.split('## Driving it with verify.mjs')[1] ?? '';
  if (!driving.trimStart().startsWith('Preconditions:')) problem(file, '驱动一节应以 Preconditions: 开头');
  const subFeatures = (text.split('## Sub-features')[1] ?? '').split('\n## ')[0];
  if (!/^- `[a-z0-9-]+` /m.test(subFeatures)) problem(file, 'Sub-features 下应有形如 - `编号` 说明 的条目');
  checkLinksAndPaths(file, text);
  checkCommands(file, text, known);
}

if (problems.length) {
  console.error(problems.map((line) => `✗ ${line}`).join('\n'));
  process.exitCode = 1;
} else {
  console.log(`✓ SKILL.md、索引和 ${featureFiles.length} 个功能文件符合约定`);
}
