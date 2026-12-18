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

export const humanizeVerifyError = (data: { providerId?: unknown; code?: unknown; message?: unknown } | null | undefined) => {
  const code = typeof data?.code === 'string' ? data.code : '';
  const message = typeof data?.message === 'string' ? data.message : '';
  const providerId = typeof data?.providerId === 'string' ? data.providerId.trim().toLowerCase() : '';
  const raw = message.length > 0 ? message : code;
  const stripped = raw.replace(/^[A-Z][A-Z0-9_]*:\s*/u, '').trim();
  const status =
    (/\(\s*HTTP\s+(\d{3})\s*\)/iu.exec(stripped) ||
      /\bHTTP\s+(\d{3})\b/iu.exec(stripped) ||
      /(?:status|code)\s*[:=]?\s*(\d{3})\b/iu.exec(stripped) ||
      [])[1] ?? '';
  if (
    status === '403' &&
    providerId === 'firecrawl' &&
    /\bupstream service rejected the anonymous request from a suspected VPN or proxy exit\b/iu.test(stripped)
  ) {
    return { key: 'verifyReasonAnonymousVpnProxyRejected', params: { status } };
  }
  if (status === '403' && providerId === 'firecrawl' && /\bupstream service rejected the anonymous request\b/iu.test(stripped)) {
    return { key: 'verifyReasonAnonymousRejected', params: { status } };
  }
  if (status === '401' || status === '403') return { key: 'verifyReasonAuth', params: { status } };
  if (status === '429') return { key: 'verifyReasonRateLimited', params: { status } };
  if (status.length === 3 && Number(status) >= 500) return { key: 'verifyReasonServer', params: { status } };
  const timeout = /\btimed out after (\d+) ms$/u.exec(stripped);
  if (
    status === '' &&
    (code === 'WEB_PROVIDER_ERROR' || code === 'WEB_FETCH_TIMEOUT') &&
    timeout !== null &&
    !/\b(?:aborted|cancelled|canceled)\b/iu.test(stripped)
  ) {
    return { key: 'verifyReasonTimeout', params: { ms: timeout[1] } };
  }
  return { text: stripped.replace(/^([^:]{2,60}):\s*\1:\s*/u, '$1: ') };
};

export async function quotaSlotText(id: string, slot: number, t: LocaleText): Promise<string> {
  const response = await hostPost('/dsh-reach/quotas', { providerIds: [id], slot });
  const data = await response.json();
  const entry = data?.providers?.[id];
  if (data?.ok !== true || entry?.ok !== true) {
    throw new Error(serverReason(data?.ok === true ? entry : data));
  }
  const statusKey = { unconfigured: 'quotaSlotNotConfigured', rejected: 'quotaSlotRejected', unavailable: 'quotaUnavailable' }[
    entry.status as string
  ] as 'quotaSlotNotConfigured' | 'quotaSlotRejected' | 'quotaUnavailable' | undefined;
  if (statusKey !== undefined) throw new QuotaSlotStatusError(t(statusKey));
  if (entry.unconfirmed === true || entry.status === 'connected') {
    if (entry.remaining === undefined && entry.global === undefined && entry.site === undefined) return t('quotaConnectedUnconfirmed');
  }
  const remaining = (value: unknown) => (Number.isFinite(value) ? String(value) : t('quotaUnknown'));
  if (id === 'zhihu') return t('quotaZhihu', { global: remaining(entry.global?.remaining), site: remaining(entry.site?.remaining) });
  const value = remaining(entry.remaining);
  const scopeKey = { account: 'quotaScopeAccount', team: 'quotaScopeTeam', organization: 'quotaScopeOrganization' }[
    entry.scope as string
  ] as 'quotaScopeAccount' | 'quotaScopeTeam' | 'quotaScopeOrganization' | undefined;
  if (entry.scope !== undefined && scopeKey === undefined) throw new QuotaSlotStatusError(t('quotaScopeInvalid'));
  const scope = scopeKey === undefined ? '' : t(scopeKey);
  const rawUnit = entry.unit ?? entry.currency;
  const unit = typeof rawUnit === 'string' && rawUnit !== '' ? rawUnit : '';
  const main = scope === '' ? `${value}${unit}` : `${scope} · ${value}${unit}`;
  if (entry.cached === true && Number.isFinite(entry.at))
    return t('quotaObserved', { value: main, time: new Date(entry.at).toLocaleString() });
  return main;
}

export class QuotaSlotStatusError extends Error {}

export const tavilyPaygoMarkerRef = (slot: number) => `DSH_REACH_TAVILY_PAYGO_OFF_${slot}`;

export type TavilyConfirmation = { confirmed: boolean; token: string };

export async function fetchTavilyConfirmation(slot: number): Promise<TavilyConfirmation> {
  const response = await hostPost('/dsh-reach/tavily-confirmation', { slot });
  const data = await response.json().catch(() => null);
  if (response.ok !== true || data === null || typeof data !== 'object') throw new Error('unavailable');
  return {
    confirmed: data.confirmed === true,
    token: typeof data.token === 'string' ? data.token : '',
  };
}
