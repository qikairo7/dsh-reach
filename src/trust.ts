import type { Context } from '@deepseek-ai/cordis';

export interface RouteRequest extends AsyncIterable<Buffer> {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly url?: string;
  readonly signal?: AbortSignal;
  readonly socket?: { readonly destroyed: boolean };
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

interface TrustRequestFacts {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly method?: string;
  readonly url?: string;
  readonly signal?: AbortSignal;
  readonly socket?: { readonly destroyed: boolean };
}

type AdmitRequest = (req: TrustRequestFacts) => AdmissionDecision | undefined;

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
      const parsed = new URL(origin);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host === host;
    } catch {
      return false;
    }
  }
  const site = req.headers['sec-fetch-site'];
  return site === 'same-origin' || site === 'none';
}

function sameAuthority(req: RouteRequest): boolean {
  const host = req.headers.host;
  if (typeof host !== 'string' || host.length === 0) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const parsed = new URL(origin);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host === host;
    } catch {
      return false;
    }
  }
  return true;
}

function refused(status: number | undefined): TrustRefusal {
  return status === 401 || status === 403 || status === 503 ? { status, ...REFUSALS[status] } : { status: 503, ...REFUSALS[503] };
}

function factsOf(req: RouteRequest): TrustRequestFacts {
  return {
    headers: req.headers,
    ...(req.method === undefined ? {} : { method: req.method }),
    ...(req.url === undefined ? {} : { url: req.url }),
    ...(req.signal === undefined ? {} : { signal: req.signal }),
    ...(req.socket === undefined ? {} : { socket: req.socket }),
  };
}

function isOwnerPeer(peer: unknown): boolean {
  if (typeof peer !== 'object' || peer === null) return false;
  const candidate = peer as { principal?: { kind?: unknown }; signal?: { aborted?: boolean } };
  return candidate.principal?.kind === 'owner' && candidate.signal?.aborted === false;
}

export function peerTrust(fallback: TrustCheck, peer: unknown): TrustCheck {
  if (peer === undefined || peer === null) return fallback;
  const aborted = (peer as { signal?: { aborted?: unknown } }).signal?.aborted === true;
  if (!isOwnerPeer(peer)) return () => refused(aborted ? 401 : 403);
  return (req) => (sameAuthority(req) ? undefined : refused(403));
}

export function trustCheck(webCtx: Context): TrustCheck {
  let admit: AdmitRequest | undefined;
  webCtx.inject(['connection'], (authCtx: Context) => {
    const host = authCtx.get('connection');
    if (typeof host?.admit !== 'function') return;
    admit = (req) => host.admit(req);
    return () => {
      admit = () => ({ rejection: 503 });
    };
  });
  return (req) => {
    if (admit !== undefined) {
      let admission: AdmissionDecision | undefined;
      try {
        admission = admit(factsOf(req));
      } catch {
        return refused(503);
      }
      const peer = admission?.peer as { principal?: { kind?: unknown } | null; signal?: { aborted?: boolean } } | null | undefined;
      if (peer === null || peer === undefined) return refused(admission?.rejection);
      if (peer.signal?.aborted === true) return refused(admission?.rejection ?? 401);
      const kind = peer.principal === undefined ? 'owner' : peer.principal?.kind;
      if (kind !== 'owner') return refused(admission?.rejection ?? 403);
      return undefined;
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
