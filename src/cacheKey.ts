import { isPrivateAddress, requiresDirectFetch } from './host.ts';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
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

export function searchCacheKey(settings: unknown, request: unknown, credentialSegment = ''): string {
  const base = `search-v2|${resultFingerprint(settings)}|${JSON.stringify(stableValue(request))}`;
  return credentialSegment ? `${base}|${credentialSegment}` : base;
}

export function fetchCacheKey(settings: unknown, request: unknown, order: readonly string[] = [], credentialSegment = ''): string {
  const base = `fetch-v2|${resultFingerprint(settings)}|${JSON.stringify(stableValue(request))}|${order.join(',')}`;
  return credentialSegment ? `${base}|${credentialSegment}` : base;
}
