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
      const normalized = Array.isArray(args[0]) ? args[0] : undefined;
      const [options, address] = normalized ?? args;
      if (typeof options === 'number') guard(address, 'tcp');
      if (options && typeof options === 'object') {
        const connection = options as { host?: unknown; hostname?: unknown; lookup?: unknown };
        guard(connection.host ?? connection.hostname, 'tcp');
        if (typeof connection.lookup === 'function') {
          const lookup = connection.lookup;
          const checked = function (this: unknown, ...input: unknown[]) {
            const callback = input.at(-1);
            if (typeof callback !== 'function') return Reflect.apply(lookup, this, input);
            const finish = (...result: unknown[]) => {
              if (result[0]) return Reflect.apply(callback, this, result);
              const value = result[1];
              const addresses = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
              try {
                for (const entry of addresses) {
                  const resolved =
                    typeof entry === 'string'
                      ? entry
                      : entry && typeof entry === 'object' && 'address' in entry
                        ? entry.address
                        : undefined;
                  guard(resolved, 'tcp');
                }
              } catch (blocked) {
                return Reflect.apply(callback, this, [blocked]);
              }
              return Reflect.apply(callback, this, result);
            };
            return Reflect.apply(lookup, this, [...input.slice(0, -1), finish]);
          };
          const guarded = { ...connection, lookup: checked };
          if (normalized) normalized[0] = guarded;
          else args[0] = guarded;
        }
      }
      return Reflect.apply(target, self, args);
    },
  });
  syncBuiltinESMExports();
}
