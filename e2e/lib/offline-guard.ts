import { installChannelGuards, installDnsGuard } from './network-guard.ts';

const originalFetch = globalThis.fetch;

function block(channel: string): never {
  process.exitCode = 1;
  process.stderr.write(`offline guard blocked channel=${channel} code=WEB_OFFLINE_BLOCKED\n`);
  throw Object.assign(new Error('offline guard blocked'), { code: 'WEB_OFFLINE_BLOCKED' });
}

function loopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function loopbackChannel(args: unknown[]): boolean {
  const options = args[0];
  if (options === null || typeof options !== 'object' || options instanceof URL) return false;
  const hostname = (options as { hostname?: unknown; host?: unknown }).hostname ?? (options as { host?: unknown }).host;
  return hostname === '127.0.0.1' || hostname === '::1';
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
installDnsGuard([], async () => block('dns.lookup'));
