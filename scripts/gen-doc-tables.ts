#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as prettier from 'prettier';

import { PROVIDER_CATALOG, providerEntry, type ProviderCatalogEntry } from '../src/catalog.ts';
import { zh, fieldHintKey, fieldLabelKey } from '../src/client/locale.ts';
import { SEARCH_ROLES } from '../src/roles.ts';
import { DEFAULT_SETTINGS, SETTINGS_SPEC, settingDefault, type SettingsSpec } from '../src/settings.ts';
import { loadClientDefinition, type ClientDefinition } from './helpers/client-fixture.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
type BackendRow = NonNullable<ReturnType<typeof loadClientDefinition>>['BACKENDS'][number];
const COMPILED = import.meta.url.endsWith('.js');
const RUN_COMMAND = COMPILED ? 'node scripts/gen-doc-tables.js' : 'node --import tsx scripts/gen-doc-tables.ts';
const DOC_PATH = join(root, 'docs/CONFIGURATION.md');
const SAFETY_PATH = join(root, 'docs/requirements/SAFETY.md');

const FIELD_MARKER = 'fields';
const BACKEND_MARKER = 'backends';
const ROLE_MARKER = 'roles';

const CAPABILITY_TEXT = { search: '搜索', fetch: '抓取' };
type LocaleMap = Readonly<Record<string, string>>;
type LocalizedText = string | Readonly<Record<'zh' | 'en', string>>;
type CapabilityTextKey = keyof typeof CAPABILITY_TEXT;

const FIELD_HEADERS = ['字段', '默认值', '取值范围', '说明'];

const BACKEND_HEADERS = ['后端 id', '显示名', '能力', '要 Key 吗', '免费边界', '官网', '注册'];

const ROLE_HEADERS = ['语言', '意图', '质量模式并行集合', '快速模式前缀'];

const ROLE_TEXT = {
  language: { zh: '中文', en: '英文' },
  intent: { general: '通用', technical: '技术', news: '新闻', 'ai-news': 'AI 新闻' },
  inherit: '沿用设置层顺序',
};

const EMPTY_TEXT = '空';

const RANGE_TEXT = {
  enumSeparator: '、',
  boolean: '`true`、`false`',
  between: (min: number, max: number): string => `${min}～${max}`,
  atLeast: (min: number): string => `${min} 以上`,
  number: '数值',
  order: '逗号分隔的后端 id',
  credentialRef: '环境变量名',
  string: '字符串',
};

const KEY_REQUIREMENT = { none: '不需要', optional: '可选', required: '必需', cookie: '必需（Cookie）' };

const SHARED_SETTINGS = (label: string): string => `与${label}共用一组设置`;

const BACKEND_TABLE_NAMES = {
  zhihu: '知乎全网搜索',
  'zhihu-site': '知乎站内搜索',
};

const FACTS_MARKER = 'facts';

const README_FACTS_TARGETS: ReadonlyArray<{ language: 'zh' | 'en'; path: string }> = [
  { language: 'zh', path: join(root, 'README.md') },
  { language: 'en', path: join(root, 'README.en.md') },
];

const FACTS_TEXT = {
  zh: ({ dsh, node, pnpm }: { dsh: string; node: string; pnpm: string }): string =>
    `需要 DSH \`${dsh}\`、Node \`${node}\` 和 pnpm ${pnpm}。`,
  en: ({ dsh, node, pnpm }: { dsh: string; node: string; pnpm: string }): string =>
    `Requires DSH \`${dsh}\`, Node \`${node}\`, and pnpm ${pnpm}.`,
};

const HOST_MARKER = 'hosts';

const SAFETY_HEADERS = ['第三方主机', '发什么', '什么时候发'];

