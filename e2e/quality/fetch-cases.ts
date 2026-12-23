import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { CJK, matchesTerm } from './text-match.ts';

export interface FetchCase {
  readonly id: string;
  readonly category: string;
  readonly url: string;
  readonly expected: 'article' | 'blocked' | 'shell' | 'unsupported' | 'direct-only';
  readonly terms: readonly string[];
  readonly features?: readonly ('table' | 'code' | 'heading' | 'mixed' | 'long')[];
  readonly live: boolean;
}

export type FetchTarget = Omit<FetchCase, 'expected' | 'live'>;

export interface FetchScore {
  readonly usable: boolean;
  readonly matchedTerms: number;
  readonly termCount: number;
  readonly features: string[];
  readonly truncated: boolean;
  readonly characters: number;
  readonly shell: boolean;
  readonly blocked: boolean;
}

export const fetchCases: readonly FetchCase[] = [
  {
    id: 'docs-mdn-allsettled',
    category: 'official-docs',
    url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/allSettled',
    expected: 'article',
    terms: ['Promise.allSettled', 'fulfilled', 'rejected'],
    features: ['code', 'table', 'heading'],
    live: true,
  },
  {
    id: 'docs-ts-satisfies',
    category: 'official-docs',
    url: 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
    expected: 'article',
    terms: ['satisfies', 'TypeScript 4.9'],
    features: ['code', 'heading'],
    live: true,
  },
  {
    id: 'docs-node-test',
    category: 'official-docs',
    url: 'https://nodejs.org/api/test.html',
    expected: 'article',
    terms: ['node:test', 'mock timers'],
    features: ['code', 'heading', 'long'],
    live: true,
  },
  {
    id: 'docs-postgres-explain',
    category: 'official-docs',
    url: 'https://www.postgresql.org/docs/current/using-explain.html',
    expected: 'article',
    terms: ['EXPLAIN', 'ANALYZE', 'BUFFERS'],
    features: ['table', 'code', 'heading'],
    live: true,
  },
  {
    id: 'docs-rust-borrowing',
    category: 'official-docs',
    url: 'https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html',
    expected: 'article',
    terms: ['References and Borrowing', 'mutable reference'],
    features: ['code', 'heading'],
    live: true,
  },
  {
    id: 'docs-python-datastructures-zh',
    category: 'official-docs-zh',
    url: 'https://docs.python.org/zh-cn/3/tutorial/datastructures.html',
    expected: 'article',
    terms: ['列表推导式', '数据结构'],
    features: ['code', 'heading', 'mixed'],
    live: true,
  },
  {
    id: 'docs-mdn-array-map-zh',
    category: 'official-docs-zh',
    url: 'https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Reference/Global_Objects/Array/map',
    expected: 'article',
    terms: ['Array.prototype.map', '回调函数'],
    features: ['code', 'heading', 'mixed'],
    live: true,
  },
  {
    id: 'docs-k8s-deployment-zh',
    category: 'official-docs-zh',
    url: 'https://kubernetes.io/zh-cn/docs/concepts/workloads/controllers/deployment/',
    expected: 'article',
    terms: ['Deployment', '滚动更新'],
    features: ['code', 'heading', 'mixed', 'long'],
    live: true,
  },
  {
    id: 'github-node-gitignore',
    category: 'github',
    url: 'https://github.com/github/gitignore/blob/main/Node.gitignore',
    expected: 'article',
    terms: ['node_modules', 'logs'],
    features: ['code'],
    live: true,
  },
  {
    id: 'github-actions-cache',
    category: 'github',
    url: 'https://github.com/actions/cache',
    expected: 'article',
    terms: ['actions/cache', 'restore-keys'],
    features: ['code', 'heading'],
    live: true,
  },
  {
    id: 'dynamic-react-usestate',
    category: 'dynamic',
    url: 'https://react.dev/reference/react/useState',
    expected: 'article',
    terms: ['useState', 'state'],
    features: ['code', 'heading'],
    live: true,
  },
  {
    id: 'dynamic-element-plus-table-zh',
    category: 'dynamic-zh',
    url: 'https://element-plus.org/zh-CN/component/table.html',
    expected: 'article',
    terms: ['Table', '表格'],
    features: ['table', 'code', 'heading', 'mixed'],
    live: true,
  },
  {
    id: 'news-bbc-home',
    category: 'news',
    url: 'https://www.bbc.com/news',
    expected: 'article',
    terms: ['BBC', 'News'],
    features: ['heading'],
    live: true,
  },
  {
    id: 'news-xinhua-zh',
    category: 'news-zh',
    url: 'https://www.news.cn/',
    expected: 'article',
    terms: ['新华网', '新闻'],
    features: ['heading'],
    live: true,
  },
  {
    id: 'pdf-rfc9114',
    category: 'pdf',
    url: 'https://www.rfc-editor.org/rfc/rfc9114.pdf',
    expected: 'article',
    terms: ['HTTP/3', 'QUIC'],
    features: ['heading', 'long'],
    live: true,
  },
  {
    id: 'mixed-zh-wikipedia-http',
    category: 'mixed',
    url: 'https://zh.wikipedia.org/wiki/HTTP',
    expected: 'article',
    terms: ['HTTP', '超文本传输协议'],
    features: ['heading', 'mixed', 'table', 'long'],
    live: true,
  },
  {
    id: 'unsupported-httpbin-png',
    category: 'unsupported',
    url: 'https://httpbin.org/image/png',
    expected: 'unsupported',
    terms: [],
    live: true,
  },
  {
    id: 'offline-sensitive-token',
    category: 'sensitive-param',
    url: 'https://example.com/download?token=offline-fixture-not-a-secret',
    expected: 'direct-only',
    terms: [],
    live: false,
  },
  {
    id: 'offline-sensitive-signature',
    category: 'sensitive-param',
    url: 'https://example.com/report?sig=offline-fixture&expires=1',
    expected: 'direct-only',
    terms: [],
    live: false,
  },
  {
    id: 'offline-fragment',
    category: 'fragment',
    url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/GET#syntax',
    expected: 'direct-only',
    terms: ['GET'],
    live: false,
  },
  {
    id: 'offline-shell-spa',
    category: 'shell',
    url: 'https://app.example.com/dashboard',
    expected: 'shell',
    terms: ['Dashboard'],
    live: false,
  },
  {
    id: 'offline-login-wall',
    category: 'login-wall',
    url: 'https://members.example.com/account',
    expected: 'blocked',
    terms: [],
    live: false,
  },
  {
    id: 'offline-captcha',
    category: 'captcha',
    url: 'https://challenge.example.com/verify',
    expected: 'blocked',
    terms: [],
    live: false,
  },
  {
    id: 'offline-private-loopback',
    category: 'private-network',
    url: 'http://127.0.0.1:8080/admin',
    expected: 'blocked',
    terms: [],
    live: false,
  },
  {
    id: 'offline-private-lan',
    category: 'private-network',
    url: 'http://192.168.1.10/status',
    expected: 'blocked',
    terms: [],
    live: false,
  },
];

