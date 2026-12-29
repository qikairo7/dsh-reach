import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function assertAbsent(target: string, label: string): string {
  const abs = resolve(target);
  if (abs === parse(abs).root) throw new Error(label + ' 不能是文件系统根目录');
  if (lstatSync(abs, { throwIfNoEntry: false })) throw new Error(label + ' 已存在，拒绝覆盖: ' + abs);
  return abs;
}

export function writeNewFile(target: string, content: string): void {
  const abs = assertAbsent(target, '目标文件');
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, { encoding: 'utf8', flag: 'wx' });
}

export async function writeNewDir(target: string, files: Map<string, string>): Promise<void> {
  const abs = assertAbsent(target, '恢复目录');
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = mkdtempSync(join(dirname(abs), '.' + basename(abs) + '-tmp-'));
  try {
    for (const [rel, content] of files) {
      const dest = resolve(tmp, rel);
      if (!dest.startsWith(tmp + sep)) throw new Error('越界写入被拒绝: ' + rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, { encoding: 'utf8', flag: 'wx' });
    }
    for (let attempt = 0; ; attempt++) {
      assertAbsent(abs, '恢复目录');
      try {
        renameSync(tmp, abs);
        return;
      } catch (error) {
        if (process.platform !== 'win32' || !(error instanceof Error) || !('code' in error) || error.code !== 'EPERM' || attempt >= 4)
          throw error;
        await delay(50 * 2 ** attempt);
      }
    }
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
  }
}
