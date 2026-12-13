import type { LocaleText } from './host.ts';
import { serverReason } from './draft.ts';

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

export async function quotaText(id: string, t: LocaleText): Promise<string> {
  const response = await hostPost('/dsh-reach/quotas', { providerIds: [id] });
  const data = await response.json();
  const entry = data?.providers?.[id];
  if (data?.ok !== true || entry?.ok !== true) {
    throw new Error(serverReason(data?.ok === true ? entry : data));
  }
  const remaining = (value: unknown) => (Number.isFinite(value) ? String(value) : t('quotaUnknown'));
  if (id === 'zhihu') return t('quotaZhihu', { global: remaining(entry.global?.remaining), site: remaining(entry.site?.remaining) });
  const value = remaining(entry.remaining);
  if (entry.cached === true && Number.isFinite(entry.at)) return t('quotaObserved', { value, time: new Date(entry.at).toLocaleString() });
  return value;
}
