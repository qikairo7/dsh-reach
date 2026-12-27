import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { isHTTPURL, ProviderRequestError, readResponseText } from '../http.ts';
import { assertPublicHttpUrl } from '../host.ts';
import { fetchPinned } from '../pinnedFetch.ts';
import { hasArticleBody, htmlToMarkdown, htmlToText, isGitHubHost } from '../clean.ts';
import { errorMessage, markInternalError } from '../errors.ts';
import { webError, webErrorCodeForHttpStatus } from '../errors.ts';
import { attemptTimeoutMs } from '../deadline.ts';
import { accessGateKind, isScriptPrompt } from '../routingPolicy.ts';
import { type RoutedFetchRequest, USER_AGENT } from './shared.ts';

export const HTTP_PROVIDER_ID = 'http';

export interface HttpRouterSettings {
  http: { enabled?: boolean };
  requestTimeoutMs: number;
  fetchViaHostProxy?: boolean;
  maxFetchChars: number;
  minDirectHtmlChars: number;
}

type HostLookup = (hostname: string) => Promise<readonly (string | { readonly address?: unknown; readonly family?: number })[]>;

type PinnedResponse = Awaited<ReturnType<typeof fetchPinned>>;
type ResolvedAddresses = Awaited<ReturnType<typeof assertPublicHttpUrl>>;

function errorName(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : undefined;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 5_000_000;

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

function contentKind(type: string): 'html' | 'text' | undefined {
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type.endsWith('+json') ||
    type === 'application/xml' ||
    type.endsWith('+xml') ||
    type === 'application/javascript' ||
    type === 'application/x-javascript'
  ) {
    return 'text';
  }
  return undefined;
}

function truncateMarkdown(content: string, limit: number): string {
  const prefix = content.slice(0, limit);
  const boundary = prefix.lastIndexOf('](');
  if (boundary < 0 || prefix.includes(')', boundary)) return prefix;
  if (!content.startsWith('](https://', boundary) && !content.startsWith('](http://', boundary)) return prefix;
  return prefix.slice(0, boundary).replace(/\[((?:\\.|[^[\]\\\n])*)$/u, '$1');
}

const SPA_VISIBLE_TEXT_MIN_CHARS = 200;

function renderDelayMs(script: string, writeAt: number): number | undefined {
  const timer = script.search(/\bsetTimeout\s*\(/u);
  if (timer < 0 || timer >= writeAt) return undefined;
  const delay = /\}\s*,\s*([\w$]{1,64})\s*\)/u.exec(script.slice(writeAt))?.[1];
  if (!delay) return undefined;
  if (/^\d{4,5}$/u.test(delay)) return Number(delay);
  for (const match of script.slice(0, timer).matchAll(/\b(?:const|let|var)\s+([\w$]{1,64})\s*=\s*(\d{4,5})(?=\s*(?:[;\r\n]|$))/gu)) {
    if (match[1] === delay) return Number(match[2]);
  }
  return undefined;
}

function dynamicShell(html: string, visible: string, minChars: number): { renderDelayMs?: number } | undefined {
  if (visible.length >= SPA_VISIBLE_TEXT_MIN_CHARS || hasArticleBody(html)) return undefined;
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)(?:<\/script\s*>|$)/giu)) {
    const script = match[1];
    const writeAt = script.search(/\.(?:innerHTML|outerHTML)\s*\+?=|\.(?:insertAdjacentHTML|replaceChildren|appendChild)\s*\(/u);
    if (writeAt >= 0 && /\b(?:getElementById|querySelector|fetch)\s*\(/u.test(script)) {
      return { renderDelayMs: renderDelayMs(script, writeAt) };
    }
    if (/\bdocument\.write(?:ln)?\s*\(/u.test(script) && /\b(?:for|map|join)\s*\(/u.test(script)) return {};
    if (/\b(?:createApp|createRoot|hydrateRoot)\s*\(/u.test(script) && /\.(?:mount|render)\s*\(/u.test(script)) return {};
  }
  if (html.length >= minChars && !/<script\b[^>]*>[^<]*[^\s<]/iu.test(html)) return undefined;
  if (
    /<script[\s>]/iu.test(html) &&
    /(id=["'](?:root|app|__next|__nuxt)["']|__NEXT_DATA__|__NUXT__|data-reactroot|window\.__INITIAL_STATE__)/iu.test(html)
  )
    return {};
  return undefined;
}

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
  ): Promise<{ response: PinnedResponse; url: string }> {
    let current = firstUrl;
    let resolved = addresses;
    for (let hop = 0; ; hop += 1) {
      const response = await this.fetchImpl(current, {
        addresses: resolved,
        viaHostProxy: settings.fetchViaHostProxy === true,
        redirect: 'manual',
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml,text/plain,*/*',
        },
        signal: requestSignal,
      });
      if (response === undefined) {
        throw webError('HTTP fetch produced no response', 'WEB_PROVIDER_ERROR');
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
    const startedAt = Date.now();
    const timeoutMs = attemptTimeoutMs(settings.requestTimeoutMs, request.fetchDeadlineAt, Date.now());
    const timeout = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const timedOut = (cause: unknown) =>
      webError(
        `HTTP fetch timed out after ${Date.now() - startedAt} ms (provider ${HTTP_PROVIDER_ID}, budget ${timeoutMs} ms)`,
        'WEB_FETCH_TIMEOUT',
        { cause },
      );
    const callerCancelled = () => signal?.aborted === true && signal.reason?.name !== 'TimeoutError';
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
      outcome = await this.fetchWithRedirects(request.url, addresses, settings, requestSignal);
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
    const contentType = response.headers.get('content-type') ?? '';
    const type = contentType.split(';', 1)[0].trim().toLowerCase();
    const kind = contentKind(type);
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel().catch(() => {});
      throw statusFailure(
        response.status,
        undefined,
        undefined,
        `HTTP fetch failed (HTTP ${response.status}). The target page was not found; search for the current URL with web_search instead of quoting this page.`,
      );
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
      throw webError(errorMessage(error), failure?.code ?? 'WEB_PROVIDER_ERROR', { cause: error });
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
    const github = kind === 'html' && isGitHubHost(current);
    const convertOverlongHtml =
      kind === 'html' && !github && response.status >= 200 && response.status < 300 && text.length > settings.maxFetchChars;
    if (github || convertOverlongHtml) {
      const content = htmlToMarkdown(text, current, settings.maxFetchChars);
      const truncated = content.length > settings.maxFetchChars;
      if (github || content.trim().length > 0) {
        return {
          url: current,
          statusCode: response.status,
          body: {
            kind: 'text',
            content: truncated ? truncateMarkdown(content, settings.maxFetchChars) : content,
          },
          truncated,
        };
      }
    }
    const truncated = text.length > settings.maxFetchChars;
    return {
      url: current,
      statusCode: response.status,
      body: { kind, content: truncated ? text.slice(0, settings.maxFetchChars) : text },
      truncated,
    };
  }
}
