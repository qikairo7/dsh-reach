import type { Context } from '@deepseek-ai/cordis';
import { CALL_ANNOTATION_PATH } from './callAnnotationTypes.ts';
import type { CallAnnotationTracker } from './callAnnotations.ts';

interface FetchRouteRegistration {
  readonly path: string;
  readonly methods: readonly string[];
  readonly requestBody: 'buffered';
  readonly fetch: (request: { json(): Promise<unknown>; headers?: { get?(name: string): string | null } }) => Promise<unknown>;
}

const MAX_ANNOTATION_BODY_BYTES = 16_384;

interface ConnectionFetchHost {
  readonly fetch?: {
    register(route: FetchRouteRegistration): () => Promise<void>;
  };
}

function createBucket(): () => boolean {
  let tokens = 30;
  let updatedAt = Date.now();
  return () => {
    const at = Date.now();
    const elapsed = at - updatedAt;
    if (elapsed > 0) tokens = Math.min(30, tokens + (elapsed / 1_000) * 15);
    if (tokens < 1) {
      updatedAt = at;
      return false;
    }
    tokens -= 1;
    updatedAt = at;
    return true;
  };
}

export function registerCallAnnotationRoute(ctx: Context, tracker: CallAnnotationTracker): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['connection'], (authCtx) => {
    const connection = (authCtx as Context & { get(name: string): unknown }).get('connection') as ConnectionFetchHost | undefined;
    const fetchHost = connection?.fetch;
    if (fetchHost === undefined || typeof fetchHost.register !== 'function') return;
    const limit = createBucket();
    const responseCtor = (
      globalThis as unknown as {
        Response: new (body: string, init: { status: number; headers: Record<string, string> }) => unknown;
      }
    ).Response;
    const reply = (status: number, value: unknown) =>
      new responseCtor(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    return authCtx.effect(
      () =>
        fetchHost.register({
          path: CALL_ANNOTATION_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          async fetch(request) {
            const declared = Number(request.headers?.get?.('content-length') ?? '0');
            if (Number.isFinite(declared) && declared > MAX_ANNOTATION_BODY_BYTES) {
              return reply(413, { ok: false, code: 'PAYLOAD_TOO_LARGE' });
            }
            if (!limit()) return reply(429, { ok: false, code: 'WEB_RATE_LIMITED' });
            try {
              const payload = (await request.json()) as { callId?: unknown } | null;
              const callId = typeof payload?.callId === 'string' ? payload.callId : undefined;
              return reply(200, { ok: true, annotation: tracker.read(callId) ?? null });
            } catch {
              return reply(400, { ok: false });
            }
          },
        }),
      'dsh-reach: call annotation route',
    );
  });
}
