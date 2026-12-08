#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as prettier from 'prettier';

import { PROVIDER_CATALOG } from '../src/catalog.ts';
import { SETTINGS_SPEC, settingDefault } from '../src/settings.ts';
import { loadClientDefinition } from './helpers/client-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const DOC_PATHS = { zh: join(root, 'docs/configuration.md'), en: join(root, 'docs/configuration.en.md') };

const FIELD_MARKER = 'fields';
const BACKEND_MARKER = 'backends';

const CAPABILITY_TEXT = {
  zh: { search: '搜索', fetch: '抓取' },
  en: { search: 'Search', fetch: 'Fetch' },
};

const FIELD_HEADERS = {
  zh: ['字段', '默认值', '取值范围', '说明'],
  en: ['Field', 'Default', 'Range', 'Description'],
};

const BACKEND_HEADERS = {
  zh: ['后端 id', '显示名', '能力', '档位', '要 Key 吗', '额度', '官网', '注册'],
  en: ['Backend id', 'Display name', 'Capabilities', 'Tier', 'Key required', 'Quota', 'Website', 'Sign up'],
};

const EMPTY_TEXT = { zh: '空', en: 'Empty' };

const RANGE_TEXT = {
  zh: {
    enumSeparator: '、',
    boolean: '`true`、`false`',
    between: (min, max) => `${min}～${max}`,
    atLeast: (min) => `${min} 以上`,
    number: '数值',
    order: '逗号分隔的后端 id',
    credentialRef: '环境变量名',
    string: '字符串',
  },
  en: {
    enumSeparator: ', ',
    boolean: '`true`, `false`',
    between: (min, max) => `${min} to ${max}`,
    atLeast: (min) => `${min} or more`,
    number: 'Number',
    order: 'Comma-separated backend ids',
    credentialRef: 'Environment variable name',
    string: 'String',
  },
};

const KEY_REQUIREMENT = {
  zh: { none: '不需要', optional: '可选', required: '必需', cookie: '必需（Cookie）' },
  en: { none: 'No', optional: 'Optional', required: 'Required', cookie: 'Required (cookie)' },
};

const SHARED_SETTINGS = { zh: (label) => `与${label}共用一组设置`, en: (label) => `Shares settings with ${label}` };

const BACKEND_TABLE_NAMES = {
  zhihu: { zh: '知乎全网搜索', en: 'Zhihu web search' },
  'zhihu-site': { zh: '知乎站内搜索', en: 'Zhihu site search' },
};

const SOURCE_MARKER = 'sources';

const README_PATHS = { zh: join(root, 'README.md'), en: join(root, 'docs/README.en.md') };

const FACTS_MARKER = 'facts';

const FACTS_PATHS = [
  { path: join(root, 'README.md'), lang: 'zh' },
  { path: join(root, 'docs/README.en.md'), lang: 'en' },
  { path: join(root, 'CONTRIBUTING.md'), lang: 'zh' },
  { path: join(root, 'docs/CONTRIBUTING.en.md'), lang: 'en' },
];

const FACTS_TEXT = {
  zh: ({ dsh, node, pnpm }) => `需要 DSH \`${dsh}\`、Node \`${node}\` 和 pnpm ${pnpm}。`,
  en: ({ dsh, node, pnpm }) => `Requires DSH \`${dsh}\`, Node \`${node}\`, and pnpm ${pnpm}.`,
};

const README_SOURCE_ORDER = 'anysearch keenable exa zhihu zhihu-site aihot bing github x bilibili xhs tavily firecrawl crawl4ai http'.split(
  ' ',
);

const README_QUOTA = {
  anysearch: { zh: '1,000 次/日', en: '1,000 requests a day' },
  keenable: { zh: '100,000 次/月', en: '100,000 requests a month' },
  exa: { zh: '每月 $10 额度，注册再送 $10', en: '$10 of credit a month, plus $10 once at sign-up' },
  zhihu: { zh: '5,000 次/天', en: '5,000 requests a day' },
  'zhihu-site': { zh: '5,000 次/天，与全网搜索分开计', en: '5,000 requests a day, counted separately from web search' },
  aihot: { zh: '无需 Key，60 次/分', en: 'No key, 60 requests a minute' },
  bing: { zh: '官网未公布', en: 'Not published' },
  github: { zh: '搜索 10 次/分，抓取 60 次/时', en: '10 searches a minute, 60 fetches an hour' },
  x: { zh: '走网页端限流', en: 'Rate-limited by the website' },
  bilibili: { zh: '走网页端限流', en: 'Rate-limited by the website' },
  xhs: { zh: '走网页端限流，风控最严', en: 'Rate-limited by the website, strict risk control' },
  tavily: { zh: '1,000 credits/月', en: '1,000 credits a month' },
  firecrawl: { zh: '1,000 credits/月，推荐链接注册多送 20,000', en: '1,000 credits a month, 20,000 more through a referral link' },
  crawl4ai: { zh: '1,000 credits/月', en: '1,000 credits a month' },
  http: { zh: '你的机器直接出网', en: 'Your machine connects directly' },
};

