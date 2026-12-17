import { createHash } from 'node:crypto';
import dnsPromises from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  describeRequest,
  installChannelGuards,
  installDnsGuard,
  REPLAY_DNS_ADDRESS,
  type ChannelAttempt,
  type ChannelMethod,
  type ChannelProtocol,
} from './network-guard.ts';
import { isSecretParam } from './redaction-rules.ts';

export { installDnsGuard };

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, '..', 'fixtures');

const HOP_BY_HOP = new Set([
  'connection',
  'set-cookie',
  'set-cookie2',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'keep-alive',
]);
const ACCOUNT_HEADERS = new Set(['github-authentication-token-expiration', 'x-oauth-scopes']);

const SECRET_HEADER =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|auth|pwd|csrf|appkey|accesskey|sig|signature|session|session-id|x-sig|x-signature|x-sign)$|(?:api[-_]?key|token|secret|credential|password)/u;

export interface RecordedRequest {
  method: string;
  url: string;
  body: string | null;
  headers: Record<string, string>;
}

export interface RecordedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface RecordedExchange {
  key: string;
  request: RecordedRequest;
  response: RecordedResponse;
}

export interface ReplayRequest {
  method: string;
  url: string;
  body?: string;
  key?: string;
}

export interface ReplayMiss {
  method: string;
  url: string;
  key: string;
}

export interface FakeResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export interface FakeServeRequest {
  method: string;
  headers: unknown;
  body?: string;
}

export type FakeServe = (url: string, request: FakeServeRequest) => Promise<FakeResponse | undefined> | FakeResponse | undefined;

interface FakeClientRequest extends EventEmitter {
  destroy(error?: unknown): void;
  end(body?: unknown): void;
}

interface FakeIncomingMessage extends Readable {
  statusCode: number;
  headers: Record<string, string>;
  httpVersion: string;
}

interface ProbeHandle {
  on?(event: 'error', listener: () => void): unknown;
  destroy?(): unknown;
}

function isProbeHandle(value: unknown): value is ProbeHandle {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

export function fixturePath(name: string): string {
  return join(FIXTURE_DIR, `${name}.json`);
}

export function loadFixture(name: string): Map<string, RecordedExchange> {
  const raw = readFileSync(fixturePath(name), 'utf8');
  const parsed = JSON.parse(raw) as { exchanges: RecordedExchange[] };
  return new Map(parsed.exchanges.map((exchange) => [exchange.key, exchange]));
}

export function saveFixture(name: string, exchanges: Map<string, RecordedExchange>): void {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  const payload = {
    case: name,
    recordedAt: new Date().toISOString(),
    exchanges: [...exchanges.values()].sort((left, right) => left.key.localeCompare(right.key)),
  };
  writeFileSync(fixturePath(name), `${JSON.stringify(payload, null, 2)}\n`);
}

export function canonicalUrl(url: string): string {
  const split = url.indexOf('?');
  if (split < 0) return url;
  const hashAt = url.indexOf('#', split);
  const head = url.slice(0, split);
  const query = url.slice(split + 1, hashAt < 0 ? undefined : hashAt);
  const tail = hashAt < 0 ? '' : url.slice(hashAt);
  const pairs = query.split('&').map((pair) => {
    const equals = pair.indexOf('=');
    if (equals <= 0) return pair;
    const name = pair.slice(0, equals);
    return isSecretParam(name) ? `${name}=<redacted>` : pair;
  });
  return `${head}?${pairs.join('&')}${tail}`;
}

export function requestKey(method: string, url: string, body?: unknown): string {
  return createHash('sha256')
    .update(`${method.toUpperCase()} ${canonicalUrl(url)}\n${body ?? ''}`)
    .digest('hex')
    .slice(0, 24);
}

function bodyText(body: unknown): string {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8');
  return String(body);
}

function headersObject(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers === undefined || headers === null) return out;
  const collection = headers as { forEach?: (callback: (value: unknown, key: unknown) => void) => void };
  if (typeof collection.forEach === 'function') {
    collection.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value);
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers as object)) out[String(key).toLowerCase()] = String(value);
  return out;
}