const BLOCKED_STATUS_CODES: ReadonlySet<number> = new Set([401, 403, 407, 429, 451]);
const STRONG_GATE_MARKERS: readonly string[] = [
  'verify you are human',
  'verify that you are human',
  'checking your browser',
  'enable javascript and cookies',
  'sign in to continue',
  'log in to continue',
  'sign in to view',
  'log in to view',
  'please sign in to',
  'please log in to',
  '请先登录',
  '登录后查看',
  '登录后继续',
  '人机验证',
  '安全验证',
  '访问被拒绝',
  '拒绝访问',
  '请完成验证',
];
const WEAK_GATE_MARKERS: readonly string[] = [
  'captcha',
  '验证码',
  'login required',
  'authentication required',
  'access denied',
  'forbidden',
  'sign in',
  'log in',
  '登录',
  'just a moment',
  'are you a robot',
  'bot verification',
];
const SHELL_MARKERS: readonly string[] = [
  'enable javascript',
  'javascript is disabled',
  'javascript must be enabled',
  '请启用 javascript',
  '需要启用 javascript',
  '加载中',
  '正在加载',
  'loading',
  'redirecting',
  '正在跳转',
];
const BLOCK_STRONG_TEXT_MAX = 1_200;
const BLOCK_WEAK_TEXT_MAX = 300;
const SHELL_TEXT_MAX = 300;
const GATE_HEAD_CHARS = 320;
const SHELL_MOUNT_MAX = 200;
const LONG_MIN_CHARS = 4_000;
const VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
const DROP_TAGS: ReadonlySet<string> = new Set(['script', 'style', 'noscript', 'svg', 'template']);
const HTML_TOKEN =
  /<!--[\s\S]*?(?:-->|$)|<!doctype\b[^>]*>|<\?[\s\S]*?(?:\?>|$)|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/giu;