const SAFETY_HOST_TEXT: Readonly<Record<string, { sends: string; when: string }>> = {
  'api.anysearch.com': { sends: '查询词（含垂直 tag、区域与语言参数）、抓取网址', when: '后端参与搜索或抓取路由时' },
  'api.keenable.ai': {
    sends: '查询词、抓取网址；存 Key 时先发官方 usage 与 billing 只读查询，逐槽点查额度时只发余额请求',
    when: '搜索或抓取路由选中时，或用户点击对应槽查额度时；带 Key 时先核对官方月度免费额度，确认充足才发送业务凭据，否则走公开免密钥路径',
  },
  'mcp.exa.ai': { sends: '查询词、抓取网址、MCP 会话头', when: 'Exa MCP 被搜索或云端抓取路由选中时' },
  'api.tavily.com': {
    sends: '查询词（含域名限定与新闻参数）、抓取网址',
    when: '搜索或抓取路由轮到 Tavily 时，以及官方文档补充、新闻时效补充；存有 Key 时先查官方 usage，确认免费额度才带 Authorization 发送，条件不足走官方 keyless 通路且不带 Authorization',
  },
  'api.firecrawl.dev': {
    sends: '查询词、抓取网址',
    when: '搜索或抓取路由轮到 Firecrawl 时；没存 Key 时走官方 keyless 通路，请求不带 Authorization，按 IP 限流',
  },
  'api.search.tinyfish.ai': {
    sends: '查询词、语言、域名、日期与结果类型参数',
    when: 'TinyFish 搜索被调用时；自动路由先查官方钱包余额，余额大于 0 才发送业务请求，余额归零或查询失败时跳过',
  },
  'api.fetch.tinyfish.ai': {
    sends: '抓取网址',
    when: 'TinyFish 抓取被调用且云端抓取开启、公开 URL 校验通过时；自动路由先查官方钱包余额，余额大于 0 才发送业务请求，余额归零或查询失败时跳过',
  },
  'agent.tinyfish.ai': {
    sends: '只读钱包余额请求',
    when: '用户点击 TinyFish 的查额度按钮时，以及自动路由使用 TinyFish 前查询官方钱包余额时',
  },
  'api.crawl4ai.com': {
    sends: '查询词或抓取网址、一个秒级超时上限',
    when: '自动搜索或抓取路由轮到 Crawl4AI 且存有 Key 时直接发送业务请求；余额归零时服务端拒绝后跳过，余额在服务商后台查看',
  },
  'developer.zhihu.com': {
    sends: '查询词（含站点限定）、额度查询',
    when: '搜索路由轮到知乎时',
  },
  'geocoding-api.open-meteo.com': {
    sends: '天气查询里抽出的城市名',
    when: '查询被识别为天气时',
  },
  'api.open-meteo.com': {
    sends: '经纬度与时区',
    when: '同上',
  },
  'open.er-api.com': {
    sends: '币种代码',
    when: '查询被识别为汇率时',
  },
  'api.frankfurter.app': {
    sends: '币种代码',
    when: '汇率主源不可用时',
  },
  'example.com': {
    sends: '空探针（抓取体检的目标网址）',
    when: '插件详情页的设置区对 `http` 点“验证”时',
  },
};

const SAFETY_REQUESTED_URL = { host: '你要求的那个网址本身', sends: '该网址与请求头', when: '抓取轮到直连 HTTP 后端时' };

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const locales: { zh: LocaleMap } = { zh };

function cell(text: unknown): string {
  return String(text).replace(/\r?\n/gu, ' ').replace(/\\/gu, '\\\\').replace(/\|/gu, '\\|').trim();
}

function formatDefault(spec: SettingsSpec): string {
  const value = settingDefault(spec);
  if (Array.isArray(value)) return value.length === 0 ? EMPTY_TEXT : `\`${value.join(',')}\``;
  if (typeof value === 'boolean') return `\`${value}\``;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value === '' ? EMPTY_TEXT : `\`${value}\``;
  return String(value);
}

function formatRange(spec: SettingsSpec): string {
  const text = RANGE_TEXT;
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

function markdown(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const head = `| ${headers.join(' | ')} |`;
  const divider = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.join(' | ')} |`);
  return [head, divider, ...body].join('\n');
}

function helpText(map: LocaleMap, spec: SettingsSpec): string {
  const key = fieldHintKey(spec.key);
  const text = map[key];
  if (typeof text !== 'string') throw new Error(`gen-doc-tables: no help text ${key} for ${spec.key}`);
  return text;
}

function fieldTable(map: LocaleMap): string {
  const rows = SETTINGS_SPEC.filter(
    (spec) => typeof map[fieldLabelKey(spec.key)] === 'string' && typeof map[fieldHintKey(spec.key)] === 'string',
  ).map((spec) => [`\`${spec.key}\``, formatDefault(spec), cell(formatRange(spec)), cell(helpText(map, spec))]);
  return markdown(FIELD_HEADERS, rows);
}

function backendFor(provider: ProviderCatalogEntry, backendsById: ReadonlyMap<string, BackendRow>): BackendRow {
  const direct = backendsById.get(provider.id);
  if (direct !== undefined) return direct;
  const sibling = PROVIDER_CATALOG.find((entry) => entry.id !== provider.id && entry.settingsKey === provider.settingsKey);
  const backend = sibling === undefined ? undefined : backendsById.get(sibling.id);
  if (backend === undefined) {
    throw new Error(`gen-doc-tables: provider "${provider.id}" has no matching backend in client.BACKENDS`);
  }
  return backend;
}

