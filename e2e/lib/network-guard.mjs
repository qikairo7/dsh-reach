import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import module from 'node:module';

export const REPLAY_DNS_ADDRESS = Object.freeze({ address: '93.184.216.34', family: 4 });

export function describeRequest(protocol, input) {
  if (typeof input === 'string' || input instanceof URL) return { url: new URL(String(input)).href, method: 'GET' };
  const options = input ?? {};
  const hostname = options.hostname ?? options.host ?? 'unknown';
  const port = options.port === undefined || options.port === '' ? '' : `:${options.port}`;
  const path = options.path ?? '/';
  const method = typeof options.method === 'string' ? options.method.toUpperCase() : 'GET';
  return { url: `${protocol}//${hostname}${port}${path}`, method };
}

export function installChannelGuards(attempts, handler) {
  const restores = [];
  for (const [channel, protocol, target] of [
    ['node:http', 'http:', http],
    ['node:https', 'https:', https],
  ]) {
    for (const method of ['request', 'get']) {
      const original = target[method];
      target[method] = function guardedRequest(...args) {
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

export function installDnsGuard(hostnames, resolve = async () => [{ ...REPLAY_DNS_ADDRESS }]) {
  const original = dnsPromises.lookup;
  dnsPromises.lookup = async (hostname, options) => {
    hostnames.push(hostname);
    return resolve(hostname, options, original);
  };
  module.syncBuiltinESMExports();
  return () => {
    dnsPromises.lookup = original;
    module.syncBuiltinESMExports();
  };
}
