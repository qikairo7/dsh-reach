#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as prettier from 'prettier';

import { PROVIDER_CATALOG, PROVIDER_IDS } from '../src/catalog.ts';
import { SEARCH_ROLES } from '../src/roles.ts';
import { DEFAULT_SETTINGS, SETTINGS_SPEC, settingDefault } from '../src/settings.ts';
import { API as BILIBILI_API } from '../src/tools/bili/profile.ts';
import { X_HOST } from '../src/tools/x/profile.ts';
import { SEARCH_ORIGIN as XHS_SEARCH_ORIGIN } from '../src/tools/xhs/api.ts';
import { loadClientDefinition } from './helpers/client-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const DOC_PATHS = { zh: join(root, 'CONFIGURATION.md'), en: join(root, 'CONFIGURATION.en.md') };
const SAFETY_PATHS = { zh: join(root, 'docs/requirements/SAFETY.md'), en: join(root, 'docs/requirements/SAFETY.en.md') };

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
  zh: ['后端 id', '显示名', '能力', '档位', '要 Key 吗', '额度', '官网', '注册'],
  en: ['Backend id', 'Display name', 'Capabilities', 'Tier', 'Key required', 'Quota', 'Website', 'Sign up'],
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

const SOURCE_MARKER = 'sources';

const README_PATHS = { zh: join(root, 'README.md'), en: join(root, 'README.en.md') };

const FACTS_MARKER = 'facts';

