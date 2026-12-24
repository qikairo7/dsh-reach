import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import type { LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import module from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

export const REPLAY_DNS_ADDRESS = Object.freeze({ address: '93.184.216.34', family: 4 });

export type ChannelProtocol = 'http:' | 'https:';
export type ChannelMethod = 'request' | 'get';
export type ChannelFunction = (...args: unknown[]) => unknown;

export interface ChannelModule {
  request: ChannelFunction;
  get: ChannelFunction;
}

export interface RequestDescription {
  url: string;
  method: string;
}

export interface ChannelAttempt extends RequestDescription {
  channel: string;
}

export type ChannelHandler = (
  protocol: ChannelProtocol,
  method: ChannelMethod,
  args: unknown[],
  original: ChannelFunction,
  target: ChannelModule,
) => unknown;

export type DnsGuardResolver = (
  hostname: string,
  options: number | LookupOptions | undefined,
  original: typeof dnsPromises.lookup,
) => Promise<unknown>;

export type SocketChannel = 'net.connect' | 'tls.connect';
export type SocketTarget = { readonly kind: 'pipe' } | { readonly kind: 'tcp'; readonly host: string };
export type SocketGuardHandler = (channel: SocketChannel, target: SocketTarget) => boolean;

export function describeRequest(protocol: ChannelProtocol, input: unknown): RequestDescription {
  if (typeof input === 'string' || input instanceof URL) return { url: new URL(String(input)).href, method: 'GET' };
  const options =
    input !== null && (typeof input === 'object' || typeof input === 'function')
      ? (input as { hostname?: unknown; host?: unknown; port?: unknown; path?: unknown; method?: unknown })
      : {};
  const hostname = options.hostname ?? options.host ?? 'unknown';
  const port = options.port === undefined || options.port === '' ? '' : `:${options.port}`;
  const path = options.path ?? '/';
  const method = typeof options.method === 'string' ? options.method.toUpperCase() : 'GET';
  return { url: `${protocol}//${hostname}${port}${path}`, method };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof URL);
}

function hostFromOptions(options: Record<string, unknown>): string {
  if (typeof options.host === 'string' && options.host !== '') return options.host;
  if (typeof options.hostname === 'string' && options.hostname !== '') return options.hostname;
  return 'localhost';
}

export function describeSocketTarget(args: readonly unknown[]): SocketTarget {
  const first = args[0];
  if (isRecord(first)) {
    if (typeof first.path === 'string' && first.path !== '') return { kind: 'pipe' };
    return { kind: 'tcp', host: hostFromOptions(first) };
  }
  if (Array.isArray(first)) return describeSocketTarget(first);
  const numericString = typeof first === 'string' && first !== '' && Number.isFinite(Number(first)) && Number(first) >= 0;
  if (typeof first === 'number' || numericString) {
    const second = args[1];
    if (isRecord(second)) return { kind: 'tcp', host: hostFromOptions(second) };
    if (typeof second === 'string' && second !== '') return { kind: 'tcp', host: second };
    return { kind: 'tcp', host: 'localhost' };
  }
  if (typeof first === 'string' && first !== '') return { kind: 'pipe' };
  return { kind: 'tcp', host: 'localhost' };
}

export function installChannelGuards(attempts: ChannelAttempt[], handler?: ChannelHandler): () => void {
  const restores: Array<() => void> = [];
  const channels: Array<readonly [string, ChannelProtocol, ChannelModule]> = [
    ['node:http', 'http:', http as unknown as ChannelModule],
    ['node:https', 'https:', https as unknown as ChannelModule],
  ];
  for (const [channel, protocol, target] of channels) {
    for (const method of ['request', 'get'] as const) {
      const original = target[method];
      target[method] = function guardedRequest(...args: unknown[]): unknown {
        const described = describeRequest(protocol, args[0]);
        attempts.push({ channel: `${channel}.${method}`, ...described });
        if (handler !== undefined) return handler(protocol, method, args, original, target);
        throw new Error(`offline channel blocked: ${channel}.${method}`);
      };
      restores.push(() => {
        target[method] = original;
      });
    }
  }
  module.syncBuiltinESMExports();
  return () => {
    for (const restore of restores.reverse()) restore();
    module.syncBuiltinESMExports();
  };
}

export function installDnsGuard(hostnames: string[], resolve: DnsGuardResolver = async () => [{ ...REPLAY_DNS_ADDRESS }]): () => void {
  const original = dnsPromises.lookup;
  const originalCallback = dns.lookup;
  const guardedLookup = async (hostname: string, options?: number | LookupOptions): Promise<unknown> => {
    hostnames.push(hostname);
    return resolve(hostname, options, original);
  };
  const guardedCallbackLookup = (hostname: string, options?: unknown, callback?: unknown): void => {
    let actualOptions = options;
    let actualCallback = callback;
    if (typeof actualOptions === 'function') {
      actualCallback = actualOptions;
      actualOptions = undefined;
    }
    if (typeof actualCallback !== 'function') {
      originalCallback(hostname, actualOptions as never, actualCallback as never);
      return;
    }
    const done = actualCallback as (...args: unknown[]) => void;
    hostnames.push(hostname);
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(resolve(hostname, actualOptions as number | LookupOptions | undefined, original));
    } catch (error) {
      done(error);
      return;
    }
    const all = isRecord(actualOptions) && actualOptions.all === true;
    pending.then(
      (value) => {
        if (Array.isArray(value)) {
          if (all) done(null, value);
          else {
            const first = value[0] as { address?: unknown; family?: unknown } | undefined;
            done(null, first?.address, first?.family);
          }
          return;
        }
        if (isRecord(value) && 'address' in value) {
          if (all) done(null, [value]);
          else done(null, value.address, value.family);
          return;
        }
        done(null, value);
      },
      (error) => done(error),
    );
  };
  dnsPromises.lookup = guardedLookup as unknown as typeof dnsPromises.lookup;
  dns.lookup = guardedCallbackLookup as unknown as typeof dns.lookup;
  module.syncBuiltinESMExports();
  return () => {
    dnsPromises.lookup = original;
    dns.lookup = originalCallback;
    module.syncBuiltinESMExports();
  };
}

export function installSocketGuards(attempts: string[], handler: SocketGuardHandler = () => false): () => void {
  const restores: Array<() => void> = [];
  const patch = (owner: Record<string, unknown>, key: string, channel: SocketChannel): void => {
    const original = owner[key] as (...args: unknown[]) => unknown;
    owner[key] = function guardedSocket(this: unknown, ...args: unknown[]): unknown {
      const target = describeSocketTarget(args);
      attempts.push(channel);
      if (handler(channel, target)) return original.apply(this, args);
      throw new Error(`offline socket blocked: ${channel}`);
    };
    restores.push(() => {
      owner[key] = original;
    });
  };
  patch(net.Socket.prototype as unknown as Record<string, unknown>, 'connect', 'net.connect');
  patch(net as unknown as Record<string, unknown>, 'connect', 'net.connect');
  patch(net as unknown as Record<string, unknown>, 'createConnection', 'net.connect');
  patch(tls as unknown as Record<string, unknown>, 'connect', 'tls.connect');
  module.syncBuiltinESMExports();
  return () => {
    for (const restore of restores.reverse()) restore();
    module.syncBuiltinESMExports();
  };
}
