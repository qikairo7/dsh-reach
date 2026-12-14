#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as prettier from 'prettier';

import { PROVIDER_CATALOG, providerEntry } from '../src/catalog.ts';
import { en, zh, fieldHintKey, fieldLabelKey } from '../src/client/locale.ts';
import { SEARCH_ROLES } from '../src/roles.ts';
import { DEFAULT_SETTINGS, SETTINGS_SPEC, settingDefault } from '../src/settings.ts';
import { loadClientDefinition } from './helpers/client-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const DOC_PATHS = { zh: join(root, 'docs/CONFIGURATION.md') };
const SAFETY_PATHS = { zh: join(root, 'docs/requirements/SAFETY.md') };

const FIELD_MARKER = 'fields';
const BACKEND_MARKER = 'backends';
const ROLE_MARKER = 'roles';

const CAPABILITY_TEXT = {
  zh: { search: '搜索', fetch: '抓取' },
  en: { search: 'Search', fetch: 'Fetch' },
};

const FIELD_HEADERS = {
  zh: ['字段', '默认值', '取值范围', '说明'],
  en: ['Field', 'Default', 'Range', 'Description'],
};

const BACKEND_HEADERS = {
  zh: ['后端 id', '显示名', '能力', '要 Key 吗', '免费边界', '官网', '注册'],
  en: ['Backend id', 'Display name', 'Capabilities', 'Key required', 'Free boundary', 'Website', 'Sign up'],
};

const ROLE_HEADERS = {
  zh: ['语言', '意图', '质量模式并行集合', '快速模式前缀'],
  en: ['Language', 'Intent', 'Quality mode set', 'Fast mode prefix'],
};

