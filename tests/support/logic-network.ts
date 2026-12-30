import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { isIP, Socket } from 'node:net';

export function isolateLogicWorker(log: string) {
  function guard(host: unknown, transport: 'dns' | 'tcp') {
    if (typeof host !== 'string' || !host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return;
    if (transport === 'dns' && isIP(host)) return;
    appendFileSync(log, JSON.stringify({ kind: 'external', transport }) + '\n');
    throw new Error('Offline logic test blocked a non-loopback ' + transport + ' request');
  }

  dns.lookup = new Proxy(dns.lookup, {
    apply(target, self, args: unknown[]) {
      guard(args[0], 'dns');
      return Reflect.apply(target, self, args);
    },
  });
  dns.promises.lookup = new Proxy(dns.promises.lookup, {
    async apply(target, self, args: unknown[]) {
      guard(args[0], 'dns');
      return Reflect.apply(target, self, args);
    },
  });
  Socket.prototype.connect = new Proxy(Socket.prototype.connect, {
    apply(target, self, args: unknown[]) {
      const [options, address] = Array.isArray(args[0]) ? args[0] : args;
      if (typeof options === 'number') guard(address, 'tcp');
      if (options && typeof options === 'object') guard(options.host ?? options.hostname, 'tcp');
      return Reflect.apply(target, self, args);
    },
  });
  syncBuiltinESMExports();
}