const README_HEADERS = {
  zh: ['来源', '搜索', '抓取', '凭据', '额度', '注册'],
  en: ['Source', 'Search', 'Fetch', 'Credentials', 'Quota', 'Sign up'],
};

const README_CREDENTIALS = {
  zh: { none: '不需要', optional: '可选', required: '必需', cookie: '登录态 Cookie' },
  en: { none: 'None', optional: 'Optional', required: 'Required', cookie: 'Login cookie' },
};

const README_AUX = {
  zh: {
    intro: '语义去重要用到硅基流动的向量模型。它不是搜索或抓取的来源，不填也能用，只按网址归并。',
    headers: ['辅助服务', '用途', '凭据', '额度', '注册'],
    row: [
      '硅基流动',
      '语义去重的向量模型',
      '可选',
      '首次实名认证送 ¥16 奖励券（[活动页](https://cloud.siliconflow.cn/me/campaigns/real-name)，至 2026-12-31）',
      '[推荐链接](https://cloud.siliconflow.cn/i/E3nhNFP4)',
    ],
  },
  en: {
    intro:
      'Semantic deduplication uses embedding models from SiliconFlow. It is not a search or fetch source. Without a key, results are merged by URL only.',
    headers: ['Optional service', 'Used for', 'Credentials', 'Quota', 'Sign up'],
    row: [
      'SiliconFlow',
      'Embeddings for semantic deduplication',
      'Optional',
      'A ¥16 coupon after your first real-name verification ([campaign page](https://cloud.siliconflow.cn/me/campaigns/real-name), until 2026-12-31)',
      '[Referral link](https://cloud.siliconflow.cn/i/E3nhNFP4)',
    ],
  },
};

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function localeBlock(source, marker) {
  const lines = source.split(/\r?\n/u);
  const start = lines.findIndex((line) => line.trim().startsWith(marker));
  if (start < 0) throw new Error(`gen-doc-tables: cannot find "${marker}" in src/client/index.ts`);
  let end = -1;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '};') {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error(`gen-doc-tables: cannot find the end of "${marker}"`);
  const first = lines[start].slice(lines[start].indexOf('{'));
  const last = lines[end].slice(0, lines[end].lastIndexOf('}') + 1);
  return vm.runInNewContext(`(${[first, ...lines.slice(start + 1, end), last].join('\n')})`);
}

function localeHelp() {
  const source = readFileSync(join(root, 'src/client/index.ts'), 'utf8');
  return { en: localeBlock(source, 'const en = {'), zh: localeBlock(source, 'const zh = {') };
}

function cell(text) {
  return String(text).replace(/\r?\n/gu, ' ').replace(/\\/gu, '\\\\').replace(/\|/gu, '\\|').trim();
}

function formatDefault(spec, lang) {
  const value = settingDefault(spec);
  if (Array.isArray(value)) return value.length === 0 ? EMPTY_TEXT[lang] : `\`${value.join(',')}\``;
  if (typeof value === 'boolean') return `\`${value}\``;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value === '' ? EMPTY_TEXT[lang] : `\`${value}\``;
  return String(value);
}

function formatRange(spec, lang) {
  const text = RANGE_TEXT[lang];
  switch (spec.kind) {
    case 'enum':
    case 'failure-classes':
      return spec.values.map((value) => `\`${value}\``).join(text.enumSeparator);
    case 'boolean':
      return text.boolean;
    case 'number':
      if (spec.min !== undefined && spec.max !== undefined) return text.between(spec.min, spec.max);
      if (spec.min !== undefined) return text.atLeast(spec.min);
      return text.number;
    case 'order':
      return text.order;
    case 'string':
      return spec.role === 'credential-ref' ? text.credentialRef : text.string;
    default:
      return '';
  }
}