const FACTS_PATHS = [
  { path: join(root, 'README.md'), lang: 'zh' },
  { path: join(root, 'README.en.md'), lang: 'en' },
  { path: join(root, 'CONTRIBUTING.md'), lang: 'zh' },
  { path: join(root, 'CONTRIBUTING.en.md'), lang: 'en' },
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

const HOST_MARKER = 'hosts';

const SAFETY_HEADERS = {
  zh: ['第三方主机', '发什么', '什么时候发'],
  en: ['Third-party host', 'What the plugin sends', 'When it sends'],
};

const SAFETY_HOST_ORDER = [
  'api.anysearch.com',
  'api.keenable.ai',
  'api.exa.ai',
  'www.bing.com',
  'api.github.com',
  'github.com',
  'api.tavily.com',
  'api.firecrawl.dev',
  'api.crawl4ai.com',
  'developer.zhihu.com',
  'aihot.news',
  'x.com',
  'api.bilibili.com',
  'so.xiaohongshu.com',
  'geocoding-api.open-meteo.com',
  'api.open-meteo.com',
  'open.er-api.com',
  'api.frankfurter.app',
  'api.siliconflow.cn',
  'example.com',
];

const SAFETY_HOST_TEXT = {
  'api.anysearch.com': {
    zh: { sends: '查询词（含垂直 tag、区域与语言参数）、抓取网址', when: '后端参与搜索或抓取路由时' },
    en: {
      sends: 'Query terms (including vertical tag, region, and language parameters), fetch URLs',
      when: 'When the backend takes part in search or fetch routing',
    },
  },
  'api.keenable.ai': {
    zh: { sends: '查询词、抓取网址', when: '同上' },
    en: { sends: 'Query terms, fetch URLs', when: 'As above' },
  },
  'api.exa.ai': {
    zh: { sends: '查询词、抓取网址', when: '同上' },
    en: { sends: 'Query terms, fetch URLs', when: 'As above' },
  },
  'www.bing.com': {
    zh: { sends: '查询词（含市场代码 mkt）', when: '搜索路由轮到 Bing 时' },
    en: { sends: 'Query terms (including the market code mkt)', when: 'When search routing reaches Bing' },
  },
  'api.github.com': {
    zh: { sends: '查询词、owner/repo/number/tag（页面网址只用于解析）', when: '搜索或抓取路由轮到 GitHub 时' },
    en: {
      sends: 'Query terms, owner/repo/number/tag (a page URL is used only for parsing)',
      when: 'When search or fetch routing reaches GitHub',
    },
  },
  'github.com': {
    zh: { sends: '查询词、owner/repo、discussions_q', when: '匿名搜索 discussions、路由轮到 GitHub 时' },
    en: {
      sends: 'Query terms, owner/repo, discussions_q',
      when: 'When search routing reaches GitHub for an anonymous discussions search',
    },
  },
  'api.tavily.com': {
    zh: {
      sends: '查询词（含域名限定与新闻参数）、抓取网址',
      when: '搜索或抓取路由轮到 Tavily 时，以及官方文档补充、新闻时效补充；没存 Key 时走官方 keyless 通路，请求不带 Authorization，按 IP 限流',
    },
    en: {
      sends: 'Query terms (including domain filters and news parameters), fetch URLs',
      when: 'When search or fetch routing reaches Tavily, and for official-document supplementation and news-recency supplementation; without a stored key it takes the official keyless route, sends no Authorization header, and is rate-limited by IP',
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
    zh: { sends: '抓取网址或搜索词、一个秒级超时上限', when: '搜索或抓取路由轮到 Crawl4AI 时；没配 Key 时这一家直接跳过，不发请求' },
    en: {
      sends: 'The fetch URL or the search query, and a timeout ceiling in seconds',
      when: 'When search or fetch routing reaches Crawl4AI; without a stored key the backend is skipped and no request is sent',
    },
  },
  'developer.zhihu.com': {
    zh: { sends: '查询词（含站点限定）、额度查询', when: '搜索路由轮到知乎时' },
    en: { sends: 'Query terms (including site filters), quota queries', when: 'When search routing reaches Zhihu' },
  },
  'aihot.news': {
    zh: { sends: '查询词（含时间窗与条数）', when: '搜索路由轮到 AIHOT 时；每条结果保留官方返回的 `attribution` 来源归属' },
    en: {
      sends: 'Query terms (including window and limit)',
      when: "When search routing reaches AIHOT; every source keeps the reply's `attribution`",
    },
  },
  'x.com': {
    zh: { sends: '查询词、你浏览器导出的 Cookie', when: '启用 X 搜索并且路由轮到它时' },
    en: { sends: 'Query terms, the cookie you export from your browser', when: 'When X search is enabled and routing reaches it' },
  },
  'api.bilibili.com': {
    zh: { sends: '查询词、你浏览器导出的登录 Cookie', when: '启用 B 站搜索并且路由轮到它时' },
    en: {
      sends: 'Query terms, the signed-in cookie you export from your browser',
      when: 'When Bilibili search is enabled and routing reaches it',
    },
  },
  'so.xiaohongshu.com': {
    zh: { sends: '查询词、你浏览器导出的登录 Cookie', when: '启用小红书搜索并且路由轮到它时' },
    en: {
      sends: 'Query terms, the signed-in cookie you export from your browser',
      when: 'When Xiaohongshu search is enabled and routing reaches it',
    },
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
  'api.siliconflow.cn': {
    zh: { sends: '查询词、每条结果的标题与摘要与网址、待去重的文本列表', when: '质量模式语义去重时' },
    en: {
      sends: 'Query terms, the title, summary, and URL of each result, the text list to deduplicate',
      when: 'During quality-mode semantic deduplication',
    },
  },
  'example.com': {
    zh: { sends: '空探针（抓取体检的目标网址）', when: '设置页对 `http` 点「验证」时' },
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

const TOOL_HOST_LITERALS = [
  'github.com',
  'geocoding-api.open-meteo.com',
  'api.open-meteo.com',
  'open.er-api.com',
  'api.frankfurter.app',
  'example.com',
];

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
  if (start < 0) throw new Error(`gen-doc-tables: cannot find "${marker}" in src/client/locale.ts`);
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
  const source = readFileSync(join(root, 'src/client/locale.ts'), 'utf8');
  return { en: localeBlock(source, 'export const en = {'), zh: localeBlock(source, 'export const zh = {') };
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

function hostOf(url) {
  return new URL(url).hostname;
}

export function outboundHosts() {
  const hosts = new Set();
  for (const value of Object.values(DEFAULT_SETTINGS)) {
    if (typeof value?.baseURL === 'string') hosts.add(hostOf(value.baseURL));
  }
  for (const url of [X_HOST, BILIBILI_API, XHS_SEARCH_ORIGIN]) hosts.add(hostOf(url));
  const corpus = sourceCorpus();
  for (const host of TOOL_HOST_LITERALS) {
    if (!corpus.includes(`https://${host}`)) {
      throw new Error(`gen-doc-tables: src/ no longer mentions https://${host}, so the outbound host table would drift`);
    }
    hosts.add(host);
  }
  return hosts;
}

function sourceCorpus() {
  const names = readdirSync(join(root, 'src'), { recursive: true }).filter((entry) => entry.endsWith('.ts'));
  return names.map((name) => readFileSync(join(root, 'src', name), 'utf8')).join('\n');
}

function safetyTable(lang) {
  const known = outboundHosts();
  const missing = [...known].filter((host) => !SAFETY_HOST_ORDER.includes(host));
  const extra = SAFETY_HOST_ORDER.filter((host) => !known.has(host));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `gen-doc-tables: SAFETY_HOST_ORDER and the outbound hosts in code differ: missing ${missing.join(', ') || 'none'}, extra ${extra.join(', ') || 'none'}`,
    );
  }
  const rows = SAFETY_HOST_ORDER.map((host) => {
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

function assertReadmeSources() {
  const listed = new Set(README_SOURCE_ORDER);
  const known = new Set(PROVIDER_IDS);
  const missing = [...known].filter((id) => !listed.has(id));
  const extra = [...listed].filter((id) => !known.has(id));
  if (missing.length === 0 && extra.length === 0) return;
  throw new Error(
    `gen-doc-tables: README_SOURCE_ORDER and PROVIDER_IDS differ: missing ${missing.join(', ') || 'none'}, extra ${extra.join(', ') || 'none'}`,
  );
}

export function renderTables(source, lang = 'zh') {
  const maps = localeHelp();
  const map = maps[lang];
  if (map === undefined) throw new Error(`gen-doc-tables: no "${lang}" locale in src/client/locale.ts`);
  const client = loadClientDefinition();
  const withFields = replaceRegion(source, FIELD_MARKER, fieldTable(map, lang));
  const withBackends = replaceRegion(withFields, BACKEND_MARKER, backendTable(map, client, lang));
  return replaceRegion(withBackends, ROLE_MARKER, roleTable(lang));
}

export function renderSafety(source, lang = 'zh') {
  return replaceRegion(source, HOST_MARKER, safetyTable(lang));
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
  assertReadmeSources();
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
  console.log(
    `docs:gen 已写入 ${basename(path)}（字段表 ${SETTINGS_SPEC.length} 行，后端表 ${PROVIDER_CATALOG.length} 行，角色表，lang=${lang}）`,
  );
}

async function writeSafety(lang) {
  const path = SAFETY_PATHS[lang];
  const source = readFileSync(path, 'utf8');
  writeFileSync(path, await formatDoc(renderSafety(source, lang), path));
  console.log(`docs:gen 已写入 ${basename(path)}（出网主机表 ${SAFETY_HOST_ORDER.length + 1} 行，lang=${lang}）`);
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
    console.log(`docs:check ok：${basename(path)} 字段表、后端表与角色表与代码一致`);
    return;
  }
  console.error(`docs:check 失败：生成结果与 ${basename(path)} 不一致（下面 - 是当前文档，+ 是代码生成）`);
  console.error(unifiedDiff(current, formatted, basename(path), '代码生成结果'));
  process.exitCode = 1;
}

async function checkSafety(lang) {
  const path = SAFETY_PATHS[lang];
  if (!existsSync(path)) {
    console.error(`docs:check 失败：找不到 ${basename(path)}`);
    process.exitCode = 1;
    return;
  }
  const source = readFileSync(path, 'utf8');
  const formatted = await formatDoc(renderSafety(source, lang), path);
  const current = await formatDoc(source, path);
  if (current === formatted) {
    console.log(`docs:check ok：${basename(path)} 出网主机表与代码一致`);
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
    for (const lang of langs) {
      await write(lang);
      await writeSafety(lang);
    }
    await writeReadme('zh');
    await writeReadme('en');
    for (const entry of FACTS_PATHS) await writeFacts(entry);
    return;
  }
  if (args.includes('--check')) {
    for (const lang of langs) {
      await check(lang);
      await checkSafety(lang);
    }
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
