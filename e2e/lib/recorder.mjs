import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, '..', 'fixtures');

const HOP_BY_HOP = new Set(['connection', 'transfer-encoding', 'content-encoding', 'content-length', 'keep-alive']);

export function fixturePath(name) {
  return join(FIXTURE_DIR, `${name}.json`);
}

export function loadFixture(name) {
  const raw = readFileSync(fixturePath(name), 'utf8');
  const parsed = JSON.parse(raw);
  return new Map(parsed.exchanges.map((exchange) => [exchange.key, exchange]));
}

export function saveFixture(name, exchanges) {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  const payload = {
    case: name,
    recordedAt: new Date().toISOString(),
    exchanges: [...exchanges.values()].sort((left, right) => left.key.localeCompare(right.key)),
  };
  writeFileSync(fixturePath(name), `${JSON.stringify(payload, null, 2)}\n`);
}

function requestKey(method, url, body) {
  return createHash('sha256')
    .update(`${method.toUpperCase()} ${url}\n${body ?? ''}`)
    .digest('hex')
    .slice(0, 24);
}

function bodyText(body) {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8');
  return String(body);
}

function headersObject(headers) {
  const out = {};
  if (headers === undefined || headers === null) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value);
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers)) out[String(key).toLowerCase()] = String(value);
  return out;
}

function redact(headers) {
  const out = { ...headers };
  for (const key of Object.keys(out)) {
    if (key === 'authorization' || key === 'cookie' || key.includes('api-key') || key.includes('token')) out[key] = '<redacted>';
  }
  return out;
}

function responseHeaders(headers) {
  const out = {};
  if (headers === undefined || headers === null) return out;
  headers.forEach((value, key) => {
    const lower = String(key).toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    out[lower] = String(value);
  });
  return out;
}

class ReplayMissError extends Error {
  constructor(request) {
    super(`replay: no recorded exchange for ${request.method} ${request.url}`);
    this.name = 'ReplayMissError';
    this.request = request;
  }
}

export function installReplay(name, { strict = true } = {}) {
  const exchanges = loadFixture(name);
  const used = new Set();
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : undefined) ?? 'GET').toUpperCase();
    const body = bodyText(init.body);
    const key = requestKey(method, url, body);
    const exchange = exchanges.get(key);
    if (exchange === undefined) {
      if (strict) throw new ReplayMissError({ method, url, body, key });
      return real(input, init);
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
    },
    unused() {
      return [...exchanges.keys()].filter((key) => !used.has(key));
    },
    usedCount() {
      return used.size;
    },
    totalCount() {
      return exchanges.size;
    },
  };
}

export function installRecorder(name) {
  const exchanges = new Map();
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
        url,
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
    count() {
      return exchanges.size;
    },
  };
}