function redact(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) out[key] = SECRET_HEADER.test(key) ? '<redacted>' : value;
  return out;
}

function responseHeaders(
  headers: { forEach(callback: (value: string, key: string) => void): void } | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers === undefined || headers === null) return out;
  headers.forEach((value, key) => {
    const lower = String(key).toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    if (ACCOUNT_HEADERS.has(lower)) return;
    out[lower] = String(value);
  });
  return out;
}

export class ReplayMissError extends Error {
  declare request: ReplayRequest;

  constructor(request: ReplayRequest) {
    super(`replay: no recorded exchange for ${request.method} ${request.url}`);
    this.name = 'ReplayMissError';
    this.request = request;
  }
}

function fakeChannelRequest(serve: FakeServe, protocol: ChannelProtocol, methodName: ChannelMethod, args: unknown[]): FakeClientRequest {
  const callback = args.find((arg): arg is (message: FakeIncomingMessage) => void => typeof arg === 'function');
  const options = args.find((arg): arg is { headers?: unknown } => arg !== null && typeof arg === 'object' && !(arg instanceof URL)) ?? {};
  const described = describeRequest(protocol, args[0]);
  const request = new EventEmitter() as FakeClientRequest;
  request.destroy = (error?: unknown) => {
    if (error !== undefined) request.emit('error', error);
  };
  request.end = (body?: unknown) => {
    void (async () => {
      try {
        const served = await serve(described.url, {
          method: described.method,
          headers: options.headers ?? {},
          body: body === undefined ? undefined : String(body),
        });
        if (served === undefined) throw new ReplayMissError(described);
        const message = Readable.from([Buffer.from(served.body ?? '')]) as FakeIncomingMessage;
        message.statusCode = served.status;
        message.headers = served.headers ?? {};
        message.httpVersion = '1.1';
        if (callback !== undefined) callback(message);
      } catch (error) {
        request.emit('error', error);
      }
    })();
  };
  if (methodName === 'get') request.end();
  return request;
}

export function installFakeChannels(serve: FakeServe): () => void {
  return installChannelGuards([], (protocol, methodName, args) => fakeChannelRequest(serve, protocol, methodName, args));
}

function startReplay(exchanges: Map<string, RecordedExchange>, { strict = true }: { strict?: boolean } = {}) {
  const used = new Set<string>();
  const misses: ReplayMiss[] = [];
  const channelAttempts: ChannelAttempt[] = [];
  const dnsLookups: string[] = [];
  const real = globalThis.fetch;
  const restoreChannels = installChannelGuards(channelAttempts, (protocol, _methodName, args) => {
    throw new ReplayMissError(describeRequest(protocol, args[0]));
  });
  const restoreDns = installDnsGuard(dnsLookups);
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : undefined) ?? 'GET').toUpperCase();
    const body = bodyText(init.body);
    const key = requestKey(method, url, body);
    const shown = canonicalUrl(url);
    const exchange = exchanges.get(key);
    if (exchange === undefined) {
      misses.push({ method, url: shown, key });
      if (strict) throw new ReplayMissError({ method, url: shown, body, key });
      return new Response(JSON.stringify({ error: 'replay miss', method, url: shown }), {
        status: 599,
        headers: { 'content-type': 'application/json', 'x-replay-miss': '1' },
      });
    }
    used.add(key);
    return new Response(exchange.response.body, {
      status: exchange.response.status,
      headers: exchange.response.headers,
    });
  };
  return {
    restore() {
      globalThis.fetch = real;
      restoreChannels();
      restoreDns();
    },
    unused() {
      return [...exchanges.keys()].filter((key) => !used.has(key));
    },
    misses() {
      return [...misses];
    },
    channelAttempts() {
      return [...channelAttempts];
    },
    dnsAttempts() {
      return [...dnsLookups];
    },
    usedCount() {
      return used.size;
    },
    totalCount() {
      return exchanges.size;
    },
  };
}

