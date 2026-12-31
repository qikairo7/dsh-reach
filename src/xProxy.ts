import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { webError } from './errors.ts';

const PROXY_ALLOWED_HOSTS: ReadonlySet<string> = new Set(['x.com', 'api.fxtwitter.com']);
const TUNNEL_DEADLINE_MS = 15_000;

export function parseXProxyUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return undefined;
  const target = URL.parse(trimmed);
  if (
    !target ||
    target.protocol !== 'http:' ||
    target.username !== '' ||
    target.password !== '' ||
    (target.pathname !== '' && target.pathname !== '/') ||
    target.search !== '' ||
    target.hash !== '' ||
    !/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/iu.test(target.hostname) ||
    (target.port !== '' && (!/^\d+$/u.test(target.port) || Number(target.port) < 1 || Number(target.port) > 65535))
  ) {
    throw webError('X proxy URL must be an http://host:port address without credentials or path.', 'WEB_INVALID_URL');
  }
  return target.origin;
}

function openTunnel(
  proxyOrigin: string,
  servername: string,
  signal: AbortSignal | undefined,
  callback: (err: Error | null, socket?: tls.TLSSocket) => void,
): void {
  const proxy = new URL(proxyOrigin);
  let settled = false;
  let secure: tls.TLSSocket | undefined;
  const cleanup = () => {
    clearTimeout(deadlineTimer);
    signal?.removeEventListener('abort', onAbort);
  };
  const finish = (err: Error | null, socket?: tls.TLSSocket) => {
    if (settled) {
      socket?.destroy();
      return;
    }
    settled = true;
    cleanup();
    callback(err, socket);
  };
  const connectReq = http.request({
    host: proxy.hostname,
    port: Number(proxy.port || 80),
    method: 'CONNECT',
    path: `${servername}:443`,
    headers: { host: `${servername}:443` },
  });
  connectReq.on('error', (error) => {
    finish(error instanceof Error ? error : new Error(String(error)));
  });
  const onAbort = () => {
    const reason = signal?.reason instanceof Error ? signal.reason : new Error('X proxy tunnel aborted');
    connectReq.destroy(reason);
    secure?.destroy(reason);
    finish(reason);
  };
  const deadlineTimer = setTimeout(() => {
    const err = new Error('X proxy tunnel timed out');
    connectReq.destroy(err);
    secure?.destroy(err);
    finish(err);
  }, TUNNEL_DEADLINE_MS);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted === true) {
    onAbort();
    return;
  }
  if (!PROXY_ALLOWED_HOSTS.has(servername)) {
    finish(new Error('X proxy tunnel refused unexpected target host'));
    return;
  }
  connectReq.once('connect', (res, socket) => {
    if (settled || signal?.aborted === true) {
      socket.destroy();
      return;
    }
    if (res.statusCode !== 200) {
      socket.destroy();
      finish(new Error(`X proxy CONNECT failed with status ${String(res.statusCode)}`));
      return;
    }
    secure = tls.connect({ socket, servername, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true });
    secure.once('secureConnect', () => {
      if (settled || signal?.aborted === true) {
        secure?.destroy();
        return;
      }
      finish(null, secure);
    });
    secure.on('error', (error) => {
      finish(error);
    });
  });
  connectReq.end();
}

export function createXRequest(proxyValue: string | undefined): typeof https.request | undefined {
  const proxyOrigin = parseXProxyUrl(proxyValue);
  if (proxyOrigin === undefined) return undefined;
  return ((
    first: string | URL | http.RequestOptions,
    second?: http.RequestOptions | ((res: http.IncomingMessage) => void),
    third?: (res: http.IncomingMessage) => void,
  ) => {
    const urlArg = typeof first === 'string' || first instanceof URL;
    const base = urlArg
      ? new URL(first as string | URL)
      : new URL(String(first.protocol ?? 'https:') + '//' + String(first.hostname ?? first.host ?? '') + String(first.path ?? '/'));
    if (base.protocol !== 'https:' || !PROXY_ALLOWED_HOSTS.has(base.hostname) || (base.port !== '' && base.port !== '443')) {
      throw webError('X proxy only allows https://x.com or https://api.fxtwitter.com on port 443.', 'WEB_BLOCKED_URL');
    }
    const options = urlArg
      ? ((typeof second === 'object' && second !== null ? second : {}) as http.RequestOptions)
      : (first as http.RequestOptions);
    if (options.port !== undefined && Number(options.port) !== 443) {
      throw webError('X proxy only allows https://x.com or https://api.fxtwitter.com on port 443.', 'WEB_BLOCKED_URL');
    }
    const callback = urlArg ? (typeof second === 'function' ? second : third) : typeof second === 'function' ? second : undefined;
    const signal = options.signal;
    const agent = new https.Agent({ keepAlive: false });
    agent.createConnection = (
      connectOptions: http.RequestOptions,
      cb?: (err: Error | null, stream: import('node:stream').Duplex) => void,
    ) => {
      if (!cb) return undefined;
      const done = cb;
      openTunnel(proxyOrigin, base.hostname, signal, (err, socket) => {
        if (err || !socket) {
          done(err ?? new Error('X proxy tunnel failed'), undefined as unknown as import('node:stream').Duplex);
          return;
        }
        done(null, socket);
      });
      return undefined;
    };
    return https.request(
      {
        protocol: 'https:',
        hostname: base.hostname,
        port: 443,
        path: typeof options.path === 'string' ? options.path : base.pathname + base.search,
        method: options.method ?? 'GET',
        headers: options.headers,
        ...(signal === undefined ? {} : { signal }),
        agent,
      },
      callback,
    );
  }) as typeof https.request;
}