const ROLE_TEXT = {
  zh: {
    language: { zh: '中文', en: '英文' },
    intent: { general: '通用', technical: '技术', news: '新闻', 'ai-news': 'AI 新闻' },
    inherit: '沿用设置层顺序',
  },
  en: {
    language: { zh: 'Chinese', en: 'English' },
    intent: { general: 'General', technical: 'Tech', news: 'News', 'ai-news': 'AI news' },
    inherit: 'Follows the settings order',
  },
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

const FACTS_MARKER = 'facts';

const FACTS_PATHS = [{ path: join(root, 'README.md'), lang: 'zh' }];

const FACTS_TEXT = {
  zh: ({ dsh, node, pnpm }) => `需要 DSH \`${dsh}\`、Node \`${node}\` 和 pnpm ${pnpm}。`,
  en: ({ dsh, node, pnpm }) => `Requires DSH \`${dsh}\`, Node \`${node}\`, and pnpm ${pnpm}.`,
};

const HOST_MARKER = 'hosts';

const SAFETY_HEADERS = {
  zh: ['第三方主机', '发什么', '什么时候发'],
  en: ['Third-party host', 'What the plugin sends', 'When it sends'],
};

const SAFETY_HOST_TEXT = {
  'api.anysearch.com': {
    zh: { sends: '查询词（含垂直 tag、区域与语言参数）、抓取网址', when: '后端参与搜索或抓取路由时' },
    en: {
      sends: 'Query terms (including vertical tag, region, and language parameters), fetch URLs',
      when: 'When the backend takes part in search or fetch routing',
    },
  },
  'api.keenable.ai': {
    zh: {
      sends: '查询词、抓取网址；存 Key 时先发官方 usage 与 billing 只读查询，逐槽点查额度时只发余额请求',
      when: '搜索或抓取路由选中时，或用户点击对应槽查额度时；带 Key 时先核对官方月度免费额度，确认充足才发送业务凭据，否则走公开免密钥路径',
    },
    en: {
      sends:
        'Query terms and fetch URLs; with a stored key, official usage and billing read-only checks first, and a balance request only for a slot quota check',
      when: 'When search or fetch routing selects it, or after the user checks that slot; with a key it first verifies the official monthly free allowance and sends business credentials only when sufficient, otherwise it uses the public keyless path',
    },
  },
  'mcp.exa.ai': {
    zh: { sends: '查询词、抓取网址、MCP 会话头', when: 'Exa MCP 被搜索或云端抓取路由选中时' },
    en: {
      sends: 'Query terms, fetch URLs, MCP session headers',
      when: 'When Exa MCP takes part in search or cloud-fetch routing',
    },
  },
  'api.tavily.com': {
    zh: {
      sends: '查询词（含域名限定与新闻参数）、抓取网址',
      when: '搜索或抓取路由轮到 Tavily 时，以及官方文档补充、新闻时效补充；存有 Key 时先查官方 usage，确认免费额度才带 Authorization 发送，条件不足走官方 keyless 通路且不带 Authorization',
    },
    en: {
      sends: 'Query terms (including domain filters and news parameters), fetch URLs',
      when: 'When search or fetch routing reaches Tavily, and for official-document supplementation and news-recency supplementation; with a stored key it first checks official usage and sends Authorization only for proven free credits, otherwise it takes the keyless route without Authorization',
    },
  },
  'api.firecrawl.dev': {
    zh: {
      sends: '查询词、抓取网址',
      when: '搜索或抓取路由轮到 Firecrawl 时；没存 Key 时走官方 keyless 通路，请求不带 Authorization，按 IP 限流',
    },
    en: {
      sends: 'Query terms, fetch URLs',
      when: 'When search or fetch routing reaches Firecrawl; without a stored key it takes the official keyless route, sends no Authorization header, and is rate-limited by IP',
    },
  },
  'api.crawl4ai.com': {
    zh: {
      sends: '抓取网址或搜索词、一个秒级超时上限；逐槽点查额度时只发余额请求',
      when: '自动搜索与抓取始终跳过 Crawl4AI；仅用户点击对应槽查额度时，发送官方只读余额请求',
    },
    en: {
      sends: 'The fetch URL or search query and a timeout ceiling; a balance request only for a slot quota check',
      when: 'Automatic search and fetch always skip Crawl4AI; the official read-only balance endpoint runs only after the user checks that slot',
    },
  },
  'developer.zhihu.com': {
    zh: { sends: '查询词（含站点限定）、额度查询', when: '搜索路由轮到知乎时' },
    en: { sends: 'Query terms (including site filters), quota queries', when: 'When search routing reaches Zhihu' },
  },
  'geocoding-api.open-meteo.com': {
    zh: { sends: '天气查询里抽出的城市名', when: '查询被识别为天气时' },
    en: { sends: 'The city name taken from a weather query', when: 'When a query is recognized as weather' },
  },
  'api.open-meteo.com': {
    zh: { sends: '经纬度与时区', when: '同上' },
    en: { sends: 'Latitude and longitude, time zone', when: 'As above' },
  },
  'open.er-api.com': {
    zh: { sends: '币种代码', when: '查询被识别为汇率时' },
    en: { sends: 'Currency codes', when: 'When a query is recognized as a currency conversion' },
  },
  'api.frankfurter.app': {
    zh: { sends: '币种代码', when: '汇率主源不可用时' },
    en: { sends: 'Currency codes', when: 'When the primary exchange-rate source is unavailable' },
  },
  'example.com': {
    zh: { sends: '空探针（抓取体检的目标网址）', when: '插件详情页的设置区对 `http` 点“验证”时' },
    en: {
      sends: 'An empty probe (the target URL for the fetch check)',
      when: 'When you click **Validate** for `http` on the settings page',
    },
  },
};

const SAFETY_REQUESTED_URL = {
  zh: { host: '你要求的那个网址本身', sends: '该网址与请求头', when: '抓取轮到直连 HTTP 后端时' },
  en: {
    host: 'The URL you requested',
    sends: 'That URL and the request headers',
    when: 'When fetch routing reaches the direct HTTP backend',
  },
};

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const locales = { en, zh };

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
  const key = fieldHintKey(spec.key);
  const text = map[key];
  if (typeof text !== 'string') throw new Error(`gen-doc-tables: no help text ${key} for ${spec.key}`);
  return text;
}

