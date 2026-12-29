import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { isPublicFetchRequest, isPublicSearchRequest } from '../cacheKey.ts';
import { assertCloudFetchUrl } from '../cloudPolicy.ts';
import type { KeyResolver } from '../credentials.ts';
import { webError } from '../errors.ts';
import { requestJSON } from '../http.ts';
import { parseQuerySyntax } from '../query.ts';
import { constrainSearchResult } from '../routingPolicy.ts';
import { specializedSite } from '../sitePolicy.ts';
import { trackOutcome } from '../turn.ts';
import { clampCount, dateBoundary, queryWithoutOperators, textResult, USER_AGENT } from './shared.ts';
import { renderXPost } from './xContent.ts';
import { readSession, searchSession } from './xSession.ts';

export interface SiteSettings {
  readonly xSessionEnabled: boolean;
  readonly fxEmbedEnabled: boolean;
  readonly maxFetchChars: number;
  readonly maxSnippetChars: number;
  readonly requestTimeoutMs: number;
}

function sessionSignal(settings: SiteSettings, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(settings.requestTimeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function measured<T extends WebFetchResult | WebSearchResult>(
  provider: string,
  capability: 'fetch' | 'search',
  run: () => Promise<T>,
) {
  let result: T | undefined;
  try {
    result = await run();
    return result;
  } finally {
    trackOutcome(provider, capability, result);
  }
}

export function siteSearch(request: WebSearchRequest, settings: SiteSettings, resolve: KeyResolver, signal?: AbortSignal) {
  if (settings.xSessionEnabled !== true) return;
  const syntax = parseQuerySyntax(request.query);
  const sites = [...request.query.matchAll(/(?:^|\s)site:(\S+)/giu)];
  if (!sites.some((match) => specializedSite(match[1].split(/[/?#:]/u)[0].replace(/\.+$/u, '')) === 'x')) return;
  return measured('x', 'search', async () => {
    const active = sessionSignal(settings, signal);
    active.throwIfAborted();
    const term = queryWithoutOperators(request.query, syntax);
    if (
      sites.length !== 1 ||
      specializedSite(syntax.site) !== 'x' ||
      !isPublicSearchRequest(request) ||
      term === request.query.trim() ||
      /(?:^|\s)site:/iu.test(term)
    )
      throw webError('X search requires one public site query.', 'WEB_BLOCKED_URL');
    const from = dateBoundary(syntax.after);
    const to = dateBoundary(syntax.before, { endOfPeriod: true });
    const untilTime = to === undefined ? undefined : Date.parse(to) + 86400000;
    if (untilTime !== undefined && new Date(untilTime).getUTCFullYear() > 9999)
      throw webError('X search before date exceeds the supported range.', 'WEB_INVALID_URL');
    const until = untilTime === undefined ? undefined : new Date(untilTime).toISOString().slice(0, 10);
    const query = [term, from && 'since:' + from, until && 'until:' + until].filter(Boolean).join(' ');
    const result = await searchSession(query, clampCount(request.maxResults, 10, 20), await resolve('DSH_REACH_X_COOKIE'), active);
    const sources = result.sources.map((source) => ({ ...source, snippet: source.snippet?.slice(0, settings.maxSnippetChars) }));
    return constrainSearchResult({ ...result, sources }, { ...syntax, site: 'x.com' });
  });
}

export function siteFetch(request: WebFetchRequest, settings: SiteSettings, resolve: KeyResolver, signal?: AbortSignal) {
  const session = settings.xSessionEnabled === true;
  if (!session && settings.fxEmbedEnabled !== true) return;
  const target = URL.parse(request.url);
  if (!target || specializedSite(target.hostname) !== 'x') return;
  const match = /^\/(?:[a-z0-9_]{1,15}\/(?:status|article)|i\/web\/status)\/([1-9]\d{0,19})\/?$/iu.exec(target.pathname);
  if (!match && !session) return;
  return measured(session ? 'x' : 'fxembed', 'fetch', async () => {
    const active = sessionSignal(settings, signal);
    active.throwIfAborted();
    if (!match || target.protocol !== 'https:' || target.port || target.search || target.hash || !isPublicFetchRequest(request)) {
      throw webError('Use the original HTTPS X post URL without credentials, a query or a fragment.', 'WEB_BLOCKED_URL');
    }
    await assertCloudFetchUrl(request.url);
    active.throwIfAborted();
    const id = match[1];
    let content: string | undefined;
    if (session) {
      content = await readSession(target.pathname, id, await resolve('DSH_REACH_X_COOKIE'), active);
    } else {
      const { data } = await requestJSON('https://api.fxtwitter.com/status/' + id, {
        provider: 'fxembed',
        operation: 'fetch',
        headers: { 'user-agent': USER_AGENT },
        networkMode: 'direct',
        redirect: 'error',
        maxBytes: 5_000_000,
        signal: active,
        timeoutMs: settings.requestTimeoutMs,
      }).catch(() => {
        throw webError('FxEmbed could not retrieve the requested post.', active.aborted ? 'WEB_ABORTED' : 'WEB_PROVIDER_ERROR');
      });
      content = renderXPost(data, id, /\/article\//iu.test(target.pathname));
    }
    if (!content?.trim()) throw webError('X returned no matching post or article body.', 'WEB_INVALID_RESPONSE');
    return textResult(request.url, content, settings.maxFetchChars);
  });
}
