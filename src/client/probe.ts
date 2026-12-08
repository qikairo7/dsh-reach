const HOST_PROBE_TIMEOUT_MS = 10_000;

export const hostPost = (path: string, payload: unknown) =>
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(HOST_PROBE_TIMEOUT_MS),
  });

export const humanizeVerifyError = (data: { code?: unknown; message?: unknown } | null | undefined) => {
  const code = typeof data?.code === 'string' ? data.code : '';
  const message = typeof data?.message === 'string' ? data.message : '';
  const raw = message.length > 0 ? message : code;
  const stripped = raw.replace(/^[A-Z][A-Z0-9_]*:\s*/u, '').trim();
  const status =
    (/\(\s*HTTP\s+(\d{3})\s*\)/iu.exec(stripped) ||
      /\bHTTP\s+(\d{3})\b/iu.exec(stripped) ||
      /(?:status|code)\s*[:=]?\s*(\d{3})\b/iu.exec(stripped) ||
      [])[1] ?? '';
  if (status === '401' || status === '403') return { key: 'verifyReasonAuth', params: { status } };
  if (status === '429') return { key: 'verifyReasonRateLimited', params: { status } };
  if (status.length === 3 && Number(status) >= 500) return { key: 'verifyReasonServer', params: { status } };
  return { text: stripped.replace(/^([^:]{2,60}):\s*\1:\s*/u, '$1: ') };
};
