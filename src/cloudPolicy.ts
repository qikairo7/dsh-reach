import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { htmlToText } from './clean.ts';
import { webError } from './errors.ts';
import { assertPublicHttpUrl, requiresDirectFetch, type LookupEntry } from './host.ts';
import type { AttemptContext, AttemptGuard, AttemptGuardDecision, AttemptPermit } from './providerRunner.ts';

export const CLOUD_FETCH_PROVIDERS: ReadonlySet<string> = new Set([
  'anysearch',
  'keenable',
  'tavily',
  'exa',
  'firecrawl',
  'tinyfish',
  'crawl4ai',
]);

interface CloudPolicySettings {
  readonly cloudFetchEnabled?: boolean;
}

interface CloudPolicyOptions {
  readonly settings: () => CloudPolicySettings;
  readonly lookup?: (hostname: string) => Promise<readonly LookupEntry[]>;
  readonly env?: NodeJS.ProcessEnv;
  readonly minimumContentChars?: number;
}

interface CloudPermitState {
  readonly cloud: boolean;
}

const SENSITIVE_QUERY_KEY =
  /^(?:token|access[_-]?token|refresh[_-]?token|auth|authorization|api[_-]?key|apikey|key|secret|password|passwd|sig|signature|credential|session|ticket|x-amz-(?:credential|signature|security-token)|x-goog-(?:credential|signature))$/iu;
const SENSITIVE_QUERY_VALUE =
  /^(?:eyJ[a-z0-9_-]*\.[a-z0-9_-]+\.[a-z0-9_-]+|sk_(?:live|test)_[a-z0-9_-]+|gh[pousr]_[a-z0-9_]{20,}|akia[a-z0-9]{16}|asia[a-z0-9]{16})$/iu;
const CHALLENGE_PAGE =
  /(?:verify (?:that )?you are (?:a )?human|enable javascript and cookies|checking your browser|just a moment|attention required|cloudflare ray id|cf-chl-|captcha|bot verification|access denied|人机验证|验证码|安全验证|访问被拒绝)/iu;
const LOGIN_PAGE =
  /(?:sign in to continue|log in to continue|please (?:sign|log) in|login required|authentication required|请先登录|登录后(?:继续|查看)|请登录|账号登录)/iu;
