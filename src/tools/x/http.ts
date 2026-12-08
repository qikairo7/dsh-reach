import type { BrowserAlias, BrowserProfile, EmulationOS } from 'wreq-js';
import { toolWires, withCookie } from '../wire.ts';
import type { Wire } from '../wire.ts';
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

interface XHttpOptions {
  browser: BrowserProfile | BrowserAlias;
  os?: EmulationOS;
  timeoutMs?: number;
  jar: CookieJar;
  wire?: Wire;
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
  const finalHeaders = jar && jar.cookies.length > 0 ? withCookie(headers, jar.header()) : headers;
  return { method, url: request.url, headers: finalHeaders, body };
}

export class XHttp {
  declare browser: BrowserProfile | BrowserAlias;
  declare os: EmulationOS;
  declare timeoutMs: number;
  declare jar: CookieJar;
  declare wire: Wire;

  constructor({ browser, os = 'windows', timeoutMs = 30_000, jar, wire = toolWires.x }: XHttpOptions) {
    this.browser = browser;
    this.os = os;
    this.timeoutMs = timeoutMs;
    this.jar = jar;
    this.wire = wire;
  }

  async request(request: XRequest, signal?: AbortSignal): Promise<Response> {
    const wire = this.wire;
    wire.assertLive(signal);
    const prepared = prepare(request, this.jar);
    return wire.send(prepared, { browser: this.browser, os: this.os, timeoutMs: this.timeoutMs, signal });
  }
}
