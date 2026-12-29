import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { currentFetchTurn, documentTarget } from '../turn.ts';
import { reusableInTurn } from '../turnPolicy.ts';
import { webError, webErrorCodeForHttpStatus } from '../errors.ts';
import type { SectionRanges } from '../clean.ts';

export interface HttpRouterSettings {
  http: { enabled?: boolean };
  requestTimeoutMs: number;
  fetchViaHostProxy?: boolean;
  maxFetchChars: number;
  fetchCacheTtlMs?: number;
  fetchCacheMaxEntries?: number;
  minDirectHtmlChars: number;
}

export const MAX_RESPONSE_BYTES = 5_000_000;

export function missingPageError(status: number) {
  return Object.assign(
    webError(
      `HTTP fetch failed (HTTP ${status}). The target page was not found; search for the current URL with web_search instead of quoting this page.`,
      webErrorCodeForHttpStatus(status),
    ),
    { status },
  );
}

export function documentPolicy(headers: Headers, ttl: number) {
  if (
    headers.has('set-cookie') ||
    headers
      .get('vary')
      ?.split(',')
      .some((field) => !/^(accept|user-agent|accept-encoding)$/iu.test(field.trim()))
  )
    return;
  const age = headers.get('age') ?? '0';
  if (!/^\d{1,15}$/u.test(age)) return;
  let seconds: number | undefined;
  let shared = false;
  for (const part of (headers.get('cache-control') ?? '').toLowerCase().split(',')) {
    const directive = part.trim();
    if (/^(?:no-cache|no-store|private)\b/u.test(directive)) return;
    if (directive === 'public') shared = true;
    if (/^max-age\b/u.test(directive)) {
      const match = /^max-age\s*=\s*(?:"(\d{1,12})"|(\d{1,12}))$/u.exec(directive);
      if (!match || seconds !== undefined) return;
      seconds = Number(match[1] ?? match[2]);
    } else if (directive.includes('"')) return;
  }
  const tag = headers.get('etag');
  return {
    ttl: seconds === undefined ? ttl : Math.min(ttl, (seconds - Number(age)) * 1000),
    immediate: seconds === 0,
    etag: shared && seconds && tag && /^(?:W\/)?"[!#-~]{1,128}"$/u.test(tag) ? tag : undefined,
  };
}

const documents = new WeakMap<WebFetchResult, { at: number; ttl: number; ranges?: SectionRanges }>();

export function httpExpiry(result: WebFetchResult) {
  const doc = documents.get(result);
  return doc ? doc.at + doc.ttl : Infinity;
}

export function reusePublicDocument(result: WebFetchResult, url: string, maxEntries: number) {
  const turn = currentFetchTurn();
  const doc = documents.get(result);
  if (!turn || !doc?.ranges?.size || url !== result.url || result.truncated) return;
  const target = documentTarget(url);
  if (!target || target.id || !reusableInTurn(Date.now() - doc.at, doc.ttl, false)) return;
  if (turn.reading.has(target.key)) return;
  const existing = turn.documents.get(target.key);
  if (existing && existing.at >= doc.at && reusableInTurn(Date.now() - existing.at, existing.ttl, false)) return;
  turn.remember(target.key, { at: doc.at, ttl: doc.ttl, content: result.body.content, ranges: doc.ranges }, maxEntries, MAX_RESPONSE_BYTES);
}

export function rememberDocument(result: WebFetchResult, retention: { at: number; ttl: number; ranges?: SectionRanges }) {
  documents.set(result, retention);
}