const APP_SHELL = /(?:<script[\s>]|id=["'](?:root|app|__next)["']|__NEXT_DATA__|__NUXT__|data-reactroot|window\.__INITIAL_STATE__)/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function hasControlText(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function requestURL(request: unknown): string | undefined {
  if (!isRecord(request) || typeof request.url !== 'string') return undefined;
  return request.url;
}

function decoded(value: string): string {
  let current = value;
  for (let index = 0; index < 2; index += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function sensitiveQuery(url: URL): boolean {
  for (const [key, value] of url.searchParams) {
    if (SENSITIVE_QUERY_KEY.test(key)) return true;
    if (SENSITIVE_QUERY_VALUE.test(value) || SENSITIVE_QUERY_VALUE.test(decoded(value))) return true;
    if (/^(?:bearer|basic)\s+/iu.test(value)) return true;
  }
  return false;
}

export async function assertCloudFetchUrl(
  value: string,
  options: {
    readonly lookup?: (hostname: string) => Promise<readonly LookupEntry[]>;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<void> {
  if (value.length > 8_192 || hasControlText(value) || value.includes('\\')) {
    throw webError('Cloud fetch blocked: URL contains control characters, backslashes, or exceeds the safety limit', 'WEB_INVALID_URL');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw webError('Cloud fetch blocked: URL is invalid', 'WEB_INVALID_URL', { cause });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw webError('Cloud fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
  }
  if (url.username.length > 0 || url.password.length > 0 || url.hash.length > 0) {
    throw webError('Cloud fetch blocked: URL contains user information or a fragment', 'WEB_BLOCKED_URL');
  }
  if (sensitiveQuery(url)) {
    throw webError('Cloud fetch blocked: URL contains credentials or a signature', 'WEB_BLOCKED_URL');
  }
  const pathOnly = new URL(url.href);
  pathOnly.search = '';
  pathOnly.hash = '';
  if (requiresDirectFetch(pathOnly.href)) {
    throw webError('Cloud fetch blocked: URL path is restricted to direct HTTP', 'WEB_BLOCKED_URL');
  }
  await assertPublicHttpUrl(value, {
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
}

function visibleContent(result: WebFetchResult): { raw: string; text: string } {
  const raw = result.body.content;
  const text = result.body.kind === 'html' ? htmlToText(raw) : raw;
  return { raw, text };
}

export function cloudPageProblem(result: WebFetchResult, minimumContentChars = 40): string | undefined {
  if (!Number.isInteger(result.statusCode) || result.statusCode < 200 || result.statusCode >= 300) {
    return `HTTP status ${String(result.statusCode)} is not successful`;
  }
  const { raw, text } = visibleContent(result);
  const compact = text.replace(/\s+/gu, ' ').trim();
  if (compact.length === 0) return 'page body is empty';
  if (compact.length < minimumContentChars) {
    if (CHALLENGE_PAGE.test(compact.slice(0, 2_000))) return 'page is a bot challenge';
    if (LOGIN_PAGE.test(compact.slice(0, 2_000))) return 'page is a login wall';
    return `page body has only ${compact.length} visible characters`;
  }
  const head = compact.slice(0, 2_000);
  if (CHALLENGE_PAGE.test(head)) return 'page is a bot challenge';
  if (compact.length < 5_000 && LOGIN_PAGE.test(compact.slice(0, 1_000))) return 'page is a login wall';
  if (result.body.kind === 'html' && compact.length < 200 && APP_SHELL.test(raw)) return 'page is an empty client-rendered shell';
  return undefined;
}

function isCloudPermit(value: object | undefined): value is CloudPermitState {
  return value !== undefined && 'cloud' in value && typeof value.cloud === 'boolean';
}

function isFetchResult(value: unknown): value is WebFetchResult {
  return (
    isRecord(value) &&
    typeof value.statusCode === 'number' &&
    isRecord(value.body) &&
    (value.body.kind === 'html' || value.body.kind === 'text') &&
    typeof value.body.content === 'string'
  );
}

export class CloudFetchGuard<Request, Result = unknown> implements AttemptGuard<Request, Result> {
  declare settings: () => CloudPolicySettings;
  declare lookup: ((hostname: string) => Promise<readonly LookupEntry[]>) | undefined;
  declare env: NodeJS.ProcessEnv | undefined;
  declare minimumContentChars: number;

  constructor({ settings, lookup, env, minimumContentChars = 40 }: CloudPolicyOptions) {
    this.settings = settings;
    this.lookup = lookup;
    this.env = env;
    this.minimumContentChars = minimumContentChars;
  }

  async begin(context: AttemptContext<Request>): Promise<AttemptGuardDecision<Request>> {
    const cloud = context.capability === 'fetch' && CLOUD_FETCH_PROVIDERS.has(context.provider);
    if (!cloud) return { permit: { source: 'cloud-policy', state: { cloud: false } } };
    if (this.settings().cloudFetchEnabled !== true) return { skip: 'cloud fetching is disabled' };
    const url = requestURL(context.request);
    if (url === undefined) return { skip: 'cloud fetch request has no URL' };
    try {
      await assertCloudFetchUrl(url, {
        ...(this.lookup === undefined ? {} : { lookup: this.lookup }),
        ...(this.env === undefined ? {} : { env: this.env }),
      });
    } catch (error) {
      return { skip: error instanceof Error ? error.message : 'cloud URL failed safety validation' };
    }
    return { permit: { source: 'cloud-policy', state: { cloud: true } } };
  }

  async commit(permit: AttemptPermit, result: Result, context: AttemptContext<Request>): Promise<Result> {
    if (!isCloudPermit(permit.state) || !permit.state.cloud || context.capability !== 'fetch' || !isFetchResult(result)) return result;
    await assertCloudFetchUrl(result.url, {
      ...(this.lookup === undefined ? {} : { lookup: this.lookup }),
      ...(this.env === undefined ? {} : { env: this.env }),
    });
    const problem = cloudPageProblem(result, this.minimumContentChars);
    if (problem !== undefined) {
      throw webError(`Cloud fetch rejected: ${problem}`, 'WEB_INVALID_RESPONSE');
    }
    return result;
  }
}
