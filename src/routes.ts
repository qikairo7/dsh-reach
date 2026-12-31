import type { Context } from '@deepseek-ai/cordis';
import type { KeyResolver } from './credentials.ts';
import {
  failureStatus,
  httpFailureMessage,
  internalErrorMark,
  isSeamError,
  PROBE_PAUSED_LOCALLY_MESSAGE,
  serviceLabel,
  serviceRequestFailureMessage,
} from './errors.ts';
import { ProviderRequestError } from './http.ts';
import { acceptQuotaObservation } from './quotaPolicy.ts';
import { fetchProviderQuota, isValidQuotaSlot, quotaReadingCacheKey, quotaSlotRef, SLOT_QUOTA_PROVIDERS } from './quota.ts';
import { fingerprintCredential } from './quotaIdentity.ts';
import { nextUsageObservation, quotaCacheVersion, slotQuotaCacheKey } from './quotaStore.ts';
import { isRecord, type HealthProviders, type HealthSettings, type ProviderProbe } from './probe.ts';
import { providerSettings } from './settings.ts';
import { peerTrust, sendJSON, trustCheck, untrusted, type RouteRequest, type RouteResponse, type TrustCheck } from './trust.ts';

const MAX_REQUEST_BODY_BYTES = 8_192;
const RATE_LIMIT_PER_SECOND = 1;
const RATE_LIMIT_BURST = 3;
const QUOTA_CACHE_WINDOW_MS = 3_000;
const QUOTA_BATCH_CONCURRENCY = 3;
const CREDENTIAL_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(['tavily', 'firecrawl', 'tinyfish']);
const HEALTH_PATH = '/dsh-reach/health';
const QUOTAS_PATH = '/dsh-reach/quotas';

type TokenBucket = () => boolean;

