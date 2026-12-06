const CACHE_CONTROL_FIELDS = new Set(['searchCacheTtlMs', 'searchCacheMaxEntries', 'fetchCacheTtlMs', 'fetchCacheMaxEntries']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => !CACHE_CONTROL_FIELDS.has(key))
      .sort()
      .map((key) => [key, stableValue(value[key])]),
  );
}

export function resultFingerprint(settings: unknown): string {
  return JSON.stringify(stableValue(settings));
}

export function searchCacheKey(settings: unknown, request: unknown): string {
  return `search|${resultFingerprint(settings)}|${JSON.stringify(stableValue(request))}`;
}

export function fetchCacheKey(settings: unknown, request: unknown, order: readonly string[] = []): string {
  return `fetch|${resultFingerprint(settings)}|${JSON.stringify(stableValue(request))}|${order.join(',')}`;
}