function markdown(headers, rows) {
  const head = `| ${headers.join(' | ')} |`;
  const divider = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.join(' | ')} |`);
  return [head, divider, ...body].join('\n');
}

function helpText(map, spec) {
  const key = `h${capitalize(spec.key)}`;
  const text = map[key];
  if (typeof text !== 'string') throw new Error(`gen-doc-tables: no help text ${key} for ${spec.key}`);
  return text;
}

function fieldTable(map, lang) {
  const rows = SETTINGS_SPEC.map((spec) => [
    `\`${spec.key}\``,
    formatDefault(spec, lang),
    cell(formatRange(spec, lang)),
    cell(helpText(map, spec)),
  ]);
  return markdown(FIELD_HEADERS[lang], rows);
}

function backendFor(provider, backendsById) {
  if (backendsById.has(provider.id)) return backendsById.get(provider.id);
  const sibling = PROVIDER_CATALOG.find((entry) => entry.id !== provider.id && entry.settingsKey === provider.settingsKey);
  const backend = sibling === undefined ? undefined : backendsById.get(sibling.id);
  if (backend === undefined) {
    throw new Error(`gen-doc-tables: provider "${provider.id}" has no matching backend in client.BACKENDS`);
  }
  return backend;
}

function displayName(provider, map, backendsById, lang) {
  const tableName = BACKEND_TABLE_NAMES[provider.id];
  if (tableName !== undefined) return tableName[lang];
  const direct = backendsById.get(provider.id);
  if (direct !== undefined) return map[direct.labelKey];
  return SHARED_SETTINGS[lang](map[backendFor(provider, backendsById).labelKey]);
}

function localized(value, lang) {
  return typeof value === 'string' ? value : (value?.[lang] ?? '');
}

function keyRequirement(provider, backendsById, lang) {
  const backend = backendFor(provider, backendsById);
  if (backend.keyKind === 'none') return KEY_REQUIREMENT[lang].none;
  if (backend.keyKind === 'optional') return KEY_REQUIREMENT[lang].optional;
  if (backend.keyKind === 'required') return backend.special === 'cookie' ? KEY_REQUIREMENT[lang].cookie : KEY_REQUIREMENT[lang].required;
  throw new Error(`gen-doc-tables: provider "${provider.id}" has an unknown keyKind "${backend.keyKind}"`);
}

function capabilityText(provider, lang) {
  return provider.capabilities
    .filter((capability) => CAPABILITY_TEXT[lang][capability] !== undefined)
    .map((capability) => CAPABILITY_TEXT[lang][capability])
    .join(lang === 'zh' ? '、' : ', ');
}

function signupCell(provider, lang) {
  const label = localized(provider.signupLabel, lang);
  return provider.signupUrl === null ? label : `[${label}](${provider.signupUrl})`;
}

function backendTable(map, client, lang) {
  const backendsById = new Map(client.BACKENDS.map((backend) => [backend.id, backend]));
  const rows = PROVIDER_CATALOG.map((provider) => [
    `\`${provider.id}\``,
    cell(displayName(provider, map, backendsById, lang)),
    cell(capabilityText(provider, lang)),
    provider.tier,
    cell(keyRequirement(provider, backendsById, lang)),
    cell(localized(provider.quota, lang)),
    cell(localized(provider.website, lang)),
    cell(signupCell(provider, lang)),
  ]);
  return markdown(BACKEND_HEADERS[lang], rows);
}

function replaceRegion(source, name, body) {
  const startMarker = `<!-- gen:${name} start -->`;
  const endMarker = `<!-- gen:${name} end -->`;
  const startAt = source.indexOf(startMarker);
  const endAt = source.indexOf(endMarker);
  if (startAt < 0 || endAt < 0) throw new Error(`gen-doc-tables: missing region markers for "${name}"`);
  const bodyStart = source.indexOf('\n', startAt) + 1;
  const endLineStart = source.lastIndexOf('\n', endAt) + 1;
  return `${source.slice(0, bodyStart)}${body}\n${source.slice(endLineStart)}`;
}

export function renderTables(source, lang = 'zh') {
  const maps = localeHelp();
  const map = maps[lang];
  if (map === undefined) throw new Error(`gen-doc-tables: no "${lang}" locale in src/client/index.ts`);
  const client = loadClientDefinition();
  const withFields = replaceRegion(source, FIELD_MARKER, fieldTable(map, lang));
  return replaceRegion(withFields, BACKEND_MARKER, backendTable(map, client, lang));
}

