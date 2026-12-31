import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { isPublicFetchRequest, isPublicSearchRequest } from '../cacheKey.ts';
import { assertCloudFetchUrl } from '../cloudPolicy.ts';
import { hasErrorCode, markInternalError, webError } from '../errors.ts';
import { requestJSON } from '../http.ts';
import { ProviderSkipError } from '../providerRunner.ts';
import { parseQuerySyntax } from '../query.ts';
import { constrainSearchResult } from '../routingPolicy.ts';
import { specializedSite } from '../sitePolicy.ts';
import { clampCount, dateBoundary, queryWithoutOperators, textResult, USER_AGENT } from './shared.ts';
import type { ProviderEntry } from './guards.ts';
import { renderXPost } from './xContent.ts';
import { readSession, searchSession } from './xSession.ts';
import { createXRequest } from '../xProxy.ts';

export const X_SESSION_COOKIE_REF = 'DSH_REACH_X_COOKIE';
export const X_FXEMBED_PROBE_URL = 'https://x.com/jack/status/20';
export const X_FXEMBED_BASE_URL = 'https://api.fxtwitter.com/status/';

type CookieResolver = (reference: string | undefined) => Promise<string | undefined>;

export interface XProviderSettings {
  readonly xSessionEnabled: boolean;
  readonly fxEmbedEnabled: boolean;
  readonly xProxyUrl?: string;
  readonly maxFetchChars: number;
  readonly maxSnippetChars: number;
  readonly requestTimeoutMs: number;
}

export function isXUrl(rawUrl: string | undefined): boolean {
  if (typeof rawUrl !== 'string') return false;
  const target = URL.parse(rawUrl);
  return target !== null && specializedSite(target.hostname) === 'x';
}

