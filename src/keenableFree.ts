import { requestJSON } from './http.ts';
import { KEENABLE_OFFICIAL_BASE_URL } from './quotaIdentity.ts';

export const KEENABLE_MONTHLY_FREE_UNITS = 100_000;
export const KEENABLE_FREE_SAFETY_MARGIN_UNITS = 1_000;

const STANDARD_UNIT_NANO_USD = 4_000_000n;
const PAGINATION_FIELDS = new Set(['cursor', 'has_more', 'limit', 'next', 'next_cursor', 'offset', 'page']);
const DAILY_CREDIT_FIELDS = ['search', 'fetch', 'select', 'extract'] as const;

export interface KeenableUtcMonthWindow {
  readonly from: string;
  readonly to: string;
  readonly days: number;
  readonly period: string;
}

export type KeenableFreeOperation = 'fetch' | 'search';

export interface KeenableFreeEvaluation {
  readonly eligible: boolean;
  readonly reason: string;
  readonly window: KeenableUtcMonthWindow;
  readonly used?: number;
  readonly remaining?: number;
  readonly balanceMixed: true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decimalNanoUsd(value: unknown): bigint | undefined {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/u.test(value)) return undefined;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9, '0'));
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function keenableUtcMonthWindow(now: number): KeenableUtcMonthWindow {
  const date = new Date(now);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = date.getUTCDate();
  return {
    from: `${year}-${month}-01`,
    to: `${year}-${month}-${String(day).padStart(2, '0')}`,
    days: day,
    period: `${year}-${month}`,
  };
}

function denied(reason: string, window: KeenableUtcMonthWindow, used?: number, remaining?: number): KeenableFreeEvaluation {
  return {
    eligible: false,
    reason,
    window,
    ...(used === undefined ? {} : { used }),
    ...(remaining === undefined ? {} : { remaining }),
    balanceMixed: true,
  };
}

function standardPrice(billing: unknown, sku: string, expectedNanoUsd: bigint): boolean {
  if (!isRecord(billing) || billing.object !== 'billing' || !Array.isArray(billing.prices)) return false;
  const rows = billing.prices.filter((row) => isRecord(row) && row.sku === sku);
  if (rows.length !== 1) return false;
  const row = rows[0] as Record<string, unknown>;
  if (row.source !== 'list') return false;
  const unitPrice = isRecord(row.unit_price) ? row.unit_price : undefined;
  const listUnitPrice = isRecord(row.list_unit_price) ? row.list_unit_price : undefined;
  return (
    decimalNanoUsd(unitPrice?.amount_decimal) === expectedNanoUsd &&
    decimalNanoUsd(listUnitPrice?.amount_decimal) === expectedNanoUsd &&
    unitPrice?.currency === 'usd' &&
    listUnitPrice?.currency === 'usd'
  );
}