function backendTableName(id: string): string | undefined {
  if (id === 'zhihu') return BACKEND_TABLE_NAMES.zhihu;
  if (id === 'zhihu-site') return BACKEND_TABLE_NAMES['zhihu-site'];
  return undefined;
}

function displayName(provider: ProviderCatalogEntry, map: LocaleMap, backendsById: ReadonlyMap<string, BackendRow>): string {
  const tableName = backendTableName(provider.id);
  if (tableName !== undefined) return tableName;
  const direct = backendsById.get(provider.id);
  if (direct !== undefined) return map[direct.labelKey];
  return SHARED_SETTINGS(map[backendFor(provider, backendsById).labelKey]);
}

function localized(value: LocalizedText, lang: 'zh' | 'en'): string {
  return typeof value === 'string' ? value : value[lang];
}

function keyRequirement(provider: ProviderCatalogEntry, backendsById: ReadonlyMap<string, BackendRow>): string {
  const backend = backendFor(provider, backendsById);
  if (backend.keyKind === 'none') return KEY_REQUIREMENT.none;
  if (backend.keyKind === 'optional') return KEY_REQUIREMENT.optional;
  if (backend.keyKind === 'required') return backend.special === 'cookie' ? KEY_REQUIREMENT.cookie : KEY_REQUIREMENT.required;
  throw new Error(`gen-doc-tables: provider "${provider.id}" has an unknown keyKind "${backend.keyKind}"`);
}

function isCapabilityTextKey(value: string): value is CapabilityTextKey {
  return Object.hasOwn(CAPABILITY_TEXT, value);
}

function capabilityText(provider: ProviderCatalogEntry): string {
  return provider.capabilities
    .filter(isCapabilityTextKey)
    .map((capability) => CAPABILITY_TEXT[capability])
    .join('、');
}

function signupCell(provider: ProviderCatalogEntry): string {
  const label = localized(provider.signupLabel, 'zh');
  return provider.signupUrl === null ? label : `[${label}](${provider.signupUrl})`;
}

function backendTable(map: LocaleMap, client: ClientDefinition): string {
  const backendsById = new Map(client.BACKENDS.map((backend) => [backend.id, backend]));
  const rows = PROVIDER_CATALOG.map((provider) => [
    `\`${provider.id}\``,
    cell(displayName(provider, map, backendsById)),
    cell(capabilityText(provider)),
    cell(keyRequirement(provider, backendsById)),
    cell(localized(provider.quota, 'zh')),
    cell(localized(provider.website, 'zh')),
    cell(signupCell(provider)),
  ]);
  return markdown(BACKEND_HEADERS, rows);
}

function replaceRegion(source: string, name: string, body: string): string {
  const startMarker = `<!-- gen:${name} start -->`;
  const endMarker = `<!-- gen:${name} end -->`;
  const startAt = source.indexOf(startMarker);
  const endAt = source.indexOf(endMarker);
  if (startAt < 0 || endAt < 0) throw new Error(`gen-doc-tables: missing region markers for "${name}"`);
  const bodyStart = source.indexOf('\n', startAt) + 1;
  const endLineStart = source.lastIndexOf('\n', endAt) + 1;
  return `${source.slice(0, bodyStart)}${body}\n${source.slice(endLineStart)}`;
}

function hostOf(url: string): string {
  return new URL(url).hostname;
}

type SearchRoleRow = NonNullable<(typeof SEARCH_ROLES)['zh'][string]>;

function sourceFiles(): string[] {
  return readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('.ts'))
    .map((entry) => join(root, 'src', entry));
}

