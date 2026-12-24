import { installChannelGuards, installDnsGuard, installSocketGuards } from './network-guard.ts';

const originalFetch = globalThis.fetch;

function block(channel: string): never {
  process.exitCode = 1;
  process.stderr.write(`offline guard blocked channel=${channel} code=WEB_OFFLINE_BLOCKED\n`);
  throw Object.assign(new Error('offline guard blocked'), { code: 'WEB_OFFLINE_BLOCKED' });
}

function loopbackHostname(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const host = value.toLowerCase().replace(/^\[|\]$/gu, '');
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function loopbackUrl(url: string): boolean {
  try {
    return loopbackHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

function loopbackChannel(args: unknown[]): boolean {
  const first = args[0];
  const second = args[1];
  if (second !== null && typeof second === 'object' && !(second instanceof URL) && !Array.isArray(second)) {
    const options = second as { hostname?: unknown; host?: unknown };
    const host = options.hostname ?? options.host;
    if (host !== undefined) return loopbackHostname(host);
  }
  if (first !== null && typeof first === 'object' && !(first instanceof URL) && !Array.isArray(first)) {
    const options = first as { hostname?: unknown; host?: unknown };
    const host = options.hostname ?? options.host;
    return host === undefined ? true : loopbackHostname(host);
  }
  if (first instanceof URL || typeof first === 'string') {
    try {
      return loopbackHostname(new URL(String(first)).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

function validFamilyOption(options: unknown): boolean {
  if (options === undefined) return true;
  if (typeof options === 'number') return options === 0 || options === 4 || options === 6;
  if (options === null || typeof options !== 'object') return false;
  const family = (options as { family?: unknown }).family;
  return family === undefined || family === 0 || family === 4 || family === 6 || family === 'IPv4' || family === 'IPv6';
}

globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
  const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (loopbackUrl(url)) {
    const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
    return originalFetch(input, {
      ...init,
      redirect: redirect === 'manual' || redirect === 'error' ? redirect : 'error',
    });
  }
  return block('globalThis.fetch');
};

installChannelGuards([], (protocol, method, args, original, target) => {
  if (loopbackChannel(args)) return original.apply(target, args);
  return block(`${protocol.replace(':', '')}.${method}`);
});
installDnsGuard([], async (hostname, options, original) => {
  if (loopbackHostname(hostname) && validFamilyOption(options)) return original(hostname, options as never);
  return block('dns.lookup');
});
installSocketGuards([], (channel, target) => {
  if (target.kind === 'pipe') return true;
  if (loopbackHostname(target.host)) return true;
  return block(channel);
});
