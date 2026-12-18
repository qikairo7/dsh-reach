import { createRequire } from 'node:module';

import type { WebFetchResult, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { toWebError, webError } from '../errors.ts';
import { hostMatchesDomain } from '../host.ts';
import { isHTTPURL, requestJSON, requestText } from '../http.ts';
import type { QuerySyntax } from '../query.ts';

const { version } = createRequire(import.meta.url)('../../package.json');

export const USER_AGENT = `dsh-reach/${version}`;

export type OperatorKind = 'site' | 'lang' | 'date';

interface ProviderAvailability {
  readonly enabled?: boolean;
  readonly baseURL?: string;
}

interface SourceFields {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly summary?: string;
  readonly publishedAt?: string;
}

interface CredentialCheck {
  readonly apiKeyEnv?: string;
}

type KeyLookup = (reference: string | undefined) => Promise<string | undefined>;

interface ProviderRequestOptions {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  readonly redirect?: 'error' | 'follow' | 'manual';
}

export interface ProviderOperationOptions<T> {
  readonly settings: { readonly requestTimeoutMs: number };
  readonly networkMode?: string;
  readonly provider: string;
  readonly operation: string;
  readonly url: string;
  readonly request?: ProviderRequestOptions;
  readonly isFetch?: boolean;
  readonly anonymous?: boolean;
  readonly label?: string;
  readonly text?: boolean;
  readonly observe?: (response: Response) => void;
  readonly map: (data: unknown) => T;
}

export function clampCount(value: unknown, fallback: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return fallback;
  return Math.min(number, max);
}

export function jsonHeaders(apiKey: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
    'content-type': 'application/json',
    'user-agent': USER_AGENT,
    ...extra,
  };
}

export function textResult(url: string, content: string, maxChars: number, statusCode = 200): WebFetchResult {
  const truncated = content.length > maxChars;
  return {
    url,
    statusCode,
    body: { kind: 'text', content: truncated ? content.slice(0, maxChars) : content },
    truncated,
  };
}

export function requireKey(apiKey: string | undefined, label: string): string {
  if (apiKey === undefined) {
    throw webError(`${label} is not configured`, 'WEB_PROVIDER_CREDENTIAL_MISSING');
  }
  return apiKey;
}

export function isProviderAvailable(config: ProviderAvailability): boolean {
  return config.enabled === true && isHTTPURL(config.baseURL);
}

export function queryWithoutOperators(query: unknown, syntax: QuerySyntax, operators: readonly OperatorKind[] = ['site', 'date']): string {
  const text = typeof query === 'string' ? query.trim() : '';
  const applied = new Set<string>();
  if (operators.includes('site') && syntax.site !== undefined) applied.add(`site:${syntax.site}`.toLowerCase());
  if (operators.includes('lang') && syntax.lang !== undefined) applied.add(`lang:${syntax.lang}`.toLowerCase());
  if (operators.includes('date')) {
    if (syntax.after !== undefined) applied.add(`after:${syntax.after}`.toLowerCase());
    if (syntax.before !== undefined) applied.add(`before:${syntax.before}`.toLowerCase());
  }
  if (applied.size === 0) return text;
  const kept = text.split(/\s+/u).filter((word) => !applied.has(word.toLowerCase()));
  return kept.length > 0 ? kept.join(' ') : text;
}

export function dateBoundary(value: unknown, { endOfPeriod = false }: { readonly endOfPeriod?: boolean } = {}): string | undefined {
  if (typeof value !== 'string') return undefined;
  return /^\d{4}$/u.test(value) ? `${value}-${endOfPeriod ? '12-31' : '01-01'}` : value;
}

export function operatorNote(provider: string, syntax: QuerySyntax, supported: readonly OperatorKind[]): string | undefined {
  const dropped: string[] = [];
  if (syntax.site !== undefined && !supported.includes('site')) dropped.push('site:');
  if (syntax.lang !== undefined && !supported.includes('lang')) dropped.push('lang:');
  if (!supported.includes('date')) {
    if (syntax.after !== undefined) dropped.push('after:');
    if (syntax.before !== undefined) dropped.push('before:');
  }
  if (dropped.length === 0) return undefined;
  const list = dropped.length === 1 ? dropped[0] : `${dropped.slice(0, -1).join(', ')} and ${dropped.at(-1)}`;
  return `Note: ${provider} search takes no ${list} filter, so ${list} ${dropped.length === 1 ? 'was' : 'were'} not applied to this request.`;
}

export function onlyDomainSources(result: WebSearchResult, site: string | undefined): WebSearchResult {
  if (site === undefined) return result;
  return { ...result, sources: result.sources.filter((source) => hostMatchesDomain(source.url, site)) };
}

export function seamSource({ url, title = '', snippet = '', summary = '', publishedAt = '' }: SourceFields): WebSearchSource {
  return {
    url,
    ...(title.length > 0 ? { title } : {}),
    ...(snippet.length > 0 ? { snippet } : {}),
    ...(summary.length > 0 ? { summary } : {}),
    ...(publishedAt.length > 0 ? { publishedAt } : {}),
  };
}

export function sourceHead(item: unknown): { url: string; title: string } | undefined {
  if (item === null || typeof item !== 'object') return undefined;
  const url = typeof (item as { url?: unknown }).url === 'string' ? (item as { url: string }).url.trim() : '';
  if (!isHTTPURL(url)) return undefined;
  const title = typeof (item as { title?: unknown }).title === 'string' ? (item as { title: string }).title.trim() : '';
  return { url, title };
}

export function resultList(data: unknown): unknown[] {
  if (data === null || typeof data !== 'object' || !Array.isArray((data as { results?: unknown }).results)) {
    throw webError('response.results is not an array', 'WEB_INVALID_RESPONSE');
  }
  return (data as { results: unknown[] }).results;
}

export async function hasCredential(resolveKey: KeyLookup, config: CredentialCheck): Promise<boolean> {
  return (await resolveKey(config.apiKeyEnv)) !== undefined;
}

export async function providerOperation<T>({
  settings,
  networkMode,
  provider,
  operation,
  url,
  request = {},
  isFetch = false,
  anonymous = false,
  label = operation,
  text = false,
  observe = undefined,
  map,
}: ProviderOperationOptions<T>): Promise<T> {
  const options = {
    timeoutMs: settings.requestTimeoutMs,
    ...(isFetch === true ? { timeoutCode: 'WEB_FETCH_TIMEOUT' } : {}),
    ...(networkMode === undefined ? {} : { networkMode }),
    provider,
    operation: label,
    ...request,
  };
  try {
    const { data, response } = await (text === true ? requestText(url, options) : requestJSON(url, options));
    if (typeof observe === 'function') observe(response);
    return map(data);
  } catch (error) {
    throw toWebError(error, provider, operation, { fetch: isFetch === true, anonymous: anonymous === true });
  }
}
