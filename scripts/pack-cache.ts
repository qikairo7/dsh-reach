import { randomUUID } from 'node:crypto';
import { appendFileSync, type Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { acquireLock, releaseLock } from './pack-cache-lock.ts';
import { publishOutput } from './pack-cache-output.ts';
import { createSnapshot, digest, PACK_CACHE_VERSION, stableJson, type PackRunner, type PackSnapshot } from './pack-cache-snapshot.ts';
import { tarballFiles } from './pack-cache-tarball.ts';
import { ROOT } from './verify-live/root.ts';
import { BUILD_TIMEOUT_MS, buildEnvironment, resolvePnpm, runLogged, type ResolvedPnpm } from './verify-live/shared.ts';

export type { PackRunner } from './pack-cache-snapshot.ts';

type StoredManifest = { version: number; key: string; name: string; size: number; sha256: string; buildMs: number };
type Entry = { manifest: StoredManifest; bytes: Buffer };

export type PackCacheOptions = {
  readonly pnpm: ResolvedPnpm;
  readonly logDir: string;
  readonly packDir: string;
  readonly root?: string;
  readonly cacheDir?: string;
  readonly runner?: PackRunner;
  readonly log?: (message: string) => void;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
};

export type PackCacheResult = { tarball: string; buildMs: number; packName: string; logPath: string; cacheHit: boolean };

function inside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function lstatOptional(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function readBytes(path: string): Promise<Buffer> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('安装包不是普通文件');
  return readFile(path);
}

function outputMatches(snapshot: PackSnapshot, bytes: Buffer): boolean {
  const contents = tarballFiles(bytes);
  return (
    contents.size === snapshot.inputs.length &&
    snapshot.inputs.every((entry) => {
      const content = contents.get(entry.path);
      if (content === undefined) return false;
      if (entry.path !== 'package.json') return digest(content) === entry.sha256;
      try {
        return stableJson(JSON.parse(content.toString('utf8'))) === stableJson(snapshot.packed);
      } catch {
        return false;
      }
    })
  );
}

function sourceMatches(before: PackSnapshot, after: PackSnapshot): boolean {
  return (
    after.observed.length === before.observed.length &&
    after.observed.every((entry) => {
      const previous = before.observed.find((candidate) => candidate.path === entry.path);
      return previous !== undefined && previous.mtimeMs === entry.mtimeMs && previous.ctimeMs === entry.ctimeMs;
    })
  );
}

function storedManifest(value: unknown, key: string): StoredManifest | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const manifest = value as Partial<StoredManifest>;
  if (
    manifest.version !== PACK_CACHE_VERSION ||
    manifest.key !== key ||
    typeof manifest.name !== 'string' ||
    manifest.name === '' ||
    basename(manifest.name) !== manifest.name ||
    manifest.name.includes('\\') ||
    !manifest.name.endsWith('.tgz') ||
    typeof manifest.size !== 'number' ||
    !Number.isSafeInteger(manifest.size) ||
    manifest.size < 0 ||
    typeof manifest.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(manifest.sha256) ||
    typeof manifest.buildMs !== 'number' ||
    !Number.isFinite(manifest.buildMs) ||
    manifest.buildMs < 0
  )
    return undefined;
  return manifest as StoredManifest;
}

async function readEntry(cacheDir: string, key: string): Promise<Entry | undefined> {
  if (!/^[0-9a-f]{64}$/u.test(key)) return undefined;
  const entry = join(cacheDir, key);
  let stored: unknown;
  try {
    stored = JSON.parse(await readFile(join(entry, 'manifest.json'), 'utf8'));
  } catch {
    return undefined;
  }
  const manifest = storedManifest(stored, key);
  if (manifest === undefined) return undefined;
  let bytes: Buffer;
  try {
    bytes = await readBytes(join(entry, 'package.tgz'));
  } catch {
    return undefined;
  }
  if (bytes.length !== manifest.size || digest(bytes) !== manifest.sha256) return undefined;
  return { manifest, bytes };
}

