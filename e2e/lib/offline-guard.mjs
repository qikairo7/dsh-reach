import { installChannelGuards, installDnsGuard } from './network-guard.mjs';

const originalFetch = globalThis.fetch;

function block(channel) {
  process.exitCode = 1;
  process.stderr.write(`offline guard blocked channel=${channel} code=WEB_OFFLINE_BLOCKED\n`);
  throw Object.assign(new Error('offline guard blocked'), { code: 'WEB_OFFLINE_BLOCKED' });
}

function loopbackUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function loopbackChannel(args) {
  const options = args[0];
  if (options === null || typeof options !== 'object' || options instanceof URL) return false;
  const hostname = options.hostname ?? options.host;
  return hostname === '127.0.0.1' || hostname === '::1';
}

globalThis.fetch = async (input, init) => {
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
