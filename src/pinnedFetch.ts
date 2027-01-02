import http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, RequestOptions } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

interface PinnedAddress {
  address: string;
  family: number;
}

interface PinnedFetchResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
  url: string;
  bodyUsed: boolean;
}

interface PinnedFetchOptions {
  addresses?: PinnedAddress[];
  headers?: Record<string, string>;
  signal?: AbortSignal;
  redirect?: 'error' | 'follow' | 'manual';
  request?: typeof http.request;
  viaHostProxy?: boolean;
  fetch?: typeof globalThis.fetch;
  method?: string;
  body?: string;
}

function pinnedLookup(addresses: PinnedAddress[]): LookupFunction {
  return (hostname, options, callback) => {
    if (options?.all === true) {
      callback(null, addresses);
      return;
    }
    const [first] = addresses;
    callback(null, first.address, first.family);
  };
}

function toHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, String(value));
    }
  }
  return headers;
}

export function fetchPinned(url: string, options: PinnedFetchOptions = {}): Promise<PinnedFetchResponse> {
  const { addresses, headers = {}, signal, redirect, request, viaHostProxy = false, fetch: hostFetch, method = 'GET', body } = options;
  if (viaHostProxy) {
    const sendHost = hostFetch ?? globalThis.fetch;
    return sendHost(url, {
      method,
      ...(body === undefined ? {} : { body }),
      ...(redirect === undefined ? {} : { redirect }),
      headers,
      signal,
    });
  }
  const target = new URL(url);
  const secure = target.protocol === 'https:';
  const agent = secure ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  const send = request ?? (secure ? https.request : http.request);
  const requestOptions: RequestOptions = {
    hostname: target.hostname,
    port: target.port === '' ? (secure ? 443 : 80) : Number(target.port),
    path: `${target.pathname}${target.search}`,
    method,
    headers,
    agent,
    ...(signal === undefined ? {} : { signal }),
    ...(addresses === undefined || addresses.length === 0 ? {} : { lookup: pinnedLookup(addresses) }),
  };

  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason);
      return;
    }
    let incoming: IncomingMessage | undefined = undefined;
    const onAbort = () => {
      const reason = signal?.reason;
      if (typeof handle.destroy === 'function') handle.destroy(reason);
      if (incoming !== undefined && typeof incoming.destroy === 'function') incoming.destroy(reason);
    };
    const handle = send(requestOptions, (message) => {
      if (signal?.aborted === true) {
        if (typeof message.destroy === 'function') message.destroy(signal.reason);
        if (typeof handle.destroy === 'function') handle.destroy(signal.reason);
        reject(signal.reason);
        return;
      }
      incoming = message;
      const status = message.statusCode ?? 0;
      const body = Readable.toWeb(message);
      if (!(body instanceof ReadableStream)) {
        message.destroy();
        reject(new TypeError('HTTP response body is not a ReadableStream'));
        return;
      }
      resolve({
        status,
        ok: status >= 200 && status < 300,
        headers: toHeaders(message.headers),
        body,
        url: target.href,
        bodyUsed: false,
      });
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    handle.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    handle.end(body);
  });
}