export function evaluateKeenableMonthlyFree({
  usage,
  billing,
  operation,
  maxResults,
  now,
}: {
  readonly usage: unknown;
  readonly billing: unknown;
  readonly operation: KeenableFreeOperation;
  readonly maxResults?: number;
  readonly now: number;
}): KeenableFreeEvaluation {
  const window = keenableUtcMonthWindow(now);
  if (!isRecord(usage)) return denied('usage_missing', window);
  if (Object.keys(usage).some((key) => PAGINATION_FIELDS.has(key))) return denied('usage_paginated', window);
  if (usage.from !== window.from || usage.to !== window.to || usage.days !== window.days) {
    return denied('usage_window_mismatch', window);
  }
  if (!Array.isArray(usage.keys)) return denied('usage_keys_missing', window);

  let used = 0;
  for (const row of usage.keys) {
    if (!isRecord(row)) return denied('usage_credits_invalid', window);
    const credits = nonNegativeNumber(row.credits_total);
    const total = nonNegativeNumber(row.total);
    if (credits === undefined || total === undefined) return denied('usage_credits_invalid', window);
    if (!Array.isArray(row.daily)) return denied('usage_daily_missing', window);
    const dates = new Set<string>();
    let dailyCredits = 0;
    for (const day of row.daily) {
      if (!isRecord(day)) return denied('usage_daily_partial', window);
      if (typeof day.date !== 'string' || day.date < window.from || day.date > window.to || dates.has(day.date)) {
        return denied('usage_day_outside_window', window);
      }
      dates.add(day.date);
      if (!isRecord(day.credits)) return denied('usage_daily_partial', window);
      for (const field of DAILY_CREDIT_FIELDS) {
        const value = nonNegativeNumber(day.credits[field]);
        if (value === undefined) return denied('usage_daily_partial', window);
        dailyCredits += value;
      }
    }
    if (Math.abs(dailyCredits - credits) > 1e-6) return denied('usage_daily_partial', window);
    used += credits;
  }

  const remaining = KEENABLE_MONTHLY_FREE_UNITS - used;
  if (remaining < 1) return denied('monthly_free_exhausted', window, used, remaining);
  if (remaining <= KEENABLE_FREE_SAFETY_MARGIN_UNITS) {
    return denied('monthly_free_safety_margin', window, used, remaining);
  }
  if (operation === 'search' && (maxResults === undefined || !Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 10)) {
    return denied('search_limit_unproven', window, used, remaining);
  }

  if (!isRecord(billing) || billing.object !== 'billing' || !isRecord(billing.account)) {
    return denied('billing_account_missing', window, used, remaining);
  }
  const balance = isRecord(billing.account.balance) ? billing.account.balance : undefined;
  const available = isRecord(balance?.available) ? balance.available : undefined;
  const availableNanoUsd = decimalNanoUsd(available?.amount_decimal);
  if (availableNanoUsd === undefined || available?.currency !== 'usd') {
    return denied('billing_available_invalid', window, used, remaining);
  }
  if (availableNanoUsd < STANDARD_UNIT_NANO_USD) {
    return denied('billing_available_below_unit', window, used, remaining);
  }

  const pricesValid =
    operation === 'search'
      ? standardPrice(billing, 'search.pro', STANDARD_UNIT_NANO_USD) &&
        standardPrice(billing, 'search.realtime', STANDARD_UNIT_NANO_USD) &&
        standardPrice(billing, 'search.extra_result', 0n)
      : operation === 'fetch'
        ? standardPrice(billing, 'fetch.live', STANDARD_UNIT_NANO_USD)
        : false;
  if (!pricesValid) return denied('standard_price_unproven', window, used, remaining);

  return {
    eligible: true,
    reason: 'standard_monthly_free_remaining',
    window,
    used,
    remaining,
    balanceMixed: true,
  };
}

export async function fetchKeenableMonthlyUsage({
  apiKey,
  now,
  signal,
  networkMode,
}: {
  readonly apiKey: string;
  readonly now: number;
  readonly signal?: AbortSignal;
  readonly networkMode?: string;
}): Promise<unknown> {
  const window = keenableUtcMonthWindow(now);
  const url = `${KEENABLE_OFFICIAL_BASE_URL}/v1/usage?from=${window.from}&to=${window.to}`;
  const { data } = await requestJSON(url, {
    method: 'GET',
    headers: { 'x-api-key': apiKey },
    signal,
    timeoutMs: 30_000,
    provider: 'Keenable',
    operation: 'usage',
    redirect: 'error',
    ...(networkMode === undefined ? {} : { networkMode }),
  });
  return data;
}

export async function fetchKeenableBilling({
  apiKey,
  signal,
  networkMode,
}: {
  readonly apiKey: string;
  readonly signal?: AbortSignal;
  readonly networkMode?: string;
}): Promise<unknown> {
  const { data } = await requestJSON(`${KEENABLE_OFFICIAL_BASE_URL}/v1/billing`, {
    method: 'GET',
    headers: { 'x-api-key': apiKey },
    signal,
    timeoutMs: 30_000,
    provider: 'Keenable',
    operation: 'billing',
    redirect: 'error',
    ...(networkMode === undefined ? {} : { networkMode }),
  });
  return data;
}
