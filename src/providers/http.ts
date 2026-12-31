import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { currentFetchTurn, currentTurn, documentTarget } from '../turn.ts';
import { canRetainDocument, reusableInTurn } from '../turnPolicy.ts';
import { isHTTPURL, ProviderRequestError, readResponseText } from '../http.ts';
import { assertPublicHttpUrl } from '../host.ts';
import { fetchPinned } from '../pinnedFetch.ts';
import { emptyHtmlBody, htmlCharset, htmlSection, htmlToText, sectionParent, unreadableText } from '../clean.ts';
import { errorMessage, markInternalError, webError, webErrorCodeForHttpStatus } from '../errors.ts';
import { attemptTimeoutMs, isInternalDeadline, registerInternalDeadline } from '../deadline.ts';
import { accessGateKind, isScriptPrompt } from '../routingPolicy.ts';
import { type RoutedFetchRequest, USER_AGENT } from './shared.ts';
import { MAX_RESPONSE_BYTES, documentPolicy, missingPageError } from './httpCache.ts';
import type { HttpRouterSettings } from './httpCache.ts';
import { contentKind, dynamicShell, formatPage, indexedSection, readSection } from './httpPage.ts';

export type { HttpRouterSettings } from './httpCache.ts';
export { httpExpiry, reusePublicDocument, missingPageError } from './httpCache.ts';

export const HTTP_PROVIDER_ID = 'http';

type HostLookup = (hostname: string) => Promise<readonly (string | { readonly address?: unknown; readonly family?: number })[]>;

type PinnedResponse = Awaited<ReturnType<typeof fetchPinned>>;
type ResolvedAddresses = Awaited<ReturnType<typeof assertPublicHttpUrl>>;