function literalConstants(text: string): Map<string, string> {
  return new Map(
    [...text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(['"])(https:\/\/[^'"]+)\2/gu)].map((match) => [match[1], match[3]]),
  );
}

function hostsFromRequestCalls(text: string): Set<string> {
  const constants = literalConstants(text);
  const hosts = new Set<string>();
  const pattern =
    /\b(?:requestJSON|requestText)\s*(?:<[^;{}]*?>)?\s*\(\s*(?:(['"])(https:\/\/[^'"]+)\1|`(https:\/\/[^`]+)`|([A-Za-z_$][\w$]*))/gu;
  for (const match of text.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? constants.get(match[4]);
    if (value === undefined) continue;
    hosts.add(hostOf(value));
  }
  return hosts;
}

const DEFAULT_SETTINGS_BY_KEY: Readonly<Record<string, unknown>> = DEFAULT_SETTINGS;

function configuredRequestHosts(): Set<string> {
  const hosts = new Set<string>();
  for (const provider of PROVIDER_CATALOG) {
    const file = join(root, 'src/providers', `${provider.id}.ts`);
    if (!existsSync(file)) continue;
    const source = readFileSync(file, 'utf8');
    const settingsKey = providerEntry(provider.id)?.settingsKey ?? provider.id;
    const section = Object.hasOwn(DEFAULT_SETTINGS_BY_KEY, settingsKey) ? DEFAULT_SETTINGS_BY_KEY[settingsKey] : undefined;
    if (section === null || typeof section !== 'object') continue;
    const entries: Array<[string, unknown]> = Object.entries(section);
    for (const [field, value] of entries) {
      if (typeof value !== 'string' || !/baseURL$/iu.test(field)) continue;
      if (!/^https?:\/\//u.test(value) || !source.includes(`config.${field}`)) continue;
      hosts.add(hostOf(value));
    }
  }
  return hosts;
}

function outboundHosts(): Set<string> {
  const hosts = configuredRequestHosts();
  for (const file of sourceFiles()) {
    for (const host of hostsFromRequestCalls(readFileSync(file, 'utf8'))) hosts.add(host);
  }
  const probe = readFileSync(join(root, 'src/probe.ts'), 'utf8');
  for (const match of probe.matchAll(/https:\/\/([A-Za-z0-9.-]+)/gu)) hosts.add(match[1]);
  return hosts;
}

function safetyHosts(): string[] {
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

function safetyTable(): string {
  const rows = safetyHosts().map((host) => {
    const entry = SAFETY_HOST_TEXT[host];
    if (entry === undefined) throw new Error(`gen-doc-tables: no row text for ${host}`);
    return [`\`${host}\``, cell(entry.sends), cell(entry.when)];
  });
  const tail = SAFETY_REQUESTED_URL;
  rows.push([cell(tail.host), cell(tail.sends), cell(tail.when)]);
  return markdown(SAFETY_HEADERS, rows);
}

function roleTable() {
  const text = ROLE_TEXT;
  const languageText: Readonly<Record<string, string>> = text.language;
  const intentText: Readonly<Record<string, string>> = text.intent;
  const rows: string[][] = [];
  const tables: Record<string, Record<string, SearchRoleRow | undefined>> = SEARCH_ROLES;
  for (const [language, table] of Object.entries(tables)) {
    const languageLabel = languageText[language] ?? language;
    for (const [intent, row] of Object.entries(table)) {
      if (row === undefined) continue;
      const intentLabel = intentText[intent] ?? capitalize(intent);
      rows.push([
        languageLabel,
        intentLabel,
        `\`${row.quality.join(',')}\``,
        row.fast === null ? text.inherit : `\`${row.fast.join(',')}\``,
      ]);
    }
  }
  return markdown(ROLE_HEADERS, rows);
}

function renderTables(source: string): string {
  const map = locales.zh;
  const client = loadClientDefinition();
  if (client === undefined) throw new Error('gen-doc-tables: client.js registered no module');
  const withFields = replaceRegion(source, FIELD_MARKER, fieldTable(map));
  const withBackends = replaceRegion(withFields, BACKEND_MARKER, backendTable(map, client));
  return replaceRegion(withBackends, ROLE_MARKER, roleTable());
}

function renderSafety(source: string): string {
  return replaceRegion(source, HOST_MARKER, safetyTable());
}

function environmentFacts(): { dsh: string; node: string; pnpm: string } {
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const record = manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : undefined;
  const engines = record !== undefined && 'engines' in record ? record.engines : undefined;
  const engineRecord = engines !== null && typeof engines === 'object' && !Array.isArray(engines) ? engines : undefined;
  const dsh = engineRecord !== undefined && 'dsh' in engineRecord ? engineRecord.dsh : undefined;
  const node = engineRecord !== undefined && 'node' in engineRecord ? engineRecord.node : undefined;
  const packageManager = record !== undefined && 'packageManager' in record ? record.packageManager : undefined;
  const read = (field: string, value: unknown): string => {
    if (typeof value !== 'string' || value === '') throw new Error(`gen-doc-tables: package.json has no ${field}`);
    return value;
  };
  return {
    dsh: read('engines.dsh', dsh),
    node: read('engines.node', node),
    pnpm: read('packageManager', typeof packageManager === 'string' ? packageManager.replace(/^pnpm@/u, '') : packageManager),
  };
}

export function renderFacts(source: string, language: 'zh' | 'en'): string {
  return replaceRegion(source, FACTS_MARKER, FACTS_TEXT[language](environmentFacts()));
}

function splitLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

interface DiffOp {
  type: ' ' | '-' | '+';
  text: string;
  a?: number;
  b?: number;
}

function unifiedDiff(before: string, after: string, beforeLabel: string, afterLabel: string, context = 3): string {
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
  const ops: DiffOp[] = [];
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
  const changed: number[] = ops.map((op, index) => (op.type === ' ' ? -1 : index)).filter((index) => index >= 0);
  if (changed.length === 0) return '';
  const hunks: Array<[number, number]> = [];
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
  const out: string[] = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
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

async function formatDoc(text: string, path: string): Promise<string> {
  const options = await prettier.resolveConfig(path);
  return prettier.format(text, { ...options, filepath: path });
}

interface DocTarget {
  language: 'zh' | 'en';
  path: string;
  render: (source: string) => string;
  checked: string;
  mismatch: (name: string) => string;
  diffLabel: string;
  written: (name: string) => string;
}

function docTargets(language?: 'zh' | 'en'): DocTarget[] {
  const targets: DocTarget[] = [
    {
      language: 'zh',
      path: DOC_PATH,
      render: (source: string) => renderTables(source),
      checked: '字段表、后端表与角色表与代码一致',
      mismatch: (name: string) => `生成结果与 ${name} 不一致（下面 - 是当前文档，+ 是代码生成）`,
      diffLabel: '代码生成结果',
      written: (name: string) =>
        `docs:gen 已写入 ${name}（字段表 ${fieldTable(locales.zh).split('\n').length - 2} 行，后端表 ${PROVIDER_CATALOG.length} 行，角色表，lang=zh）`,
    },
    {
      language: 'zh',
      path: SAFETY_PATH,
      render: (source: string) => renderSafety(source),
      checked: '出网主机表与代码一致',
      mismatch: (name: string) => `生成结果与 ${name} 不一致（下面 - 是当前文档，+ 是代码生成）`,
      diffLabel: '代码生成结果',
      written: (name: string) => `docs:gen 已写入 ${name}（出网主机表 ${safetyHosts().length + 1} 行，lang=zh）`,
    },
    ...README_FACTS_TARGETS.map(({ language, path }): DocTarget => ({
      language,
      path,
      render: (source: string) => renderFacts(source, language),
      checked: '环境事实行与 package.json 一致',
      mismatch: (name: string) => `${name} 环境事实行与 package.json 不一致（下面 - 是当前文档，+ 是 package.json 生成）`,
      diffLabel: 'package.json 生成结果',
      written: (name: string) => `docs:gen 已写入 ${name}（环境事实行，lang=${language}）`,
    })),
  ];
  return language === undefined ? targets : targets.filter((target) => target.language === language);
}

async function syncDoc(target: DocTarget, mode: 'check' | 'write'): Promise<void> {
  if (!existsSync(target.path)) {
    console.error(`docs:${mode} 失败：找不到 ${basename(target.path)}`);
    process.exitCode = 1;
    return;
  }
  const source = readFileSync(target.path, 'utf8');
  let formatted: string;
  try {
    formatted = await formatDoc(target.render(source), target.path);
  } catch (error) {
    console.error(`docs:${mode} 失败：${target.path} ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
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
  const language = langArg === '--lang=zh' ? 'zh' : langArg === '--lang=en' ? 'en' : undefined;
  if (langArg !== undefined && language === undefined) {
    console.error('--lang 只接受 zh 或 en');
    process.exitCode = 2;
    return;
  }
  if (args.includes('--write')) {
    for (const target of docTargets(language)) await syncDoc(target, 'write');
    return;
  }
  if (args.includes('--check')) {
    for (const target of docTargets(language)) await syncDoc(target, 'check');
    if (process.exitCode === 1) console.error('生成区由代码产出：跑 pnpm docs:gen 重新生成，别手改生成的表。');
    return;
  }
  console.error(`用法：${RUN_COMMAND} --write | --check [--lang=zh|en]`);
  process.exitCode = 2;
}

const entry = process.argv[1] === undefined ? null : resolve(process.argv[1]);
if (entry !== null && entry === fileURLToPath(import.meta.url)) await main();
