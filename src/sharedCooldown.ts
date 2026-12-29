import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeDeadline, newerDeadline } from './cooldownPolicy.ts';

export interface SharedCooldownStore {
  read(provider: string, method: string, key: string, now: number): number;
  rest(provider: string, method: string, key: string, now: number, until: number): void;
}

function identityDirectory(directory: string, provider: string, method: string): string {
  return join(directory, encodeURIComponent(provider), encodeURIComponent(method));
}

function keyFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function createSharedCooldownStore(directory: string | undefined): SharedCooldownStore {
  if (directory === undefined) return { read: () => 0, rest: () => undefined };
  return {
    read(provider, method, key, now) {
      const folder = identityDirectory(directory, provider, method);
      const prefix = keyFingerprint(key) + '-';
      let files: string[];
      try {
        files = readdirSync(folder);
      } catch {
        return 0;
      }
      let latest = 0;
      for (const file of files) {
        if (!file.startsWith(prefix) || !/^[1-9]\d*\.json$/u.test(file.slice(prefix.length))) continue;
        const until = Number(file.slice(prefix.length, -'.json'.length));
        let marker: unknown;
        try {
          marker = JSON.parse(readFileSync(join(folder, file), 'utf8'));
        } catch {
          continue;
        }
        if (marker === null || typeof marker !== 'object' || Object.keys(marker).length !== 1 || Reflect.get(marker, 'until') !== until) {
          continue;
        }
        if (until <= now) {
          try {
            unlinkSync(join(folder, file));
          } catch {}
          continue;
        }
        if (Number.isSafeInteger(until)) latest = newerDeadline(latest, until);
      }
      return activeDeadline(latest, now);
    },
    rest(provider, method, key, now, until) {
      if (!Number.isSafeInteger(until) || until <= now) return;
      const folder = identityDirectory(directory, provider, method);
      const file = join(folder, `${keyFingerprint(key)}-${until}.json`);
      const temporary = join(folder, `.${process.pid}-${randomUUID()}.tmp`);
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(temporary, JSON.stringify({ until }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
      } catch {
        try {
          unlinkSync(temporary);
        } catch {}
      }
    },
  };
}