function fieldTable(map, lang) {
  const rows = SETTINGS_SPEC.filter(
    (spec) => typeof map[fieldLabelKey(spec.key)] === 'string' && typeof map[fieldHintKey(spec.key)] === 'string',
  ).map((spec) => [`\`${spec.key}\``, formatDefault(spec, lang), cell(formatRange(spec, lang)), cell(helpText(map, spec))]);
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

function hostOf(url) {
  return new URL(url).hostname;
}

function sourceFiles() {
  return readdirSync(join(root, 'src'), { recursive: true })
    .filter((entry) => entry.endsWith('.ts'))
    .map((entry) => join(root, 'src', entry));
}

function literalConstants(text) {
  return new Map(
    [...text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(['"])(https:\/\/[^'"]+)\2/gu)].map((match) => [match[1], match[3]]),
  );
}

function hostsFromRequestCalls(text) {
  const constants = literalConstants(text);
  const hosts = new Set();
  const pattern =
    /\b(?:requestJSON|requestText)\s*(?:<[^;{}]*?>)?\s*\(\s*(?:(['"])(https:\/\/[^'"]+)\1|`(https:\/\/[^`]+)`|([A-Za-z_$][\w$]*))/gu;
  for (const match of text.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? constants.get(match[4]);
    if (value === undefined) continue;
    hosts.add(hostOf(value));
  }
  return hosts;
}

function configuredRequestHosts() {
  const hosts = new Set();
  for (const provider of PROVIDER_CATALOG) {
    const file = join(root, 'src/providers', `${provider.id}.ts`);
    if (!existsSync(file)) continue;
    const source = readFileSync(file, 'utf8');
    if (!source.includes('config.baseURL')) continue;
    const settingsKey = providerEntry(provider.id)?.settingsKey ?? provider.id;
    const baseURL = DEFAULT_SETTINGS[settingsKey]?.baseURL;
    if (typeof baseURL === 'string') hosts.add(hostOf(baseURL));
  }
  return hosts;
}

export function outboundHosts() {
  const hosts = configuredRequestHosts();
  for (const file of sourceFiles()) {
    for (const host of hostsFromRequestCalls(readFileSync(file, 'utf8'))) hosts.add(host);
  }
  const probe = readFileSync(join(root, 'src/probe.ts'), 'utf8');
  for (const match of probe.matchAll(/https:\/\/([A-Za-z0-9.-]+)/gu)) hosts.add(match[1]);
  return hosts;
}

function safetyHosts() {
  const known = outboundHosts();
  const missing = [...known].filter((host) => !Object.hasOwn(SAFETY_HOST_TEXT, host));
  const extra = Object.keys(SAFETY_HOST_TEXT).filter((host) => !known.has(host));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `gen-doc-tables: outbound hosts and host descriptions differ: missing ${missing.join(', ') || 'none'}, extra ${extra.join(', ') || 'none'}`,
    );
  }
  return Object.keys(SAFETY_HOST_TEXT);
}

function safetyTable(lang) {
  const rows = safetyHosts().map((host) => {
    const entry = SAFETY_HOST_TEXT[host];
    if (entry === undefined) throw new Error(`gen-doc-tables: no "${lang}" row text for ${host}`);
    return [`\`${host}\``, cell(entry[lang].sends), cell(entry[lang].when)];
  });
  const tail = SAFETY_REQUESTED_URL[lang];
  if (tail === undefined) throw new Error(`gen-doc-tables: no "${lang}" row text for the requested URL`);
  rows.push([cell(tail.host), cell(tail.sends), cell(tail.when)]);
  return markdown(SAFETY_HEADERS[lang], rows);
}

function roleTable(lang) {
  const text = ROLE_TEXT[lang];
  if (text === undefined) throw new Error(`gen-doc-tables: no "${lang}" role labels`);
  const rows = [];
  for (const language of Object.keys(SEARCH_ROLES)) {
    const languageLabel = text.language[language] ?? language;
    for (const [intent, row] of Object.entries(SEARCH_ROLES[language])) {
      const intentLabel = text.intent[intent] ?? capitalize(intent);
      rows.push([
        languageLabel,
        intentLabel,
        `\`${row.quality.join(',')}\``,
        row.fast === null ? text.inherit : `\`${row.fast.join(',')}\``,
      ]);
    }
  }
  return markdown(ROLE_HEADERS[lang], rows);
}

export function renderTables(source, lang = 'zh') {
  const map = locales[lang];
  if (map === undefined) throw new Error(`gen-doc-tables: no "${lang}" locale in src/client/locale.ts`);
  const client = loadClientDefinition();
  const withFields = replaceRegion(source, FIELD_MARKER, fieldTable(map, lang));
  const withBackends = replaceRegion(withFields, BACKEND_MARKER, backendTable(map, client, lang));
  return replaceRegion(withBackends, ROLE_MARKER, roleTable(lang));
}

export function renderSafety(source, lang = 'zh') {
  return replaceRegion(source, HOST_MARKER, safetyTable(lang));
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
    dsh: read('engines.dsh', manifest.engines?.dsh),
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

function docTargets(lang) {
  return [
    {
      path: DOC_PATHS[lang],
      render: (source) => renderTables(source, lang),
      reportMissing: true,
      checked: '字段表、后端表与角色表与代码一致',
      mismatch: (name) => `生成结果与 ${name} 不一致（下面 - 是当前文档，+ 是代码生成）`,
      diffLabel: '代码生成结果',
      written: (name) =>
        `docs:gen 已写入 ${name}（字段表 ${fieldTable(locales[lang], lang).split('\n').length - 2} 行，后端表 ${PROVIDER_CATALOG.length} 行，角色表，lang=${lang}）`,
    },
    {
      path: SAFETY_PATHS[lang],
      render: (source) => renderSafety(source, lang),
      reportMissing: true,
      checked: '出网主机表与代码一致',
      mismatch: (name) => `生成结果与 ${name} 不一致（下面 - 是当前文档，+ 是代码生成）`,
      diffLabel: '代码生成结果',
      written: (name) => `docs:gen 已写入 ${name}（出网主机表 ${safetyHosts().length + 1} 行，lang=${lang}）`,
    },
    ...FACTS_PATHS.map((entry) => ({
      path: entry.path,
      render: (source) => renderFacts(source, entry.lang),
      skip: (source) => !hasFacts(source),
      checked: '环境事实行与 package.json 一致',
      mismatch: (name) => `${name} 环境事实行与 package.json 不一致（下面 - 是当前文档，+ 是 package.json 生成）`,
      diffLabel: 'package.json 生成结果',
      written: (name) => `docs:gen 已写入 ${name}（环境事实行，lang=${entry.lang}）`,
    })),
  ];
}

async function syncDoc(target, mode) {
  if (mode === 'check' && target.reportMissing && !existsSync(target.path)) {
    console.error(`docs:check 失败：找不到 ${basename(target.path)}`);
    process.exitCode = 1;
    return;
  }
  const source = readFileSync(target.path, 'utf8');
  if (target.skip?.(source)) return;
  const formatted = await formatDoc(target.render(source), target.path);
  if (mode === 'write') {
    writeFileSync(target.path, formatted);
    console.log(target.written(basename(target.path)));
    return;
  }
  const current = await formatDoc(source, target.path);
  if (current === formatted) {
    console.log(`docs:check ok：${basename(target.path)} ${target.checked}`);
    return;
  }
  console.error(`docs:check 失败：${target.mismatch(basename(target.path))}`);
  console.error(unifiedDiff(current, formatted, basename(target.path), target.diffLabel));
  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const langArg = args.find((arg) => arg.startsWith('--lang='));
  if (langArg !== undefined && langArg !== '--lang=zh') {
    console.error('只生成中文文档');
    process.exitCode = 2;
    return;
  }
  const langs = langArg === undefined ? ['zh'] : [langArg.slice('--lang='.length)];
  if (args.includes('--write')) {
    for (const lang of langs) for (const target of docTargets(lang)) await syncDoc(target, 'write');
    return;
  }
  if (args.includes('--check')) {
    for (const lang of langs) for (const target of docTargets(lang)) await syncDoc(target, 'check');
    if (process.exitCode === 1) console.error('生成区由代码产出：跑 pnpm docs:gen 重新生成，别手改生成的表。');
    return;
  }
  console.error('用法：node scripts/gen-doc-tables.mjs --write | --check [--lang=zh]');
  process.exitCode = 2;
}

const entry = process.argv[1] === undefined ? null : resolve(process.argv[1]);
if (entry !== null && entry === fileURLToPath(import.meta.url)) await main();
