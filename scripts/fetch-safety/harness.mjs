import { Readable } from 'node:stream';

import { HttpFetchProvider } from '../../src/providers/http.ts';

export const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

export function httpSettings(overrides = {}) {
  return {
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    minDirectHtmlChars: 2_048,
    http: { enabled: true },
    ...overrides,
  };
}

export function providerWith(fetchImpl, lookup = PUBLIC_LOOKUP, overrides = {}) {
  return new HttpFetchProvider({ settings: () => httpSettings(overrides), lookup, fetch: fetchImpl });
}

export function textResponse(body, status = 200, headers = { 'content-type': 'text/plain' }) {
  return new Response(body, { status, headers });
}

export function incoming({ statusCode = 200, headers = {}, body = '' } = {}) {
  const message = Readable.from([Buffer.from(body)]);
  message.statusCode = statusCode;
  message.headers = headers;
  return message;
}

export function fakeRequest(response = incoming()) {
  const captured = { options: undefined, calls: 0, ended: false };
  const request = (options, onResponse) => {
    captured.options = options;
    captured.calls += 1;
    const handlers = {};
    const handle = {
      on(event, handler) {
        handlers[event] = handler;
        return this;
      },
      destroy(reason) {
        handlers.error?.(reason);
      },
      end() {
        captured.ended = true;
      },
    };
    setImmediate(() => onResponse(response));
    return handle;
  };
  captured.request = request;
  return captured;
}

export function routerSettings(overrides = {}) {
  return {
    fetchOrder: ['http', 'tavily'],
    http: { enabled: true },
    tavily: { enabled: true },
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

export function trackedStream(counter, chunk) {
  return new ReadableStream({
    start(controller) {
      if (chunk !== undefined) controller.enqueue(chunk);
    },
    cancel() {
      counter.cancelled += 1;
    },
  });
}

export function erroringStream(error) {
  return new ReadableStream({
    start(controller) {
      controller.error(error);
    },
  });
}

export function abortLike(message = 'stop') {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

export function trustContextFor(connection) {
  const webContext = {
    get(name) {
      return name === 'connection' ? connection : undefined;
    },
    plugin(spec) {
      return spec.apply(webContext);
    },
  };
  return webContext;
}
