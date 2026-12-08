import type { Context } from '@deepseek-ai/cordis';

export interface RouteRequest extends AsyncIterable<Buffer> {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export interface RouteResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(payload?: string): unknown;
}

interface TrustRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export type TrustCheck = (req: RouteRequest) => TrustRefusal | undefined;

interface AdmissionDecision {
  readonly peer?: unknown;
  readonly rejection?: number;
}

type AdmitRequest = (req: RouteRequest) => AdmissionDecision | undefined;

const REFUSALS = {
  401: { code: 'unauthorized', message: 'unauthorized' },
  403: { code: 'forbidden', message: 'same-origin request required' },
  503: { code: 'unavailable', message: 'authentication unavailable' },
};

export function sendJSON(res: RouteResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(value));
}

function sameOrigin(req: RouteRequest): boolean {
  const host = req.headers.host;
  if (typeof host !== 'string' || host.length === 0) return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const site = req.headers['sec-fetch-site'];
  return site === 'same-origin' || site === 'none';
}

function refused(status: number | undefined): TrustRefusal {
  return status === 401 || status === 403 || status === 503 ? { status, ...REFUSALS[status] } : { status: 503, ...REFUSALS[503] };
}

export function trustCheck(webCtx: Context): TrustCheck {
  let admit: AdmitRequest | undefined;
  webCtx.plugin({
    inject: ['connection', 'connection.authentication'],
    apply(authCtx: Context) {
      const host = authCtx.get('connection');
      if (typeof host?.admit !== 'function') return;
      admit = (req) => host.admit(req);
      return () => {
        admit = () => ({ rejection: 503 });
      };
    },
  });
  return (req) => {
    if (admit !== undefined) {
      let admission: AdmissionDecision | undefined;
      try {
        admission = admit(req);
      } catch {
        return refused(503);
      }
      if (admission?.peer) return undefined;
      return refused(admission?.rejection);
    }
    return sameOrigin(req) ? undefined : refused(403);
  };
}

export function untrusted(res: RouteResponse, trust: TrustCheck, req: RouteRequest): boolean {
  const refusal = trust(req);
  if (refusal === undefined) return false;
  sendJSON(res, refusal.status, { ok: false, code: refusal.code, message: refusal.message });
  return true;
}