interface ClosableRouteResponse extends RouteResponse {
  readonly writableEnded?: boolean;
  readonly destroyed?: boolean;
  on?(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

function sendJSONIfOpen(res: RouteResponse, status: number, value: unknown): void {
  const candidate = res as ClosableRouteResponse;
  if (candidate.writableEnded === true || candidate.destroyed === true) return;
  try {
    sendJSON(res, status, value);
  } catch {
    void 0;
  }
}

function tokenBucket(now: () => number, perSecond = RATE_LIMIT_PER_SECOND, burst = RATE_LIMIT_BURST): TokenBucket {
  let tokens = burst;
  let updatedAt = now();
  return () => {
    const at = now();
    const elapsed = at - updatedAt;
    if (elapsed > 0) {
      tokens = Math.min(burst, tokens + (elapsed / 1_000) * perSecond);
      updatedAt = at;
    }
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function rateLimited(allow: TokenBucket, res: RouteResponse): boolean {
  if (allow()) return false;
  sendJSON(res, 429, { ok: false, code: 'WEB_RATE_LIMITED' });
  return true;
}

interface QuotaReading {
  readonly reading: unknown;
  readonly at: number;
  readonly version: number;
}

function shortLivedQuota(store: Map<string, QuotaReading>, cacheId: string, at: number): unknown | undefined {
  const entry = store.get(cacheId);
  if (entry === undefined) return undefined;
  if (at - entry.at >= QUOTA_CACHE_WINDOW_MS || entry.version !== quotaCacheVersion(cacheId, at)) {
    store.delete(cacheId);
    return undefined;
  }
  return entry.reading;
}

interface RouteRegistration {
  readonly kind: 'exact';
  readonly path: string;
  handler(req: RouteRequest, res: RouteResponse, peer?: unknown): Promise<void>;
}

interface WebServerService {
  register(route: RouteRegistration): () => void;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    readonly webServer: WebServerService;
  }
}

type ErrorLike = { readonly code?: unknown; readonly message?: unknown };

export interface ManagementRoutesOptions {
  readonly settings: () => HealthSettings;
  readonly resolveKey: KeyResolver;
  readonly providers?: HealthProviders;
  readonly now?: () => number;
}

function isErrorLike(value: unknown): value is ErrorLike {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

async function readJSON(req: RouteRequest): Promise<unknown> {
  let body = '';
  for await (const chunk of req) {
    body += chunk.toString();
    if (Buffer.byteLength(body) > MAX_REQUEST_BODY_BYTES) {
      throw Object.assign(new Error('request body is too large'), { code: 'bad-request' });
    }
  }
  if (body.length === 0) throw Object.assign(new Error('request body is empty'), { code: 'bad-request' });
  try {
    return JSON.parse(body);
  } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { code: 'bad-request' });
  }
}

function allowPost(req: RouteRequest, res: RouteResponse, trust: TrustCheck): boolean {
  if (req.method !== 'POST') {
    sendJSON(res, 405, { ok: false, code: 'bad-request', message: 'method must be POST' });
    return false;
  }
  return !untrusted(res, trust, req);
}

function providerRequestErrorOf(error: unknown): ProviderRequestError | undefined {
  let current: unknown = error;
  const seen = new Set<object>();
  while (current !== null && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (current instanceof ProviderRequestError) return current;
    current = 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}

function hasTimeoutCause(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<object>();
  while (current !== null && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if ('name' in current && current.name === 'TimeoutError') return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

const KNOWN_OPERATIONS: ReadonlySet<string> = new Set(['billing', 'extract', 'fetch', 'quota', 'search', 'usage', 'wallet']);

function operationLabel(detail: ProviderRequestError | undefined): string {
  return typeof detail?.operation === 'string' && KNOWN_OPERATIONS.has(detail.operation) ? detail.operation : '';
}

function firecrawlAnonymousFailure(
  error: unknown,
  detail: ProviderRequestError | undefined,
  status: number | undefined,
  code: string,
): string | undefined {
  if (status !== 403 || code !== 'WEB_PROVIDER_ERROR' || detail === undefined || !isSeamError(error)) return undefined;
  if (detail.provider?.trim().toLowerCase() !== 'firecrawl') return undefined;
  if (detail.operation !== 'search' && detail.operation !== 'fetch') return undefined;
  const source = internalErrorMark(error)?.source;
  if (source !== 'upstream-network-restriction' && source !== 'anonymous-rejection') return undefined;
  const reason =
    source === 'upstream-network-restriction'
      ? 'the upstream service rejected the anonymous request from a suspected VPN or proxy exit (HTTP 403)'
      : 'the upstream service rejected the anonymous request (HTTP 403)';
  return `Firecrawl ${detail.operation} failed: ${reason}`;
}

const SAFE_RATE_LIMIT_MESSAGE = /^Zhihu(?: site)? search rate limit reached(?: \(business code -?\d{1,6}\))?\. Try again later\.$/u;
const SAFE_BAD_REQUEST_MESSAGES: ReadonlySet<string> = new Set([
  'capability must be search or fetch',
  'request body is empty',
  'request body is not valid JSON',
  'request body is too large',
]);
const SAFE_UNAVAILABLE_MESSAGES: ReadonlySet<string> = new Set([
  'Provider API key is not configured',
  'provider credential is not configured',
  'TinyFish: credential missing',
  PROBE_PAUSED_LOCALLY_MESSAGE,
]);

function normalizedTimeoutMessage(error: unknown, providerId: unknown, code: string, service: string): string | undefined {
  if (isSeamError(error) || typeof providerId !== 'string') return undefined;
  if (code !== 'WEB_PROVIDER_ERROR' && code !== 'WEB_FETCH_TIMEOUT') return undefined;
  const message = error instanceof Error ? error.message : '';
  const prefix = `${providerId} `;
  if (!message.startsWith(prefix) || !message.endsWith(' ms')) return undefined;
  const match = /^(search|fetch) timed out after ([1-9]\d{0,5})$/u.exec(message.slice(prefix.length, -3));
  return match === null ? undefined : `${service} ${match[1]} timed out after ${match[2]} ms`;
}

function failureMessage(error: unknown, problem: ErrorLike, extra: Record<string, unknown>, code: string): string {
  const status = failureStatus(error);
  const detail = providerRequestErrorOf(error);
  const service = serviceLabel(extra.providerId, detail);
  const firecrawlFailure = firecrawlAnonymousFailure(error, detail, status, code);
  if (firecrawlFailure !== undefined) return firecrawlFailure;
  if (status !== undefined) return httpFailureMessage(service, operationLabel(detail), status);
  if (detail !== undefined) {
    if (code === 'WEB_ABORTED') return `${service} request aborted`;
    if (code === 'WEB_RATE_LIMITED') return `${service} rate limited. Try again later.`;
    if (code === 'WEB_FETCH_TIMEOUT' || hasTimeoutCause(error)) return `${service} request timed out. Try again later.`;
    if (code === 'WEB_INVALID_URL' || code === 'WEB_PRIVATE_URL' || code === 'WEB_BLOCKED_URL') {
      return `${service} request URL is not allowed. Check the service URL and try again.`;
    }
    return serviceRequestFailureMessage(service);
  }
  const timeout = normalizedTimeoutMessage(error, extra.providerId, code, service);
  if (timeout !== undefined) return timeout;
  const message = typeof problem.message === 'string' ? problem.message : '';
  if (code === 'WEB_RATE_LIMITED') {
    return SAFE_RATE_LIMIT_MESSAGE.test(message) || message === PROBE_PAUSED_LOCALLY_MESSAGE
      ? message
      : `${service} rate limited. Try again later.`;
  }
  if (code === 'WEB_FETCH_TIMEOUT') return `${service} request timed out. Try again later.`;
  if (code === 'WEB_ABORTED') return `${service} request aborted`;
  if (code === 'WEB_BLOCKED_URL') return `${service} request blocked by safety policy.`;
  if (code === 'WEB_INVALID_URL' || code === 'WEB_PRIVATE_URL') {
    return `${service} request URL is not allowed. Check the service URL and try again.`;
  }
  if (code === 'WEB_INVALID_RESPONSE') return `${service} returned an invalid response. Try again later.`;
  if (code === 'WEB_PROVIDER_CREDENTIAL_MISSING') return `${service} credential is not configured.`;
  const explicitCode = isErrorLike(problem) && typeof problem.code === 'string';
  if (
    explicitCode &&
    !isSeamError(error) &&
    ((code === 'bad-request' && SAFE_BAD_REQUEST_MESSAGES.has(message)) ||
      (code === 'WEB_PROVIDER_UNAVAILABLE' && SAFE_UNAVAILABLE_MESSAGES.has(message)))
  ) {
    return message;
  }
  return `${service} request failed. Check the service configuration and network, then try again.`;
}

function failurePayload(error: unknown, extra: Record<string, unknown> = {}) {
  const problem: ErrorLike = isErrorLike(error) ? error : { message: error };
  const code = typeof problem.code === 'string' ? problem.code : 'WEB_PROVIDER_ERROR';
  return {
    ok: false,
    ...extra,
    code,
    message: failureMessage(error, problem, extra, code),
  };
}

export function registerManagementRoutes(ctx: Context, { settings, resolveKey, providers, now = Date.now }: ManagementRoutesOptions): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const hostTrust = trustCheck(webCtx);
    const quotaReadings = new Map<string, QuotaReading>();
    const quotaObservations = new Map<string, number>();
    function cacheReading(cacheId: string, version: number, observed: number, reading: unknown) {
      if (isRecord(reading) && reading.cached === true) return;
      const at = now();
      if (version !== quotaCacheVersion(cacheId, at) || !acceptQuotaObservation(observed, quotaObservations.get(cacheId) ?? -1)) return;
      quotaObservations.set(cacheId, observed);
      quotaReadings.set(cacheId, { reading, at, version });
    }
    const quotasLimit = tokenBucket(now);
    const disposers = [
      webCtx.webServer.register({
        kind: 'exact',
        path: QUOTAS_PATH,
        async handler(req, res, peer) {
          const trust = peerTrust(hostTrust, peer);
          if (rateLimited(quotasLimit, res)) return;
          if (!allowPost(req, res, trust)) return;
          try {
            const payload = await readJSON(req);
            const providerIds = isRecord(payload) && Array.isArray(payload.providerIds) ? payload.providerIds : [];
            const slotValue = isRecord(payload) ? payload.slot : undefined;
            if (slotValue !== undefined) {
              const slotValues: Record<string, unknown> = {};
              const ids = providerIds.filter((id): id is string => typeof id === 'string');
              if (!isValidQuotaSlot(slotValue) || ids.length !== 1) {
                for (const id of ids) {
                  slotValues[id] = {
                    ok: false,
                    providerId: id,
                    slot: Number.isInteger(slotValue) ? slotValue : null,
                    status: 'rejected',
                    reason: 'slot quota requires one supported provider and an integer slot from 1 to 8',
                  };
                }
                sendJSON(res, 200, { ok: true, providers: slotValues });
                return;
              }
              const providerId = ids[0];
              if (!SLOT_QUOTA_PROVIDERS.has(providerId)) {
                slotValues[providerId] = {
                  ok: false,
                  providerId,
                  slot: slotValue,
                  status: 'rejected',
                  reason: 'slot quota is not supported for this provider',
                };
                sendJSON(res, 200, { ok: true, providers: slotValues });
                return;
              }
              try {
                const config = providerSettings(settings(), providerId);
                const baseReference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
                const credential = baseReference === '' ? undefined : await resolveKey(quotaSlotRef(baseReference, slotValue));
                const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
                const cacheId =
                  credential === undefined
                    ? `${providerId}:slot${slotValue}:unconfigured:${networkMode ?? 'auto'}`
                    : slotQuotaCacheKey(providerId, slotValue, fingerprintCredential(credential), networkMode);
                const cacheVersion = quotaCacheVersion(cacheId, now());
                const cached = shortLivedQuota(quotaReadings, cacheId, now());
                if (cached !== undefined) {
                  slotValues[providerId] = cached;
                } else {
                  const observed = nextUsageObservation();
                  const reading = await fetchProviderQuota(providerId, { settings, resolveKey, providers, slot: slotValue, now });
                  slotValues[providerId] = reading;
                  cacheReading(cacheId, cacheVersion, observed, reading);
                }
                sendJSON(res, 200, { ok: true, providers: slotValues });
              } catch (error) {
                sendJSON(res, 200, failurePayload(error));
              }
              return;
            }
            const uniqueIds = [...new Set(providerIds.filter((id): id is string => typeof id === 'string'))];
            const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
            const controller = new AbortController();
            const closable = res as ClosableRouteResponse;
            const onClose = () => {
              if (closable.writableEnded !== true) controller.abort();
            };
            if (closable.writableEnded !== true) {
              if (closable.destroyed === true) controller.abort();
              else closable.on?.('close', onClose);
            }
            let cursor = 0;
            const worker = async (): Promise<void> => {
              while (!controller.signal.aborted) {
                const providerId = uniqueIds[cursor];
                cursor += 1;
                if (providerId === undefined) return;
                try {
                  const zhihuQuota = providerId === 'zhihu' || providerId === 'zhihu-site';
                  const config = providerSettings(settings(), providerId);
                  const credential = CREDENTIAL_QUOTA_PROVIDERS.has(providerId)
                    ? await resolveKey(config?.apiKeyEnv as string | undefined)
                    : undefined;
                  if (controller.signal.aborted) return;
                  const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
                  const cacheId = quotaReadingCacheKey(
                    providerId,
                    typeof config?.baseURL === 'string' ? config.baseURL : '',
                    credential,
                    networkMode,
                  );
                  const cacheVersion = quotaCacheVersion(cacheId, now());
                  const cached = zhihuQuota ? undefined : shortLivedQuota(quotaReadings, cacheId, now());
                  if (cached !== undefined) {
                    values[providerId] = cached;
                    continue;
                  }
                  const observed = zhihuQuota ? undefined : nextUsageObservation();
                  const capturedKey = CREDENTIAL_QUOTA_PROVIDERS.has(providerId) ? credential : undefined;
                  const reading = await fetchProviderQuota(providerId, {
                    settings,
                    resolveKey,
                    providers,
                    now,
                    signal: controller.signal,
                    apiKey: capturedKey,
                  });
                  if (observed !== undefined) cacheReading(cacheId, cacheVersion, observed, reading);
                  values[providerId] = reading;
                } catch (error) {
                  if (controller.signal.aborted) return;
                  values[providerId] = failurePayload(error, { providerId });
                }
              }
            };
            try {
              await Promise.all(Array.from({ length: Math.min(QUOTA_BATCH_CONCURRENCY, uniqueIds.length) }, () => worker()));
            } finally {
              if (closable.off) closable.off('close', onClose);
              else closable.removeListener?.('close', onClose);
            }
            if (controller.signal.aborted) return;
            sendJSONIfOpen(res, 200, { ok: true, providers: values });
          } catch (error) {
            sendJSONIfOpen(res, 200, failurePayload(error));
          }
        },
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}

export function registerHealthRoute(
  ctx: Context,
  { probe, now = Date.now }: { readonly probe: ProviderProbe; readonly now?: () => number },
): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const hostTrust = trustCheck(webCtx);
    const healthLimit = tokenBucket(now);
    const dispose = webCtx.webServer.register({
      kind: 'exact',
      path: HEALTH_PATH,
      async handler(req, res, peer) {
        const trust = peerTrust(hostTrust, peer);
        if (rateLimited(healthLimit, res)) return;
        if (!allowPost(req, res, trust)) return;
        let payload: unknown;
        try {
          payload = await readJSON(req);
        } catch (error) {
          sendJSON(res, 400, { ok: false, code: 'bad-request', message: String(error instanceof Error ? error.message : error) });
          return;
        }
        const providerId = isRecord(payload) && typeof payload.providerId === 'string' ? payload.providerId : '';
        if (providerId.length === 0) {
          sendJSON(res, 400, { ok: false, code: 'bad-request', message: 'providerId is required' });
          return;
        }
        try {
          const capability = isRecord(payload) ? payload.capability : undefined;
          const result = await probe(providerId, capability);
          sendJSON(res, 200, { ...result, providerId });
        } catch (error) {
          sendJSON(res, 200, failurePayload(error, { providerId }));
        }
      },
    });
    return dispose;
  });
}