export function isXSearchQuery(query: string): boolean {
  return [...query.matchAll(/(?:^|\s)site:(\S+)/giu)].some(
    (match) => specializedSite((match[1] ?? '').split(/[/?#:]/u)[0].replace(/\.+$/u, '')) === 'x',
  );
}

export function xSpecialistEnabled(settings: object): boolean {
  return (
    ('xSessionEnabled' in settings && settings.xSessionEnabled === true) ||
    ('fxEmbedEnabled' in settings && settings.fxEmbedEnabled === true)
  );
}

export function validateXFetchInput(request: WebFetchRequest): string {
  const target = URL.parse(request.url);
  const id =
    target && isXUrl(request.url)
      ? /^\/(?:[a-z0-9_]{1,15}\/(?:status|article)|i\/web\/status)\/([1-9]\d{0,19})\/?$/iu.exec(target.pathname)?.[1]
      : undefined;
  if (
    !target ||
    id === undefined ||
    target.protocol !== 'https:' ||
    target.port !== '' ||
    target.search !== '' ||
    target.hash !== '' ||
    !isPublicFetchRequest(request)
  ) {
    throw webError('Use the original HTTPS X post URL without credentials, a query or a fragment.', 'WEB_BLOCKED_URL');
  }
  return id;
}

export function validateXSearchInput(request: WebSearchRequest): void {
  const syntax = parseQuerySyntax(request.query);
  const sites = [...request.query.matchAll(/(?:^|\s)site:(\S+)/giu)];
  const term = queryWithoutOperators(request.query, syntax);
  if (
    sites.length !== 1 ||
    specializedSite(syntax.site) !== 'x' ||
    !isPublicSearchRequest(request) ||
    term === request.query.trim() ||
    /(?:^|\s)site:/iu.test(term)
  ) {
    throw webError('X search requires one public site query.', 'WEB_BLOCKED_URL');
  }
  const to = dateBoundary(syntax.before, { endOfPeriod: true });
  const untilTime = to === undefined ? undefined : Date.parse(to) + 86400000;
  if (untilTime !== undefined && new Date(untilTime).getUTCFullYear() > 9999)
    throw webError('X search before date exceeds the supported range.', 'WEB_INVALID_URL');
}

function sessionSignal(settings: XProviderSettings, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(settings.requestTimeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function readCookieOrSkip(resolve: CookieResolver): Promise<string | undefined> {
  const primary = await resolve(X_SESSION_COOKIE_REF);
  const cookie = primary?.trim() ? primary : await resolve('X_COOKIE');
  if (!cookie || !/(?:^|;)\s*auth_token=/iu.test(cookie)) {
    throw new ProviderSkipError('Set DSH_REACH_X_COOKIE with auth_token for X session access.', {
      attempted: false,
      code: 'WEB_PROVIDER_CREDENTIAL_MISSING',
      message: 'Set DSH_REACH_X_COOKIE with auth_token for X session access.',
    });
  }
  return cookie;
}

async function runSessionSearch(
  request: WebSearchRequest,
  settings: XProviderSettings,
  resolve: CookieResolver,
  signal?: AbortSignal,
): Promise<WebSearchResult> {
  validateXSearchInput(request);
  const syntax = parseQuerySyntax(request.query);
  const term = queryWithoutOperators(request.query, syntax);
  const from = dateBoundary(syntax.after);
  const to = dateBoundary(syntax.before, { endOfPeriod: true });
  const untilTime = to === undefined ? undefined : Date.parse(to) + 86400000;
  const until = untilTime === undefined ? undefined : new Date(untilTime).toISOString().slice(0, 10);
  const query = [term, from && 'since:' + from, until && 'until:' + until].filter(Boolean).join(' ');
  const active = sessionSignal(settings, signal);
  active.throwIfAborted();
  const result = await searchSession(
    query,
    clampCount(request.maxResults, 10, 20),
    await readCookieOrSkip(resolve),
    active,
    createXRequest(settings.xProxyUrl),
  );
  const sources = result.sources.map((source) => ({ ...source, snippet: source.snippet?.slice(0, settings.maxSnippetChars) }));
  return constrainSearchResult({ ...result, sources }, { ...syntax, site: 'x.com' });
}

async function runSessionFetch(
  request: WebFetchRequest,
  pathname: string,
  id: string,
  settings: XProviderSettings,
  resolve: CookieResolver,
  signal?: AbortSignal,
): Promise<WebFetchResult> {
  const active = sessionSignal(settings, signal);
  active.throwIfAborted();
  await assertCloudFetchUrl(request.url);
  active.throwIfAborted();
  const cookie = await readCookieOrSkip(resolve);
  const content = await readSession(pathname, id, cookie, active, createXRequest(settings.xProxyUrl)).catch((error: unknown) => {
    if (hasErrorCode(error, 'WEB_INVALID_RESPONSE')) {
      throw markInternalError(error as Error, { source: 'fetch-target-content' });
    }
    throw error;
  });
  if (!content?.trim())
    throw markInternalError(webError('X returned no matching post or article body.', 'WEB_INVALID_RESPONSE'), {
      source: 'fetch-target-content',
    });
  return textResult(request.url, content, settings.maxFetchChars);
}

async function runFxEmbedFetch(
  request: WebFetchRequest,
  id: string,
  settings: XProviderSettings,
  signal?: AbortSignal,
): Promise<WebFetchResult> {
  const active = sessionSignal(settings, signal);
  active.throwIfAborted();
  await assertCloudFetchUrl(request.url);
  active.throwIfAborted();
  const proxyRequest = createXRequest(settings.xProxyUrl);
  const { data } = await requestJSON(X_FXEMBED_BASE_URL + id, {
    provider: 'fxembed',
    operation: 'fetch',
    headers: { 'user-agent': USER_AGENT },
    networkMode: proxyRequest !== undefined ? 'auto' : 'direct',
    redirect: 'error',
    maxBytes: 5_000_000,
    signal: active,
    timeoutMs: settings.requestTimeoutMs,
    ...(proxyRequest === undefined ? {} : { request: proxyRequest }),
  }).catch(() => {
    throw webError('FxEmbed could not retrieve the requested post.', active.aborted ? 'WEB_ABORTED' : 'WEB_PROVIDER_ERROR');
  });
  const content = renderXPost(data, id, /\/article\//iu.test(new URL(request.url).pathname));
  if (!content?.trim())
    throw markInternalError(webError('X returned no matching post or article body.', 'WEB_INVALID_RESPONSE'), {
      source: 'fetch-target-content',
    });
  return textResult(request.url, content, settings.maxFetchChars);
}

function canFallbackSessionToFxEmbed(error: unknown): boolean {
  return hasErrorCode(error, 'WEB_PROVIDER_ERROR') || hasErrorCode(error, 'WEB_FETCH_TIMEOUT') || hasErrorCode(error, 'WEB_RATE_LIMITED');
}

export function createXProvider({
  settings,
  resolveKey,
}: {
  settings: () => XProviderSettings;
  resolveKey: CookieResolver;
}): ProviderEntry {
  const canSearch = () => settings().xSessionEnabled === true;
  const canFetch = () => xSpecialistEnabled(settings());
  const search = async (request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> => {
    if (!canSearch()) throw new ProviderSkipError('x: session search is disabled');
    if (!isXSearchQuery(request.query)) throw new ProviderSkipError('x: search query is not site:x.com');
    return runSessionSearch(request, settings(), resolveKey, signal);
  };
  const fetch = async (request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> => {
    if (!canFetch()) throw new ProviderSkipError('x: X source is disabled');
    if (!isXUrl(request.url)) throw new ProviderSkipError('x: target is not x.com');
    const id = validateXFetchInput(request);
    const s = settings();
    if (s.xSessionEnabled === true) {
      try {
        const target = new URL(request.url);
        return await runSessionFetch(request, target.pathname, id, s, resolveKey, signal);
      } catch (error) {
        if (signal?.aborted === true || !s.fxEmbedEnabled || !canFallbackSessionToFxEmbed(error)) throw error;
      }
    }
    return runFxEmbedFetch(request, id, s, signal);
  };
  return {
    id: 'x',
    title: 'X (Twitter)',
    description: {
      en: 'Reads X posts and Articles via X session or public FxEmbed, and searches site:x.com with X session.',
      zh: '使用 X 登录态或 FxEmbed 读取 X 帖子和长文，使用 X 登录态搜索 site:x.com。',
    },
    probeUrl: X_FXEMBED_PROBE_URL,
    available: canFetch,
    ready: async () => canFetch(),
    search,
    fetch,
  };
}
