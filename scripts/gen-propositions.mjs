#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { format } from 'prettier';

import { idsByOwner } from './check-invariant-ids.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIST_FILE = 'PROPOSITIONS.md';
const LABEL_FILE = 'scripts/proposition-labels.json';
const PENDING = '（待补）';
const ID = /^([A-Z]+)(\d*)(.*)$/u;
const WRITE_FLAG = '--write';
const CHECK_FLAG = '--check';

function idRank(id) {
  const match = ID.exec(id);
  if (match === null) return [id, -1, ''];
  return [match[1], match[2] === '' ? -1 : Number(match[2]), match[3]];
}
export function orderIds(ids) {
  return [...ids].sort((one, other) => {
    const [prefixA, numberA, restA] = idRank(one);
    const [prefixB, numberB, restB] = idRank(other);
    if (prefixA !== prefixB) return prefixA < prefixB ? -1 : 1;
    if (numberA !== numberB) return numberA < numberB ? -1 : 1;
    return restA < restB ? -1 : restA > restB ? 1 : 0;
  });
}
export function loadLabels(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${LABEL_FILE} 不是合法 JSON：${String(error.message).split('\n')[0]}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${LABEL_FILE} 必须是一个编号到一句话的对象`);
  }
  const labels = new Map();
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw new Error(`${LABEL_FILE} 里 ${id} 的说明不是字符串`);
    const label = value.trim();
    if (label === '') throw new Error(`${LABEL_FILE} 里 ${id} 的说明是空的`);
    if (label === PENDING) throw new Error(`${LABEL_FILE} 里 ${id} 写了待补，没写说明就不必登记`);
    if (label.includes('|') || label.includes('\n')) throw new Error(`${LABEL_FILE} 里 ${id} 的说明不能带竖线或换行`);
    labels.set(id, label);
  }
  if (labels.size === 0) throw new Error(`${LABEL_FILE} 一条说明都没有，清单会整张是待补`);
  return labels;
}
export function buildRows(owners, labels) {
  const rows = [];
  const seen = new Map();
  for (const [owner, ids] of owners) {
    for (const id of ids) {
      if (seen.has(id)) throw new Error(`编号 ${id} 同时登记在 ${seen.get(id)} 与 ${owner}`);
      seen.set(id, owner);
      rows.push({ id, owner, label: labels.get(id) ?? PENDING });
    }
  }
  if (rows.length === 0) throw new Error('一个用例编号都没扫到，命题清单会是一张空表');
  const unknown = [...labels.keys()].filter((id) => !seen.has(id));
  if (unknown.length > 0) {
    throw new Error(`${LABEL_FILE} 里有没人登记的编号：${unknown.join(', ')}；删掉或改成真实编号`);
  }
  return rows.sort((one, other) => {
    const ordered = orderIds([one.id, other.id]);
    return ordered[0] === one.id ? -1 : 1;
  });
}
function countOf(rows) {
  const pending = rows.filter((row) => row.label === PENDING).length;
  return { total: rows.length, written: rows.length - pending, pending };
}
export function renderPropositions(rows) {
  const { total, written, pending } = countOf(rows);
  const lines = [
    '# 命题清单',
    '',
    '由 `scripts/gen-propositions.mjs` 从门禁脚本里的用例编号与 `scripts/proposition-labels.json` 生成，不要手改。',
    '改了说明或增删用例后跑 `node scripts/gen-propositions.mjs --write` 重新生成。',
    '`pnpm docs:check` 会用 `--check` 验新鲜度。',
    '',
    `共 ${total} 条命题：手写说明 ${written} 条，待补 ${pending} 条。待补条数只降不升，新加用例必须同时补一句说明。`,
    '要查一个文件依赖谁，见[代码地图](CODE-MAP.md)。',
    '',
    '| 编号 | 说明 | 所在脚本 |',
    '| --- | --- | --- |',
    ...rows.map((row) => `| ${row.id} | ${row.label} | ${row.owner} |`),
    '',
  ];
  return lines.join('\n');
}
export function parseCounts(text) {
  const total = /共\s*(\d+)\s*条命题/u.exec(text);
  const written = /手写说明\s*(\d+)\s*条/u.exec(text);
  const pending = /待补\s*(\d+)\s*条/u.exec(text);
  if (total === null || written === null || pending === null) return null;
  return { total: Number(total[1]), written: Number(written[1]), pending: Number(pending[1]) };
}
function idsIn(text) {
  const ids = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!line.startsWith('|')) continue;
    const first = line.split('|')[1] ?? '';
    const id = first.trim();
    if (id !== '' && id !== '编号' && !/^-+$/u.test(id)) ids.push(id);
  }
  return ids;
}
export function freshProblem(current, generated, rows) {
  if (current === null) return `${LIST_FILE} 不存在，先跑 node scripts/gen-propositions.mjs ${WRITE_FLAG}`;
  const recorded = parseCounts(current);
  if (recorded === null) return `${LIST_FILE} 的生成头读不到条数，先跑 node scripts/gen-propositions.mjs ${WRITE_FLAG} 重新生成`;
  const wanted = countOf(rows);
  if (wanted.pending > recorded.pending) {
    const before = new Set(idsIn(current));
    const fresh = rows.filter((row) => !before.has(row.id) && row.label === PENDING).map((row) => row.id);
    return `待补条数从 ${recorded.pending} 涨到 ${wanted.pending}：新加的用例 ${fresh.join(', ')} 还没有一句话说明，先补 ${LABEL_FILE} 再生成`;
  }
  if (wanted.pending < recorded.pending) {
    return `待补条数从 ${recorded.pending} 降到 ${wanted.pending}，先跑 node scripts/gen-propositions.mjs ${WRITE_FLAG} 重新生成`;
  }
  if (current !== generated) {
    const currentLines = current.split(/\r?\n/u);
    const generatedLines = generated.split(/\r?\n/u);
    const at = currentLines.findIndex((line, index) => line !== generatedLines[index]);
    return `${LIST_FILE} 与生成结果不一致${at >= 0 ? `（首处不同在第 ${at + 1} 行）` : ''}，先跑 node scripts/gen-propositions.mjs ${WRITE_FLAG} 重新生成`;
  }
  return null;
}

async function generatedText() {
  const owners = await idsByOwner(ROOT);
  const labels = loadLabels(readFileSync(join(ROOT, LABEL_FILE), 'utf8'));
  const rows = buildRows(owners, labels);
  return { text: await format(renderPropositions(rows), { filepath: join(ROOT, LIST_FILE) }), rows };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const { text, rows } = await generatedText();
  const { total, written, pending } = countOf(rows);
  if (args.includes(WRITE_FLAG)) {
    writeFileSync(join(ROOT, LIST_FILE), text);
    console.log(`propositions: wrote ${LIST_FILE} (${total} 条，手写 ${written}，待补 ${pending})`);
  } else if (args.includes(CHECK_FLAG)) {
    const path = join(ROOT, LIST_FILE);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const problem = freshProblem(current, text, rows);
    if (problem !== null) {
      console.log(`propositions: ${problem}`);
      process.exitCode = 1;
    } else {
      console.log(`propositions: ${LIST_FILE} is up to date (${total} 条，手写 ${written}，待补 ${pending})`);
    }
  } else {
    console.error(`用法：node scripts/gen-propositions.mjs ${WRITE_FLAG} | ${CHECK_FLAG}`);
    process.exitCode = 2;
  }
}
