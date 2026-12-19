import {
  httpFailureMessage,
  PROBE_PAUSED_LOCALLY_MESSAGE,
  safeServiceFailureReason,
  serviceLabel,
  serviceRequestFailureMessage,
  TINYFISH_BALANCE_UNCONFIRMED_MESSAGE,
  ZHIHU_FREE_QUOTA_UNCONFIRMED_MESSAGE,
} from '../errors.ts';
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

const HTTP_FAILURE_SHAPE = /^(.+?) (?:failed|timed out) \(HTTP (\d{3})\)/u;

type SafeHttpFailure = { key: string; params: Record<string, string>; text?: undefined };
type HumanizedVerifyError = SafeHttpFailure | { key?: undefined; params?: undefined; text: string };

function safeHttpFailure(message: string): SafeHttpFailure | undefined {
  const match = HTTP_FAILURE_SHAPE.exec(message);
  if (match === null) return undefined;
  const prefix = match[1];
  const statusText = match[2];
  if (prefix === undefined || statusText === undefined) return undefined;
  const status = Number(statusText);
  if (httpFailureMessage(prefix, '', status) !== message) return undefined;
  if (status === 402) return { key: 'verifyReasonAccountQuota', params: { status: statusText } };
  if (status === 408) return { key: 'verifyReasonHttpTimeout', params: { status: statusText } };
  if (status >= 300 && status <= 499) return { key: 'verifyReasonHttpConfiguration', params: { status: statusText } };
  return undefined;
}

export const humanizeVerifyError = (
  data: { providerId?: unknown; code?: unknown; message?: unknown } | null | undefined,
): HumanizedVerifyError => {
  const code = typeof data?.code === 'string' ? data.code : '';
  const message = typeof data?.message === 'string' ? data.message : '';
  const providerId = typeof data?.providerId === 'string' ? data.providerId.trim().toLowerCase() : '';
  const sourceId = typeof data?.providerId === 'string' ? data.providerId : '';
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
  if ((sourceId === 'zhihu' || sourceId === 'zhihu-site') && code === 'WEB_RATE_LIMITED') {
    if (message === PROBE_PAUSED_LOCALLY_MESSAGE) return { key: 'verifyReasonProbePausedLocally', params: {} };
    if (message === ZHIHU_FREE_QUOTA_UNCONFIRMED_MESSAGE) {
      return { key: 'verifyReasonZhihuFreeQuotaUnconfirmed', params: {} };
    }
  }
  if (sourceId === 'tinyfish' && code === 'WEB_PROVIDER_UNAVAILABLE') {
    if (message === PROBE_PAUSED_LOCALLY_MESSAGE) return { key: 'verifyReasonProbePausedLocally', params: {} };
    if (message === TINYFISH_BALANCE_UNCONFIRMED_MESSAGE) {
      return { key: 'verifyReasonTinyfishBalanceUnconfirmed', params: {} };
    }
  }
  const httpFailure = safeHttpFailure(message);
  if (httpFailure !== undefined) return httpFailure;
  const expectedRequestFailure = providerId.length > 0 ? serviceRequestFailureMessage(serviceLabel(sourceId, undefined)) : '';
  if (code === 'WEB_PROVIDER_ERROR' && expectedRequestFailure.length > 0 && message === expectedRequestFailure) {
    return { key: 'verifyReasonServiceAddressNetwork', params: {} };
  }
  return { text: '' };
};

export async function quotaSlotText(id: string, slot: number, t: LocaleText): Promise<string> {
  const response = await hostPost('/dsh-reach/quotas', { providerIds: [id], slot });
  const data = await response.json();
  const entry = data?.providers?.[id];
  if (data?.ok !== true || entry?.ok !== true) {
    const source = data?.ok === true ? entry : data;
    const direct = serverReason(source);
    if (
      direct.length === 0 &&
      id === 'keenable' &&
      data?.ok === true &&
      entry?.ok === false &&
      entry?.providerId === 'keenable' &&
      entry?.slot === slot &&
      entry?.status === 'unavailable'
    ) {
      const reason = typeof entry.reason === 'string' ? entry.reason : '';
      const statusText = /\(HTTP (401|403|429|5\d{2})\)/u.exec(reason)?.[1];
      if (statusText !== undefined) {
        const status = Number(statusText);
        if (reason === safeServiceFailureReason('Keenable', 'billing', status)) {
          if (status === 429) throw new Error(t('verifyReasonRateLimited', { status: statusText }));
          if (status >= 500) throw new Error(t('verifyReasonServer', { status: statusText }));
          throw new Error(t('verifyReasonAuth', { status: statusText }));
        }
      }
      throw new QuotaSlotStatusError(t('quotaUnavailable'));
    }
    throw new Error(direct);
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
