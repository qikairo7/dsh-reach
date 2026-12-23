import { classifyFailure, failureStatus, isAbortLike } from '../../src/errors.ts';
import { DEFAULT_SETTINGS, providerSettings } from '../../src/settings.ts';
import { PROVIDER_CATALOG } from '../../src/catalog.ts';
import { installChannelGuards, type ChannelAttempt } from '../lib/network-guard.ts';

const services = new Map<string, string>([['https://mcp.exa.ai', 'exa']]);
for (const { id } of PROVIDER_CATALOG) {
  if (id === 'zhihu-site') continue;
  const config = providerSettings(DEFAULT_SETTINGS, id);
  for (const url of [config?.baseURL, config?.fetchBaseURL]) {
    if (typeof url === 'string') services.set(new URL(url).origin, id);
  }
}

function serviceOf(url: string) {
  return services.get(URL.parse(url)?.origin ?? '') ?? 'http';
}

export interface Observation {
  readonly ms: number;
  readonly requests: number;
  readonly services: string[];
  readonly failure?: string;
  readonly status?: number;
  readonly usage?: readonly ReportedUsage[];
  readonly credits?: number;
  readonly paid?: boolean;
}

type ReportedUsage = { readonly credits: number; readonly paid?: boolean };

function usageOf(result: unknown): ReportedUsage | undefined {
  if (result === null || typeof result !== 'object' || !('usage' in result)) return undefined;
  const { usage } = result;
  if (
    usage === null ||
    typeof usage !== 'object' ||
    !('credits' in usage) ||
    typeof usage.credits !== 'number' ||
    !Number.isFinite(usage.credits) ||
    usage.credits < 0 ||
    usage.credits > Number.MAX_SAFE_INTEGER
  )
    return undefined;
  return { credits: usage.credits, ...('paid' in usage && typeof usage.paid === 'boolean' ? { paid: usage.paid } : {}) };
}

async function readUsage(response: Response): Promise<ReportedUsage | undefined> {
  if (!response.ok) return undefined;
  try {
    const data: unknown = await response.clone().json();
    const page: unknown =
      data && typeof data === 'object' && 'results' in data && Array.isArray(data.results) ? data.results[0] : undefined;
    return usageOf(data) ?? usageOf(page);
  } catch {
    return undefined;
  }
}

export async function measure<T>(invoke: (signal: AbortSignal) => Promise<T>): Promise<{ value?: T; observation: Observation }> {
  const original = globalThis.fetch;
  const attempts: ChannelAttempt[] = [];
  const restore = installChannelGuards(attempts, (_protocol, _method, args, send, target) => send.apply(target, args));
  const reports: Promise<ReportedUsage | undefined>[] = [];
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    attempts.push({ channel: 'fetch', url, method: init?.method ?? 'GET' });
    const request = original(input, init);
    if (serviceOf(url) === 'keenable') reports.push(request.then(readUsage, () => undefined));
    return request;
  };
  const start = performance.now();
  const signal = AbortSignal.timeout(45000);
  const stats = async (value?: unknown) => {
    const ms = Math.round(performance.now() - start);
    const usage = (await Promise.all(reports)).filter((report) => report !== undefined);
    const fallback = usageOf(value);
    if (attempts.length && !usage.length && fallback) usage.push(fallback);
    return {
      ms,
      requests: attempts.length,
      services: attempts.map(({ url }) => serviceOf(url)),
      ...(usage.length ? { usage } : {}),
    };
  };
  try {
    const value = await invoke(signal);
    return { value, observation: await stats(value) };
  } catch (error) {
    const status = failureStatus(error);
    const timedOut =
      signal.aborted && (error === signal.reason || isAbortLike(error) || (error instanceof Error && error.name === 'TimeoutError'));
    const failure = timedOut ? 'deadline' : classifyFailure(error);
    return { observation: { ...(await stats()), failure, ...(status === undefined ? {} : { status }) } };
  } finally {
    globalThis.fetch = original;
    restore();
  }
}
