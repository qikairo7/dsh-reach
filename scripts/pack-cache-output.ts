import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

type ExistingOutput = { state: 'missing' } | { state: 'blocked' } | { state: 'file'; bytes: Buffer };

function digest(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

async function existingOutput(path: string): Promise<ExistingOutput> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (info === undefined) return { state: 'missing' };
  if (info.isSymbolicLink() || !info.isFile()) return { state: 'blocked' };
  const bytes = await readFile(path).catch(() => undefined);
  return bytes === undefined ? { state: 'blocked' } : { state: 'file', bytes };
}

export async function publishOutput(bytes: Buffer, packDir: string, key: string, name: string): Promise<string> {
  const directory = join(packDir, key);
  const canonical = join(directory, name);
  const expected = digest(bytes);
  await mkdir(directory, { recursive: true });
  const existing = await existingOutput(canonical);
  if (existing.state === 'file' && digest(existing.bytes) === expected) return canonical;
  const unique = join(directory, `${name.slice(0, -4)}-${process.pid}-${randomUUID().slice(0, 8)}.tgz`);
  await writeFile(unique, bytes, { flag: 'wx' });
  if (existing.state !== 'missing') return unique;
  try {
    await link(unique, canonical);
    await rm(unique, { force: true }).catch(() => undefined);
    return canonical;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      const winner = await existingOutput(canonical);
      if (winner.state === 'file' && digest(winner.bytes) === expected) {
        await rm(unique, { force: true }).catch(() => undefined);
        return canonical;
      }
      return unique;
    }
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EXDEV'].includes(code ?? '')) return unique;
    await rm(unique, { force: true }).catch(() => undefined);
    throw error;
  }
}