async function quarantine(cacheDir: string, key: string): Promise<void> {
  const entry = join(cacheDir, key);
  const target = join(cacheDir, `.corrupt-${key.slice(0, 16)}-${process.pid}-${randomUUID().slice(0, 8)}`);
  try {
    await rename(entry, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const info = await lstatOptional(target);
  if (info === undefined || info.isSymbolicLink() || !info.isDirectory()) return;
  const names = await readdir(target);
  for (const name of names) {
    const child = await lstatOptional(join(target, name));
    if (child === undefined || child.isSymbolicLink() || !child.isFile()) return;
  }
  if (names.every((name) => name === 'manifest.json' || name === 'package.tgz'))
    await rm(target, { recursive: true, force: true }).catch(() => undefined);
}

async function store(cacheDir: string, key: string, name: string, bytes: Buffer, buildMs: number): Promise<Entry & { created: boolean }> {
  const existing = await readEntry(cacheDir, key);
  if (existing !== undefined) return { ...existing, created: false };
  const entry = join(cacheDir, key);
  if ((await lstatOptional(entry)) !== undefined) await quarantine(cacheDir, key);
  const staging = await mkdtemp(join(cacheDir, '.entry-'));
  try {
    const manifest: StoredManifest = { version: PACK_CACHE_VERSION, key, name, size: bytes.length, sha256: digest(bytes), buildMs };
    await writeFile(join(staging, 'package.tgz'), bytes, { flag: 'wx' });
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
    try {
      await rename(staging, entry);
      return { manifest, bytes, created: true };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') throw error;
      const winner = await readEntry(cacheDir, key);
      if (winner !== undefined) return { ...winner, created: false };
      const targetState = await lstat(entry).then(
        () => 'present',
        (failure: NodeJS.ErrnoException) => failure.code ?? 'unknown',
      );
      throw new Error(`打包缓存条目发布失败（${code}，目标 ${targetState}）：${entry}`, { cause: error });
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function packWithCache(options: PackCacheOptions): Promise<PackCacheResult> {
  const root = resolve(options.root ?? ROOT);
  const cacheDir = resolve(options.cacheDir ?? join(root, '.e2e', 'pack-cache'));
  if (!inside(join(root, '.e2e'), cacheDir) && !inside(join(ROOT, '.e2e'), cacheDir)) throw new Error('打包缓存必须位于项目 .e2e 目录内');
  const logDir = resolve(options.logDir);
  const packDir = resolve(options.packDir);
  const runner = options.runner ?? runLogged;
  const timeoutMs = options.timeoutMs ?? BUILD_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs 必须是正数');
  const log = options.log ?? (() => {});
  const lockDir = join(root, '.e2e');
  const snapshot = (timeout: number) =>
    createSnapshot({ pnpm: options.pnpm, root, runner, logDir, timeoutMs: timeout, signal: options.signal });
  options.signal?.throwIfAborted();
  await mkdir(cacheDir, { recursive: true });
  await mkdir(logDir, { recursive: true });
  await mkdir(packDir, { recursive: true });
  await mkdir(lockDir, { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const remaining = (): number => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('打包缓存操作超时');
    return left;
  };
  const lockPath = join(lockDir, 'pack-cache.lock');
  options.signal?.throwIfAborted();
  const lock = await acquireLock(lockPath, deadline, log, options.signal);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const current = await snapshot(remaining());
      options.signal?.throwIfAborted();
      const cached = await readEntry(cacheDir, current.key);
      if (cached !== undefined) {
        options.signal?.throwIfAborted();
        const destination = await publishOutput(cached.bytes, packDir, current.key, cached.manifest.name);
        options.signal?.throwIfAborted();
        const logPath = join(logDir, 'pack.log');
        await writeFile(logPath, `[pack-cache] hit ${current.key} ${cached.manifest.name}\n`, 'utf8');
        log(`[pack-cache] 命中 ${current.key.slice(0, 12)}`);
        return { tarball: destination, buildMs: cached.manifest.buildMs, packName: cached.manifest.name, logPath, cacheHit: true };
      }
      log(`[pack-cache] 未命中 ${current.key.slice(0, 12)}`);
      const staging = await mkdtemp(join(cacheDir, '.build-'));
      try {
        options.signal?.throwIfAborted();
        const pack = await runner(options.pnpm.command, [...options.pnpm.prefix, 'pack', '--pack-destination', staging], {
          cwd: root,
          env: buildEnvironment(),
          logPath: join(logDir, 'pack.log'),
          timeoutMs: remaining(),
          signal: options.signal,
        });
        options.signal?.throwIfAborted();
        const produced = (await readdir(staging)).filter((name) => name.endsWith('.tgz'));
        const [name] = produced;
        if (pack.code !== 0 || pack.timedOut || name === undefined || produced.length !== 1)
          throw new Error(`pnpm pack ${pack.timedOut ? '超时' : '失败或未产出唯一安装包'}`);
        if (name !== current.filename) throw new Error('pnpm pack 产物文件名与清单不一致');
        const bytes = await readBytes(join(staging, name));
        if (!bytes.length) throw new Error('pnpm pack 产物为空');
        const after = await snapshot(remaining());
        options.signal?.throwIfAborted();
        if (after.lockKey !== current.lockKey || !sourceMatches(current, after) || !outputMatches(after, bytes)) {
          if (Date.now() >= deadline) throw new Error('打包输入持续变化，未发布缓存产物');
          log('[pack-cache] 打包期间输入或产物发生变化，重试');
          continue;
        }
        options.signal?.throwIfAborted();
        const stored = await store(cacheDir, after.key, name, bytes, pack.ms);
        if (options.signal?.aborted) {
          if (stored.created) await quarantine(cacheDir, after.key);
          options.signal.throwIfAborted();
        }
        const destination = await publishOutput(stored.bytes, packDir, after.key, stored.manifest.name);
        options.signal?.throwIfAborted();
        return {
          tarball: destination,
          buildMs: stored.manifest.buildMs,
          packName: stored.manifest.name,
          logPath: pack.logPath,
          cacheHit: false,
        };
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
  } finally {
    await releaseLock(lock);
  }
}

async function runPackCacheCli(args: string[]): Promise<void> {
  const [mode, rootArg, cacheDir, packDir, logDir, timeoutArg] = args;
  if (!['inspect', 'pack'].includes(mode ?? '') || [rootArg, cacheDir, packDir, logDir].some((value) => value === undefined))
    throw new Error('用法：pack-cache.ts <inspect|pack> <root> <cacheDir> <packDir> <logDir> [timeoutMs]');
  const root = resolve(rootArg);
  const timeoutMs = timeoutArg === undefined ? BUILD_TIMEOUT_MS : Number(timeoutArg);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs 必须是正数');
  const pnpm = await resolvePnpm();
  if (pnpm === undefined) throw new Error('pnpm is required to pack the desktop plugin');
  const options = { pnpm, root, cacheDir, packDir, logDir, timeoutMs };
  if (mode === 'inspect') {
    const logDirPath = resolve(logDir);
    await mkdir(logDirPath, { recursive: true });
    const value = await createSnapshot({ ...options, runner: runLogged, logDir: logDirPath });
    process.stdout.write(`${JSON.stringify({ key: value.key, files: value.paths })}\n`);
    return;
  }
  const logPath = join(resolve(logDir), 'pack-cache.log');
  const result = await packWithCache({ ...options, log: (message) => appendFileSync(logPath, `${message}\n`) });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const invoked = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
if (invoked === fileURLToPath(import.meta.url)) await runPackCacheCli(process.argv.slice(2));