const HTML_TAG = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/gu;

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/giu, ' ')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&#x27;/giu, "'")
    .replace(/&amp;/giu, '&');
}

function isHiddenTag(name: string, attrs: string): boolean {
  if (DROP_TAGS.has(name)) return true;
  if (/(?:^|\s)hidden(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=\s|\/?$)/iu.test(attrs)) return true;
  if (/(?:^|\s)aria-hidden\s*=\s*(?:"true"|'true'|true)(?=\s|\/?$)/iu.test(attrs)) return true;
  const style = /(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(attrs);
  if (style === null) return false;
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/iu.test(style[1] ?? style[2] ?? '');
}

function visibleHtml(raw: string): string {
  const parts: string[] = [];
  let cursor = 0;
  let dropDepth = 0;
  let dropTag = '';
  for (const match of raw.matchAll(HTML_TOKEN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (dropDepth === 0) parts.push(raw.slice(cursor, start));
    const closing = match[1];
    const opening = match[2];
    if (closing === undefined && opening === undefined) {
      if (dropDepth === 0) parts.push(' ');
      cursor = end;
      continue;
    }
    if (closing !== undefined) {
      const name = closing.toLowerCase();
      if (dropDepth > 0) {
        if (name === dropTag) {
          dropDepth -= 1;
          if (dropDepth === 0) {
            dropTag = '';
            parts.push(' ');
          }
        }
      } else {
        parts.push(match[0]);
      }
      cursor = end;
      continue;
    }
    if (opening === undefined) {
      cursor = end;
      continue;
    }
    const name = opening.toLowerCase();
    const attrs = match[3] ?? '';
    const selfClosing = /\/\s*$/u.test(attrs) || VOID_TAGS.has(name);
    if (dropDepth > 0) {
      if (name === dropTag && !selfClosing) dropDepth += 1;
    } else if (isHiddenTag(name, attrs)) {
      if (selfClosing) {
        parts.push(' ');
      } else {
        dropDepth = 1;
        dropTag = name;
        parts.push(' ');
      }
    } else {
      parts.push(match[0]);
    }
    cursor = end;
  }
  if (dropDepth === 0) parts.push(raw.slice(cursor));
  return parts.join('');
}

function extractHtml(raw: string): { readonly html: string; readonly text: string } {
  const html = visibleHtml(raw);
  const text = decodeEntities(html.replace(HTML_TAG, ' ')).replace(/\s+/gu, ' ').trim();
  return { html, text };
}

function containsAny(haystack: string, markers: readonly string[]): boolean {
  return markers.some((marker) => haystack.includes(marker));
}

function detectBlocked(result: WebFetchResult, html: string, text: string, lower: string): boolean {
  if (BLOCKED_STATUS_CODES.has(result.statusCode)) return true;
  if (text.length === 0) return false;
  const head = lower.slice(0, GATE_HEAD_CHARS);
  if (text.length <= BLOCK_STRONG_TEXT_MAX && containsAny(head, STRONG_GATE_MARKERS)) return true;
  if (text.length <= BLOCK_WEAK_TEXT_MAX && containsAny(lower, WEAK_GATE_MARKERS)) return true;
  return result.body.kind === 'html' && text.length <= BLOCK_STRONG_TEXT_MAX && /<input\b[^>]*type=["']?password/iu.test(html);
}

function detectShell(result: WebFetchResult, html: string, text: string, lower: string, blocked: boolean): boolean {
  if (blocked) return false;
  if (result.statusCode < 200 || result.statusCode >= 300) return false;
  if (text.length === 0) return true;
  if (text.length <= SHELL_TEXT_MAX && containsAny(lower, SHELL_MARKERS)) return true;
  return result.body.kind === 'html' && text.length <= SHELL_MOUNT_MAX && /\bid=["'](?:root|app|__next|__nuxt)["']/iu.test(html);
}

function hasTable(html: string): boolean {
  if (/<table\b/iu.test(html)) return true;
  const lines = html.split('\n');
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/gu, '')
      .split('|');
  return lines.some((line, index) => {
    if (!index || !line.includes('|') || !line.includes('---')) return false;
    const header = lines[index - 1];
    if (!header.includes('|')) return false;
    const columns = cells(header);
    const delimiters = cells(line);
    return (
      columns.length === delimiters.length &&
      columns.some((cell) => cell.trim() !== '') &&
      delimiters.every((cell) => /^:?-{3,}:?$/u.test(cell.trim()))
    );
  });
}

function hasCode(html: string, text: string): boolean {
  if (/<(?:pre|code)\b/iu.test(html)) return true;
  if (/```/u.test(html)) return true;
  return /(?:=>|\b(?:const|let|function|class|import|export|def|fn|return)\s+[A-Za-z_$])/u.test(text);
}

function hasHeading(html: string): boolean {
  if (/<h[1-6]\b/iu.test(html)) return true;
  if (/^#{1,6}\s+\S/mu.test(html)) return true;
  return /^[A-Z][A-Z0-9,.:;/-]{0,39} [A-Z][A-Z0-9 ,.:;/-]{1,39}\r?$/mu.test(html);
}

function detectFeatures(sample: FetchTarget, result: WebFetchResult, html: string, text: string, characters: number): string[] {
  const detected: string[] = [];
  for (const feature of sample.features ?? []) {
    if (feature === 'table' && hasTable(html)) detected.push(feature);
    else if (feature === 'code' && hasCode(html, text)) detected.push(feature);
    else if (feature === 'heading' && hasHeading(html)) detected.push(feature);
    else if (feature === 'mixed' && CJK.test(text) && /[A-Za-z]{2,}/u.test(text)) detected.push(feature);
    else if (feature === 'long' && (characters >= LONG_MIN_CHARS || result.truncated)) detected.push(feature);
  }
  return detected;
}

export function scoreFetch(sample: FetchTarget, result: WebFetchResult | undefined): FetchScore {
  const termCount = sample.terms.length;
  if (result === undefined) {
    return {
      usable: false,
      matchedTerms: 0,
      termCount,
      features: [],
      truncated: false,
      characters: 0,
      shell: false,
      blocked: false,
    };
  }
  const raw = result.body.content;
  const cleaned = result.body.kind === 'html' ? extractHtml(raw) : { html: raw, text: raw.replace(/\s+/gu, ' ').trim() };
  const html = cleaned.html;
  const text = cleaned.text;
  const lower = text.toLowerCase();
  const matchedTerms = sample.terms.filter((term) => matchesTerm(lower, term.replace(/\s+/gu, ' ').trim().toLowerCase())).length;
  const characters = text.length;
  const blocked = detectBlocked(result, html, text, lower);
  const shell = detectShell(result, html, text, lower, blocked);
  const features = detectFeatures(sample, result, html, text, characters);
  const success = result.statusCode >= 200 && result.statusCode < 300;
  return {
    usable: success && !blocked && !shell && matchedTerms > 0,
    matchedTerms,
    termCount,
    features,
    truncated: result.truncated,
    characters,
    shell,
    blocked,
  };
}
