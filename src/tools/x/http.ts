import type { BrowserAlias, BrowserProfile, EmulationOS, Transport } from 'wreq-js';
import { webError } from '../../errors.ts';
import { XSearchError } from './errors.ts';
import { compactJson } from './py.ts';

interface CookiePair {
  name: string;
  value: string;
}

interface XRequest {
  method?: string;
  url: string;
  json?: unknown;
  headers?: Array<[string, string]>;
}

interface PreparedXRequest {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body: string | null;
}

interface XSenderOptions {
  browser?: BrowserProfile | BrowserAlias;
  os?: EmulationOS;
  timeoutMs?: number;
  signal?: AbortSignal;
}

type XSender = (prepared: PreparedXRequest, options: XSenderOptions) => Promise<Response>;

interface XHttpOptions {
  browser: BrowserProfile | BrowserAlias;
  os?: EmulationOS;
  timeoutMs?: number;
  jar: CookieJar;
}

let sender: XSender | null = null;
const transports = new Map<string, Promise<Transport>>();

export function setSenderForTests(fn: XSender): () => void {
  const previous = sender;
  sender = fn;
  return () => {
    sender = previous;
  };
}

async function wreqSender(prepared: PreparedXRequest, options: XSenderOptions): Promise<Response> {
  const wreq = await import('wreq-js');
  const key = `${options.browser}|${options.os}`;
  let transport = transports.get(key);
  if (!transport) {
    transport = wreq.createTransport({ browser: options.browser, os: options.os });
    transports.set(key, transport);
  }
  return wreq.fetch(prepared.url, {
    method: prepared.method,
    headers: prepared.headers,
    body: prepared.body ?? undefined,
    transport: await transport,
    timeout: options.timeoutMs,
    redirect: 'manual',
    disableDefaultHeaders: true,
    signal: options.signal,
  });
}

export function parseCookies(input: unknown): CookiePair[] {
  const text = String(input ?? '').trim();
  if (text.length === 0) return [];
  if (text.startsWith('[')) {
    let cookies: CookiePair[];
    try {
      cookies = JSON.parse(text);
    } catch (cause) {
      throw new XSearchError('X cookie 不是合法的 JSON 数组：请重新从浏览器导出 cookie', 'X_COOKIE_INVALID', { cause });
    }
    return cookies.map((cookie) => ({ name: String(cookie.name), value: String(cookie.value) }));
  }
  const out: CookiePair[] = [];
  for (const part of text.replace(/^cookie:\s*/i, '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (name.length > 0) out.push({ name, value: part.slice(index + 1).trim() });
  }
  return out;
}

export class CookieJar {
  declare cookies: CookiePair[];

  constructor(cookies: CookiePair[] = []) {
    this.cookies = cookies;
  }

  get(name: string): string | undefined {
    return this.cookies.find((cookie) => cookie.name === name)?.value;
  }

  has(name: string): boolean {
    return this.cookies.some((cookie) => cookie.name === name);
  }

  header(): string {
    return this.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  }
}

function prepare(request: XRequest, jar?: CookieJar): PreparedXRequest {
  const method = (request.method ?? 'GET').toUpperCase();
  const headers = [...(request.headers ?? [])];
  let body: string | null = null;
  if (request.json !== undefined) {
    body = compactJson(request.json);
    if (!headers.some(([name]) => name.toLowerCase() === 'content-type')) headers.push(['content-type', 'application/json']);
  }
  if (jar && jar.cookies.length > 0) {
    const at = headers.findIndex(([name]) => name.toLowerCase() === 'priority');
    headers.splice(at < 0 ? headers.length : at, 0, ['cookie', jar.header()]);
  }
  return { method, url: request.url, headers, body };
}

function toNetworkError(error: unknown): XSearchError {
  if (error instanceof XSearchError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new XSearchError(`X 网络错误：${message}`, 'X_NETWORK', { cause: error });
}

export class XHttp {
  declare browser: BrowserProfile | BrowserAlias;
  declare os: EmulationOS;
  declare timeoutMs: number;
  declare jar: CookieJar;

  constructor({ browser, os = 'windows', timeoutMs = 30_000, jar }: XHttpOptions) {
    this.browser = browser;
    this.os = os;
    this.timeoutMs = timeoutMs;
    this.jar = jar;
  }

  async request(request: XRequest, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted === true) {
      throw webError('X 请求已取消', 'WEB_ABORTED', { cause: signal.reason });
    }
    const prepared = prepare(request, this.jar);
    const run = sender ?? wreqSender;
    try {
      return await run(prepared, { browser: this.browser, os: this.os, timeoutMs: this.timeoutMs, signal });
    } catch (error) {
      if (signal?.aborted) {
        throw webError('X 请求已取消', 'WEB_ABORTED', { cause: signal.reason ?? error });
      }
      throw toNetworkError(error);
    }
  }
}