function readmeRow(provider, map, backendsById, lang) {
  const backend = backendFor(provider, backendsById);
  const kind = backend.special === 'cookie' ? 'cookie' : backend.keyKind;
  const name = provider.id === 'x' ? 'X' : (BACKEND_TABLE_NAMES[provider.id]?.[lang] ?? map[backend.labelKey]);
  const label = localized(provider.signupLabel, lang);
  const signup = provider.signupUrl === null ? label : `[${label}](${provider.signupUrl})`;
  const marks = ['search', 'fetch'].map((capability) => (provider.capabilities.includes(capability) ? '✓' : ''));
  return [cell(name), ...marks, cell(README_CREDENTIALS[lang][kind]), cell(README_QUOTA[provider.id][lang]), cell(signup)];
}

function readmeTable(map, client, lang) {
  const backendsById = new Map(client.BACKENDS.map((backend) => [backend.id, backend]));
  const rows = README_SOURCE_ORDER.map((id) =>
    readmeRow(
      PROVIDER_CATALOG.find((entry) => entry.id === id),
      map,
      backendsById,
      lang,
    ),
  );
  return markdown(README_HEADERS[lang], rows);
}

export function renderReadme(source, lang) {
  const aux = README_AUX[lang];
  const auxTable = markdown(aux.headers, [aux.row]);
  return replaceRegion(
    source,
    SOURCE_MARKER,
    `${readmeTable(localeHelp()[lang], loadClientDefinition(), lang)}\n\n${aux.intro}\n\n${auxTable}`,
  );
}

function hasRegion(source) {
  return source.includes(`<!-- gen:${SOURCE_MARKER} start -->`);
}

function hasFacts(source) {
  return source.includes(`<!-- gen:${FACTS_MARKER} start -->`);
}

function environmentFacts() {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const read = (field, value) => {
    if (typeof value !== 'string' || value === '') throw new Error(`gen-doc-tables: package.json has no ${field}`);
    return value;
  };
  return {
    dsh: read('dsh.engines.dsh', manifest.dsh?.engines?.dsh),
    node: read('engines.node', manifest.engines?.node),
    pnpm: read('packageManager', manifest.packageManager?.replace(/^pnpm@/u, '')),
  };
}

export function renderFacts(source, lang) {
  const text = FACTS_TEXT[lang];
  if (text === undefined) throw new Error(`gen-doc-tables: no "${lang}" facts text`);
  return replaceRegion(source, FACTS_MARKER, text(environmentFacts()));
}

function splitLines(text) {
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function unifiedDiff(before, after, beforeLabel, afterLabel, context = 3) {
  const a = splitLines(before);
  const b = splitLines(after);
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: ' ', text: a[i], a: i + 1, b: j + 1 });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ type: '-', text: a[i], a: i + 1 });
      i += 1;
    } else {
      ops.push({ type: '+', text: b[j], b: j + 1 });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: '-', text: a[i], a: i + 1 });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: '+', text: b[j], b: j + 1 });
    j += 1;
  }
  const changed = ops.map((op, index) => (op.type === ' ' ? -1 : index)).filter((index) => index >= 0);
  if (changed.length === 0) return '';
  const hunks = [];
  let start = Math.max(0, changed[0] - context);
  let stop = Math.min(ops.length - 1, changed[0] + context);
  for (const index of changed.slice(1)) {
    if (index - context <= stop + 1) {
      stop = Math.min(ops.length - 1, index + context);
    } else {
      hunks.push([start, stop]);
      start = Math.max(0, index - context);
      stop = Math.min(ops.length - 1, index + context);
    }
  }
  hunks.push([start, stop]);
  const out = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  for (const [hunkStart, hunkStop] of hunks) {
    const slice = ops.slice(hunkStart, hunkStop + 1);
    const oldStart = slice.find((op) => op.a !== undefined)?.a ?? 0;
    const newStart = slice.find((op) => op.b !== undefined)?.b ?? 0;
    const oldCount = slice.filter((op) => op.type !== '+').length;
    const newCount = slice.filter((op) => op.type !== '-').length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) out.push(`${op.type}${op.text}`);
  }
  return out.join('\n');
}

