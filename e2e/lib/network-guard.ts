import dnsPromises from 'node:dns/promises';
import type { LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import module from 'node:module';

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
  const guardedLookup = async (hostname: string, options?: number | LookupOptions): Promise<unknown> => {
    hostnames.push(hostname);
    return resolve(hostname, options, original);
  };
  dnsPromises.lookup = guardedLookup as unknown as typeof dnsPromises.lookup;
  module.syncBuiltinESMExports();
  return () => {
    dnsPromises.lookup = original;
    module.syncBuiltinESMExports();
  };
}
