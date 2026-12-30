import { isPrivateAddress, isSensitiveQueryKey, requiresDirectFetch } from './host.ts';

const RUNTIME_FIELDS = new Set([
  'cacheEligibility',
  'searchCacheTtlMs',
  'searchCacheMaxEntries',
  'fetchCacheTtlMs',
  'fetchCacheMaxEntries',
]);

const SENSITIVE_SEARCH_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/iu,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u,
  /\b(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|passwd|cookie|authorization)\s*[:=]\s*\S+/iu,
  /\b(?:sk|ghp|github_pat|xox[baprs]|AKIA)[-_A-Za-z0-9]{12,}\b/u,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu,
  /\b(?:localhost|(?:[A-Z0-9-]+\.)+(?:internal|local))\b/iu,
]);

const SENSITIVE_QUERY_VALUE =
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sk_[A-Za-z0-9_-]+|ghp_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|AKIA[A-Z0-9]{16}|\b(?:Bearer|Basic)\s+/iu;
const SENSITIVE_FETCH_PATH =
  /(?:^|\/)token(?:=|\/|$)|\/api[_-]?key(?:[=/]|$)|secret|reset-password|\/invite\/|\/webhooks\/|\/eyJ[A-Za-z0-9_-]{8,}/iu;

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

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => !RUNTIME_FIELDS.has(key))
      .sort()
      .map((key) => [key, stableValue(value[key])]),
  );
}

export function resultFingerprint(settings: unknown): string {
  return JSON.stringify(stableValue(settings));
}

function sensitiveUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return true;
  }
  const host = parsed.hostname.replace(/^\[|\]$/gu, '');
  if (isPrivateAddress(host) || host === 'localhost' || host.endsWith('.localhost')) return true;
  try {
    return requiresDirectFetch(parsed.toString());
  } catch {
    return true;
  }
}

export function isPublicSearchRequest(request: unknown): boolean {
  if (!isRecord(request) || typeof request.query !== 'string') return false;
  const query = request.query.trim();
  if (query.length === 0) return false;
  if (SENSITIVE_SEARCH_PATTERNS.some((pattern) => pattern.test(query))) return false;
  for (const match of query.matchAll(/https?:\/\/[^\s]+/giu)) {
    if (sensitiveUrl(match[0])) return false;
  }
  return true;
}

function decodeNestedKey(key: string): string {
  if (!key.includes('%')) return key;
  try {
    return decodeURIComponent(key);
  } catch (error) {
    if (error instanceof URIError) return key;
    throw error;
  }
}

export function isPublicFetchRequest(request: unknown): boolean {
  try {
    if (!isRecord(request) || typeof request.url !== 'string') return false;
    const { url } = request;
    if (url.length > 8192 || url.includes('\\') || hasControlText(url)) return false;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return false;
    const host = parsed.hostname.replace(/^\[|\]$/gu, '');
    if (isPrivateAddress(host) || host === 'localhost' || host.endsWith('.localhost')) return false;
    let pathname: string;
    try {
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      return false;
    }
    if (pathname.includes('%') || pathname.includes('\\') || hasControlText(pathname)) return false;
    if (SENSITIVE_FETCH_PATH.test(pathname)) return false;
    for (const [key, value] of parsed.searchParams) {
      const decodedKey = decodeNestedKey(key);
      if (isSensitiveQueryKey(decodedKey) || /^(?:client[-_]?secret|sessionid)$/iu.test(decodedKey)) return false;
      if (SENSITIVE_QUERY_VALUE.test(value)) return false;
      try {
        if (SENSITIVE_QUERY_VALUE.test(decodeURIComponent(value))) return false;
      } catch {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function searchCacheKey(settings: unknown, request: unknown, credentialSegment = ''): string {
  const base = `search-v2|${resultFingerprint(settings)}|${JSON.stringify(stableValue(request))}`;
  return credentialSegment ? `${base}|${credentialSegment}` : base;
}

export function fetchCacheKey(settings: unknown, request: unknown, order: readonly string[] = [], credentialSegment = ''): string {
  const base = `fetch-v2|${resultFingerprint(settings)}|${JSON.stringify(stableValue(request))}|${order.join(',')}`;
  return credentialSegment ? `${base}|${credentialSegment}` : base;
}