function errorName(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : undefined;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const RASTER_TYPES = new Set([
  'image/png',
  'image/apng',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
  'image/jxl',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/x-png',
  'image/jpg',
  'image/x-ms-bmp',
]);

export class HttpFetchProvider {
  declare settings: () => HttpRouterSettings;
  declare lookup: HostLookup | undefined;
  declare fetchImpl: typeof fetchPinned;

  constructor({ settings, lookup, fetch }: { settings: () => HttpRouterSettings; lookup?: HostLookup; fetch?: typeof fetchPinned }) {
    this.settings = settings;
    this.lookup = lookup;
    this.fetchImpl = fetch ?? fetchPinned;
  }

  get id() {
    return HTTP_PROVIDER_ID;
  }

  get title() {
    return 'HTTP';
  }

  get description() {
    return {
      en: 'Fetches pages anonymously over HTTP(S). Converts GitHub HTML to Markdown and tries Markdown before truncating other long HTML pages.',
      zh: '通过 HTTP(S) 匿名直连。GitHub 的 HTML 页面转为 Markdown。其他 HTML 页面超长时，先尝试转为 Markdown 以保留完整正文。',
    };
  }

  available() {
    return this.settings().http.enabled === true;
  }

  async ready() {
    return true;
  }

  private async fetchWithRedirects(
    firstUrl: string,
    addresses: ResolvedAddresses,
    settings: HttpRouterSettings,
    requestSignal: AbortSignal,
    validator?: string,
  ): Promise<{ response: PinnedResponse; url: string }> {
    let current = firstUrl;
    let resolved = addresses;
    for (let hop = 0; ; hop += 1) {
      const turn = currentTurn();
      turn?.trackRequest(undefined, hop > 0);
      const conditional = hop === 0 && validator;
      if (turn && conditional) turn.stats.conditionalRequests++;
      const response = await this.fetchImpl(current, {
        addresses: resolved,
        viaHostProxy: settings.fetchViaHostProxy === true,
        redirect: 'manual',
        headers: {
          ...(conditional ? { 'if-none-match': conditional } : {}),
          'accept-encoding': 'gzip',
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml,text/plain,*/*',
        },
        signal: requestSignal,
      });
      if (response === undefined) {
        throw webError('HTTP fetch produced no response', 'WEB_PROVIDER_ERROR');
      }
      if (hop > 0 && response.status === 304) {
        await response.body?.cancel().catch(() => {});
        throw webError('Unexpected HTTP 304 after redirect', 'WEB_INVALID_RESPONSE');
      }
      if (!REDIRECT_STATUSES.has(response.status)) return { response, url: current };
      const location = response.headers.get('location');
      if (location === null) return { response, url: current };
      await response.body?.cancel().catch(() => {});
      if (hop === MAX_REDIRECTS) {
        throw webError(`HTTP fetch exceeded ${MAX_REDIRECTS} redirects`, 'WEB_REDIRECT_BLOCKED');
      }
      const next = new URL(location, current);
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw webError('HTTP fetch redirected to a non-HTTP URL', 'WEB_REDIRECT_BLOCKED');
      }
      resolved = await assertPublicHttpUrl(next.href, { lookup: this.lookup });
      current = next.href;
    }
  }

  async fetch(request: RoutedFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    if (!isHTTPURL(request.url)) {
      throw webError('url must be an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    }
    const addresses = await assertPublicHttpUrl(request.url, { lookup: this.lookup });
    const target = documentTarget(request.url);
    const turn =
      target && addresses && !settings.fetchViaHostProxy && settings.fetchCacheMaxEntries && settings.fetchCacheTtlMs
        ? currentFetchTurn()
        : undefined;
    if (!target || !turn) return this.readPage(request, settings, addresses, signal, target?.id);
    const { key, id } = target;
    while (turn.active && !signal?.aborted) {
      const wait = turn.reading.get(key);
      if (!wait) break;
      if (!signal) await wait;
      else {
        const cancelled = Promise.withResolvers<void>();
        const stop = () => cancelled.resolve();
        signal.addEventListener('abort', stop, { once: true });
        try {
          if (!signal.aborted) await Promise.race([wait, cancelled.promise]);
        } finally {
          signal.removeEventListener('abort', stop);
        }
      }
    }
    const cancelled = signal?.aborted === true;
    const doc = turn.documents.get(key);
    const valid = doc && reusableInTurn(Date.now() - doc.at, doc.ttl, cancelled);
    const candidate = valid && id && 'etag' in doc ? doc : undefined;
    if (turn.active && valid && !('etag' in doc)) {
      turn.documents.delete(key);
      turn.documents.set(key, doc);
      if (id) {
        const result =
          'html' in doc
            ? readSection(doc.html, id, request.url, settings.maxFetchChars, () => true)
            : indexedSection(doc.content, doc.ranges.get(id), request.url, settings.maxFetchChars);
        if (result) {
          turn.stats.sectionReads++;
          turn.stats.sectionReuses++;
          return result;
        }
      }
      const parent = sectionParent(id);
      if ('html' in doc && (!id || (parent && htmlSection(doc.html, parent)))) {
        turn.stats.cacheHits++;
        return formatPage(doc.html, 'html', 200, request.url, true, settings, { at: doc.at, ttl: doc.ttl }, id);
      }
    }
    if (cancelled || !turn.active) throw webError('HTTP fetch aborted', 'WEB_ABORTED', { cause: signal?.reason });
    turn.documents.delete(key);
    const pending = Promise.withResolvers<void>();
    turn.reading.set(key, pending.promise);
    try {
      return await this.readPage(
        request,
        settings,
        addresses,
        signal,
        id,
        (html, headers) => {
          if (!canRetainDocument(turn.active, turn.reading.get(key) === pending.promise, signal?.aborted === true)) return false;
          const policy = documentPolicy(headers, settings.fetchCacheTtlMs ?? 0);
          if (!policy) return false;
          const { ttl, etag } = policy;
          const at = Date.now();
          const entries = settings.fetchCacheMaxEntries ?? 0;
          if (ttl > 0) turn.remember(key, { html, at, ttl }, entries, MAX_RESPONSE_BYTES);
          else {
            if (!etag || !request.url.startsWith('https:') || !settings.fetchCacheTtlMs) return false;
            turn.remember(key, { html, etag, at, ttl: settings.fetchCacheTtlMs }, entries, MAX_RESPONSE_BYTES);
          }
          return turn.documents.has(key);
        },
        candidate && {
          etag: candidate.etag,
          confirm: (keep) => {
            if (
              !canRetainDocument(turn.active, turn.reading.get(key) === pending.promise, signal?.aborted === true) ||
              !reusableInTurn(Date.now() - candidate.at, candidate.ttl, false)
            )
              return;
            if (keep) turn.remember(key, candidate, settings.fetchCacheMaxEntries ?? 0, MAX_RESPONSE_BYTES);
            turn.stats.notModified++;
            return candidate.html;
          },
        },
      );
    } finally {
      if (turn.reading.get(key) === pending.promise) turn.reading.delete(key);
      pending.resolve();
    }
  }

  private async readPage(
    request: RoutedFetchRequest,
    settings: HttpRouterSettings,
    addresses: ResolvedAddresses,
    signal: AbortSignal | undefined,
    sectionId?: string,
    remember?: (html: string, headers: Headers) => boolean,
    validation?: { etag: string; confirm: (keep: boolean) => string | undefined },
  ): Promise<WebFetchResult> {
    const startedAt = Date.now();
    const timeoutMs = attemptTimeoutMs(settings.requestTimeoutMs, request.fetchDeadlineAt, Date.now());
    const timeout = registerInternalDeadline(AbortSignal.timeout(timeoutMs));
    const requestSignal = signal === undefined ? timeout : registerInternalDeadline(AbortSignal.any([signal, timeout]), timeout);
    const timedOut = (cause: unknown) =>
      webError(
        `HTTP fetch timed out after ${Date.now() - startedAt} ms (provider ${HTTP_PROVIDER_ID}, budget ${timeoutMs} ms)`,
        'WEB_FETCH_TIMEOUT',
        { cause },
      );
    const callerCancelled = () => signal?.aborted === true && !isInternalDeadline(signal);
    const statusFailure = (status: number, cause?: unknown, code?: string, message?: string) => {
      const failure: Error & { code: string; status?: number } = webError(
        message ?? `HTTP fetch failed (HTTP ${status})`,
        code ?? webErrorCodeForHttpStatus(status),
        cause === undefined ? undefined : { cause },
      );
      failure.status = status;
      if (status === 401 || status === 403) markInternalError(failure, { source: 'fetch-target-access' });
      return failure;
    };

    let outcome: { response: PinnedResponse; url: string };
    try {
      outcome = await this.fetchWithRedirects(request.url, addresses, settings, requestSignal, validation?.etag);
    } catch (error) {
      if (errorName(error) === 'WebError') throw error;
      if (callerCancelled()) {
        throw webError('HTTP fetch aborted', 'WEB_ABORTED', { cause: signal?.reason ?? error });
      }
      if (errorName(error) === 'TimeoutError' || timeout.aborted === true || signal?.aborted === true) {
        throw timedOut(error);
      }
      throw webError(`HTTP fetch failed: ${errorMessage(error)}`, 'WEB_PROVIDER_ERROR', { cause: error });
    }
    const { response, url: current } = outcome;
    if (response.status === 304) {
      await response.body?.cancel().catch(() => {});
      if (callerCancelled()) throw webError('HTTP fetch aborted', 'WEB_ABORTED', { cause: signal?.reason });
      if (requestSignal.aborted) throw timedOut(requestSignal.reason);
      const policy = documentPolicy(response.headers, settings.fetchCacheTtlMs ?? 0);
      const etag = response.headers.get('etag');
      const matches =
        validation && current === request.url && policy && etag?.replace(/^W\//u, '') === validation.etag.replace(/^W\//u, '');
      const html = matches ? validation.confirm(!policy.immediate) : undefined;
      if (!html || !sectionId)
        throw markInternalError(webError('Unconfirmed HTTP document', 'WEB_INVALID_RESPONSE'), { source: 'fetch-target-content' });
      const section = readSection(html, sectionId, current, settings.maxFetchChars, () => !policy?.immediate);
      const turn = currentFetchTurn();
      if (turn && section) turn.stats.sectionReads++;
      const result = section ?? formatPage(html, 'html', 200, current, true, settings, { at: Date.now(), ttl: 0 }, sectionId);
      turn?.excludedBodies.add(result);
      return result;
    }
    const contentType = response.headers.get('content-type') ?? '';
    const type = contentType.split(';', 1)[0].trim().toLowerCase();
    const kind = contentKind(type);
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel().catch(() => {});
      throw missingPageError(response.status);
    }
    if (response.status === 403 || response.status === 429 || response.status >= 500 || (response.status === 401 && kind === undefined)) {
      await response.body?.cancel().catch(() => {});
      throw statusFailure(response.status);
    }
    if (kind === undefined) {
      await response.body?.cancel().catch(() => {});
      const failure = webError(
        `HTTP fetch does not support content type ${contentType.length > 0 ? contentType : '(missing)'}`,
        'WEB_UNSUPPORTED_CONTENT_TYPE',
      );
      if (response.ok && RASTER_TYPES.has(type)) markInternalError(failure, { source: 'fetch-target-raster' });
      throw failure;
    }

    let text;
    try {
      text = await readResponseText(response, {
        onBodyRead: (bytes) => {
          const turn = currentTurn();
          if (turn && !settings.fetchViaHostProxy) turn.stats.directBodyBytes += bytes;
        },
        htmlCharset: type === 'text/html' ? htmlCharset : undefined,
        maxBytes: MAX_RESPONSE_BYTES,
        signal,
        timeoutSignal: timeout,
        provider: 'HTTP',
        operation: 'fetch',
        timeoutMs,
        timeoutCode: 'WEB_FETCH_TIMEOUT',
        tooLargeCode: 'WEB_FETCH_TOO_LARGE',
      });
    } catch (error) {
      const failure = error instanceof ProviderRequestError ? error : undefined;
      if (failure?.code === 'WEB_ABORTED' && callerCancelled()) {
        throw webError(errorMessage(error), 'WEB_ABORTED', { cause: error });
      }
      if (failure?.code === 'WEB_ABORTED' || failure?.code === 'WEB_FETCH_TIMEOUT') {
        const timeoutFailure = timedOut(error);
        if (response.status === 401) {
          throw statusFailure(response.status, error, 'WEB_FETCH_TIMEOUT', errorMessage(timeoutFailure));
        }
        throw timeoutFailure;
      }
      if (response.status === 401) {
        throw statusFailure(response.status, error, failure?.code ?? 'WEB_PROVIDER_ERROR', errorMessage(error));
      }
      const rejected = webError(errorMessage(error), failure?.code ?? 'WEB_PROVIDER_ERROR', { cause: error });
      if (failure?.code === 'WEB_INVALID_RESPONSE') markInternalError(rejected, { source: 'fetch-target-content' });
      throw rejected;
    }
    const visible = kind === 'html' ? htmlToText(text) : text;
    if (response.status !== 401 && accessGateKind(visible, kind === 'html' ? text : undefined) !== undefined) {
      throw markInternalError(webError('HTTP fetch stopped at a challenge or login page', 'WEB_BLOCKED_URL'), {
        source: 'fetch-target-access',
      });
    }
    const shell = kind === 'html' && response.status !== 401 ? dynamicShell(text, visible, settings.minDirectHtmlChars) : undefined;
    if (response.status !== 401 && (isScriptPrompt(visible) || shell !== undefined)) {
      const failure = webError('HTTP fetch returned a client-rendered app shell without readable content', 'WEB_INVALID_RESPONSE');
      if (response.ok && kind === 'html') throw markInternalError(failure, { source: 'fetch-target-dynamic', ...shell });
      throw failure;
    }
    if (response.ok && (unreadableText(visible) || (kind === 'html' ? emptyHtmlBody(text, visible, sectionId) : !visible.trim()))) {
      throw markInternalError(webError('HTTP fetch returned no readable body', 'WEB_INVALID_RESPONSE'), {
        source: 'fetch-target-content',
      });
    }
    const retention = { at: Date.now(), ttl: documentPolicy(response.headers, settings.fetchCacheTtlMs ?? 0)?.ttl ?? 0 };
    if (kind === 'html' && response.status === 200 && current === request.url) {
      const result =
        sectionId && readSection(text, sectionId, current, settings.maxFetchChars, () => remember?.(text, response.headers) === true);
      if (result) {
        const turn = currentTurn();
        if (turn) turn.stats.sectionReads++;
        if (!(retention.ttl > 0)) turn?.excludedBodies.add(result);
        return result;
      }
      if (/<(?:section|figure|table|p|h[1-6])\b[^<>]*\sid\s*=|<a\b[^<>]*\s(?:name|id)\s*=/iu.test(text)) remember?.(text, response.headers);
    }
    const page = formatPage(text, kind, response.status, current, current === request.url, settings, retention, sectionId);
    if (!(retention.ttl > 0)) currentFetchTurn()?.excludedBodies.add(page);
    return page;
  }
}