async function formatDoc(text, path) {
  const options = await prettier.resolveConfig(path);
  return prettier.format(text, { ...options, filepath: path });
}

async function write(lang) {
  const path = DOC_PATHS[lang];
  const source = readFileSync(path, 'utf8');
  const formatted = await formatDoc(renderTables(source, lang), path);
  writeFileSync(path, formatted);
  console.log(`docs:gen 已写入 ${basename(path)}（字段表 ${SETTINGS_SPEC.length} 行，后端表 ${PROVIDER_CATALOG.length} 行，lang=${lang}）`);
}

async function writeReadme(lang) {
  const path = README_PATHS[lang];
  const source = readFileSync(path, 'utf8');
  if (!hasRegion(source)) return;
  writeFileSync(path, await formatDoc(renderReadme(source, lang), path));
  console.log(`docs:gen 已写入 ${basename(path)}（来源表 ${README_SOURCE_ORDER.length} 行，lang=${lang}）`);
}

async function checkReadme(lang) {
  const path = README_PATHS[lang];
  const source = readFileSync(path, 'utf8');
  if (!hasRegion(source)) return;
  const formatted = await formatDoc(renderReadme(source, lang), path);
  const current = await formatDoc(source, path);
  if (current === formatted) return console.log(`docs:check ok：${basename(path)} 来源表与代码一致`);
  console.error(`docs:check 失败：${basename(path)} 生成结果与文档不一致（下面 - 是当前文档，+ 是代码生成）`);
  console.error(unifiedDiff(current, formatted, basename(path), '代码生成结果'));
  process.exitCode = 1;
}

async function writeFacts(entry) {
  const source = readFileSync(entry.path, 'utf8');
  if (!hasFacts(source)) return;
  writeFileSync(entry.path, await formatDoc(renderFacts(source, entry.lang), entry.path));
  console.log(`docs:gen 已写入 ${basename(entry.path)}（环境事实行，lang=${entry.lang}）`);
}

async function checkFacts(entry) {
  const path = entry.path;
  const source = readFileSync(path, 'utf8');
  if (!hasFacts(source)) return;
  const formatted = await formatDoc(renderFacts(source, entry.lang), path);
  const current = await formatDoc(source, path);
  if (current === formatted) return console.log(`docs:check ok：${basename(path)} 环境事实行与 package.json 一致`);
  console.error(`docs:check 失败：${basename(path)} 环境事实行与 package.json 不一致（下面 - 是当前文档，+ 是 package.json 生成）`);
  console.error(unifiedDiff(current, formatted, basename(path), 'package.json 生成结果'));
  process.exitCode = 1;
}

async function check(lang) {
  const path = DOC_PATHS[lang];
  if (!existsSync(path)) {
    console.error(`docs:check 失败：找不到 ${basename(path)}`);
    process.exitCode = 1;
    return;
  }
  const source = readFileSync(path, 'utf8');
  const formatted = await formatDoc(renderTables(source, lang), path);
  const current = await formatDoc(source, path);
  if (current === formatted) {
    console.log(`docs:check ok：${basename(path)} 字段表与后端表与代码一致`);
    return;
  }
  console.error(`docs:check 失败：生成结果与 ${basename(path)} 不一致（下面 - 是当前文档，+ 是代码生成）`);
  console.error(unifiedDiff(current, formatted, basename(path), '代码生成结果'));
  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const langArg = args.find((arg) => arg.startsWith('--lang='));
  const langs = langArg === undefined ? ['zh', 'en'] : [langArg.slice('--lang='.length)];
  if (args.includes('--write')) {
    for (const lang of langs) await write(lang);
    await writeReadme('zh');
    await writeReadme('en');
    for (const entry of FACTS_PATHS) await writeFacts(entry);
    return;
  }
  if (args.includes('--check')) {
    for (const lang of langs) await check(lang);
    await checkReadme('zh');
    await checkReadme('en');
    for (const entry of FACTS_PATHS) await checkFacts(entry);
    if (process.exitCode === 1) console.error('生成区由代码产出：跑 pnpm docs:gen 重新生成，别手改生成的表。');
    return;
  }
  console.error('用法：node scripts/gen-doc-tables.mjs --write | --check [--lang=zh|en]');
  process.exitCode = 2;
}

const entry = process.argv[1] === undefined ? null : resolve(process.argv[1]);
if (entry !== null && entry === fileURLToPath(import.meta.url)) await main();