export function installReplay(name: string, options?: { strict?: boolean }) {
  return startReplay(loadFixture(name), options);
}

export async function verifyReplayGuard() {
  const realFetch = globalThis.fetch;
  const realHttpRequest = http.request;
  const realHttpGet = http.get;
  const realHttpsRequest = https.request;
  const realHttpsGet = https.get;
  const realDnsLookup = dnsPromises.lookup;
  const replay = startReplay(new Map());
  const refused: string[] = [];
  const probe = async (label: string, attempt: () => unknown): Promise<void> => {
    let pending: unknown;
    try {
      pending = await attempt();
    } catch (error) {
      const failureName =
        error !== null && (typeof error === 'object' || typeof error === 'function') && 'name' in error ? error.name : undefined;
      if (failureName === 'ReplayMissError') {
        refused.push(label);
        return;
      }
      const failureMessage =
        error !== null && (typeof error === 'object' || typeof error === 'function') && 'message' in error ? error.message : undefined;
      throw new Error(`replay guard: ${label} failed with ${String(failureName ?? failureMessage)} instead of ReplayMissError`);
    }
    if (isProbeHandle(pending)) {
      if (typeof pending.on === 'function') pending.on('error', () => {});
      if (typeof pending.destroy === 'function') pending.destroy();
    }
    throw new Error(`replay guard: ${label} was not refused, so a replay can still reach the real network`);
  };
  try {
    await probe('globalThis.fetch', () => globalThis.fetch('http://replay-guard.invalid/'));
    await probe('node:http.request', () => http.request('http://replay-guard.invalid/'));
    await probe('node:http.get', () => http.get('http://replay-guard.invalid/'));
    await probe('node:https.request', () => https.request('https://replay-guard.invalid/'));
    await probe('node:https.get', () => https.get('https://replay-guard.invalid/'));
    if (replay.misses().length !== 1) throw new Error(`replay guard: the fetch miss was not recorded on the replay`);
    if (replay.channelAttempts().length !== 4)
      throw new Error(`replay guard: ${replay.channelAttempts().length} of 4 node channel calls were recorded`);
    const addresses = await dnsPromises.lookup('replay-guard.invalid', { all: true });
    if (addresses.length !== 1 || addresses[0].address !== REPLAY_DNS_ADDRESS.address)
      throw new Error('replay guard: DNS resolution was not stubbed, so a replay can still reach the real resolver');
    if (!replay.dnsAttempts().includes('replay-guard.invalid'))
      throw new Error('replay guard: the stubbed DNS answer was not recorded on the replay');
  } finally {
    replay.restore();
  }
  if (globalThis.fetch !== realFetch) throw new Error('replay guard: restore() did not put the real fetch back');
  if (http.request !== realHttpRequest || http.get !== realHttpGet) throw new Error('replay guard: restore() did not put node:http back');
  if (https.request !== realHttpsRequest || https.get !== realHttpsGet)
    throw new Error('replay guard: restore() did not put node:https back');
  if (dnsPromises.lookup !== realDnsLookup) throw new Error('replay guard: restore() did not put node:dns/promises back');
  return refused.length;
}

export function installRecorder(name: string) {
  const exchanges = new Map<string, RecordedExchange>();
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : undefined) ?? 'GET').toUpperCase();
    const body = bodyText(init.body);
    const key = requestKey(method, url, body);
    const response = await real(input, init);
    const cloned = response.clone();
    const text = await cloned.text();
    exchanges.set(key, {
      key,
      request: {
        method,
        url: canonicalUrl(url),
        body: body === '' ? null : body,
        headers: redact(headersObject(init.headers)),
      },
      response: {
        status: response.status,
        headers: responseHeaders(response.headers),
        body: text,
      },
    });
    return response;
  };
  return {
    restore() {
      globalThis.fetch = real;
    },
    save() {
      saveFixture(name, exchanges);
    },
    entries() {
      return [...exchanges.values()];
    },
    count() {
      return exchanges.size;
    },
  };
}
