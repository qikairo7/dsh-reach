import type { Context } from '@deepseek-ai/cordis';
import type { KeyResolver } from './credentials.ts';
import { fetchProviderQuota } from './quota.ts';
import { fetchSiliconFlowModels, isRecord, type HealthProviders, type HealthSettings, type ProviderProbe } from './probe.ts';
import { sendJSON, trustCheck, untrusted, type RouteRequest, type RouteResponse, type TrustCheck } from './trust.ts';

const MAX_REQUEST_BODY_BYTES = 8_192;
const HEALTH_PATH = '/dsh-reach/health';
const MODELS_PATH = '/dsh-reach/models';
const QUOTAS_PATH = '/dsh-reach/quotas';

interface RouteRegistration {
  readonly kind: 'exact';
  readonly path: string;
  handler(req: RouteRequest, res: RouteResponse): Promise<void>;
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

function failurePayload(error: unknown, extra: Record<string, unknown> = {}) {
  const problem: ErrorLike = isErrorLike(error) ? error : { message: error };
  return {
    ok: false,
    ...extra,
    code: typeof problem.code === 'string' ? problem.code : 'WEB_PROVIDER_ERROR',
    message: String(problem.message ?? problem),
  };
}

export function registerManagementRoutes(ctx: Context, { settings, resolveKey, providers }: ManagementRoutesOptions): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const trust = trustCheck(webCtx);
    const disposers = [
      webCtx.webServer.register({
        kind: 'exact',
        path: MODELS_PATH,
        async handler(req, res) {
          if (!allowPost(req, res, trust)) return;
          try {
            const payload = await readJSON(req);
            const kind = isRecord(payload) && typeof payload.kind === 'string' ? payload.kind : undefined;
            const result = await fetchSiliconFlowModels(kind, { settings, resolveKey });
            sendJSON(res, 200, result);
          } catch (error) {
            sendJSON(res, 200, failurePayload(error));
          }
        },
      }),
      webCtx.webServer.register({
        kind: 'exact',
        path: QUOTAS_PATH,
        async handler(req, res) {
          if (!allowPost(req, res, trust)) return;
          try {
            const payload = await readJSON(req);
            const providerIds = isRecord(payload) && Array.isArray(payload.providerIds) ? payload.providerIds : [];
            const values: Record<string, unknown> = {};
            for (const providerId of providerIds) {
              if (typeof providerId !== 'string') continue;
              try {
                values[providerId] = await fetchProviderQuota(providerId, { settings, resolveKey, providers });
              } catch (error) {
                values[providerId] = failurePayload(error, { providerId });
              }
            }
            sendJSON(res, 200, { ok: true, providers: values });
          } catch (error) {
            sendJSON(res, 200, failurePayload(error));
          }
        },
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}

export function registerHealthRoute(ctx: Context, { probe }: { readonly probe: ProviderProbe }): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const trust = trustCheck(webCtx);
    const dispose = webCtx.webServer.register({
      kind: 'exact',
      path: HEALTH_PATH,
      async handler(req, res) {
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
