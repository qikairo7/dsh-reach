import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, type Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { acquireLock, releaseLock } from './pack-cache-lock.ts';
import { publishOutput } from './pack-cache-output.ts';
import { ROOT } from './verify-live/root.ts';
import {
  BUILD_TIMEOUT_MS,
  buildEnvironment,
  resolvePnpm,
  runLogged,
  type ResolvedPnpm,
  type RunLoggedResult,
} from './verify-live/shared.ts';

const VERSION = 1;
const sourceFolders = ['src', 'config', 'scripts'];
const manifestFiles = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.node-version',
  '.npmrc',
  'tsconfig.json',
  'tsconfig.server.json',
  'tsconfig.client.json',
];
const implicitFiles = ['README.md', 'README.en.md', 'LICENSE', 'CHANGELOG.md'];
const requiredPackedFiles = ['package.json', 'README.md', 'LICENSE'];
const ignoredSourceParts = new Set(['node_modules', '.git']);
const sensitiveSegments = new Set(['.git', '.e2e', 'node_modules', '.codex', '.agents', '.ssh', '.aws', '.gnupg', 'profiles']);
const sensitiveName = /^(?:\.env(?:\..+)?|\.envrc|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519))$/iu;
const sensitiveData = /^(?:credentials?|secrets?|sessions?)(?:\.(?:json|ya?ml|txt|ini|conf|cfg|toml|env))?$/iu;
const sensitiveExtension = /\.(?:pem|key|p12|pfx)$/iu;

type PackageManifest = {
  name?: unknown;
  version?: unknown;
  files?: unknown;
  scripts?: Record<string, string>;
  packageManager?: unknown;
  engines?: Record<string, string>;
};

type PackList = { filename?: unknown; manifest?: unknown; files?: { path?: unknown }[] };
type StoredManifest = { version: 1; key: string; name: string; size: number; sha256: string; buildMs: number };
type FileDigest = { path: string; sha256: string; mode: number };
type Snapshot = { key: string; lockKey: string; paths: string[]; filename: string };
type Entry = { manifest: StoredManifest; bytes: Buffer };
type ReadDigest = (path: string) => Promise<FileDigest>;
type PackRunOptions = Parameters<typeof runLogged>[2] & { readonly signal?: AbortSignal };

export type PackRunner = (command: string, args: string[], options: PackRunOptions) => Promise<RunLoggedResult>;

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

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function inside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function safeRelative(root: string, path: string): string {
  const value = relative(root, resolve(root, path)).replaceAll('\\', '/');
  if (value === '' || value === '..' || value.startsWith('../') || isAbsolute(value) || value.split('/').includes('..'))
    throw new Error(`打包输入路径越界：${path}`);
  return value;
}

async function lstatOptional(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function fileDigest(root: string, realRoot: string, path: string): Promise<FileDigest> {
  const relativePath = safeRelative(root, path);
  const full = join(root, relativePath);
  const info = await lstat(full);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`打包输入必须是普通文件：${relativePath}`);
  const realFile = await realpath(full);
  if (realFile !== realRoot && !inside(realRoot, realFile)) throw new Error(`打包输入越过根目录：${relativePath}`);
  return { path: relativePath, sha256: digest(await readFile(full)), mode: info.mode & 0o111 };
}

async function manifestOf(root: string): Promise<PackageManifest> {
  const value: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('package.json 必须是 JSON 对象');
  return value as PackageManifest;
}

async function sourceDigests(root: string, readDigest: ReadDigest): Promise<FileDigest[]> {
  const found: FileDigest[] = [];
  for (const folder of sourceFolders) {
    const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (entry.isDirectory()) continue;
      const path = relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
      if (path.split('/').some((part) => ignoredSourceParts.has(part))) continue;
      if (!entry.isFile()) throw new Error(`构建输入不支持符号链接或特殊文件：${path}`);
      found.push(await readDigest(path));
    }
  }
  for (const path of [...manifestFiles, ...implicitFiles]) {
    if ((await lstatOptional(join(root, path))) !== undefined) found.push(await readDigest(path));
  }
  return found.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

function forbiddenPackPath(path: string): boolean {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.some((part) => sensitiveSegments.has(part.toLowerCase())) ||
    sensitiveName.test(name) ||
    sensitiveData.test(name) ||
    sensitiveExtension.test(name)
  );
}

async function packList(
  pnpm: ResolvedPnpm,
  root: string,
  runner: PackRunner,
  logDir: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<PackList> {
  const result = await runner(pnpm.command, [...pnpm.prefix, 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: root,
    env: buildEnvironment(),
    logPath: join(logDir, `pack-list-${process.pid}-${randomUUID().slice(0, 8)}.log`),
    timeoutMs,
    signal,
  });
  signal?.throwIfAborted();
  if (result.code !== 0 || result.timedOut) throw new Error(`无法获取 pnpm pack 清单：${result.err.trim() || result.out.trim()}`);
  let value: unknown;
  try {
    value = JSON.parse(result.out);
  } catch {
    throw new Error('pnpm pack 清单不是有效 JSON');
  }
  if (value === null || typeof value !== 'object' || !Array.isArray((value as PackList).files)) throw new Error('pnpm pack 清单缺少 files');
  return value as PackList;
}

function packPaths(list: PackList): string[] {
  const paths: string[] = [];
  for (const entry of list.files ?? []) {
    const path = entry?.path;
    if (
      typeof path !== 'string' ||
      path === '' ||
      path.startsWith('/') ||
      /^[A-Za-z]:/u.test(path) ||
      path.includes('\\') ||
      path.includes('\0') ||
      path.split('/').some((part) => part === '' || part === '.' || part === '..')
    )
      throw new Error(`pnpm pack 返回非法文件路径：${String(path)}`);
    if (forbiddenPackPath(path)) throw new Error(`打包清单包含禁止缓存的敏感路径：${path}`);
    paths.push(path);
  }
  return [...new Set(paths)].sort();
}

function packedManifest(fallback: PackageManifest, list: PackList): PackageManifest {
  return list.manifest !== null && typeof list.manifest === 'object' ? (list.manifest as PackageManifest) : fallback;
}

function validatePackList(manifest: PackageManifest, list: PackList, paths: string[]): string {
  if (typeof manifest.name !== 'string' || manifest.name === '' || typeof manifest.version !== 'string' || manifest.version === '')
    throw new Error('打包清单缺少包名或版本');
  for (const path of requiredPackedFiles) if (!paths.includes(path)) throw new Error(`打包清单缺少必需文件：${path}`);
  const filename = list.filename;
  if (
    typeof filename !== 'string' ||
    filename === '' ||
    basename(filename) !== filename ||
    filename.includes('\\') ||
    filename.includes('\0') ||
    !filename.endsWith('.tgz')
  )
    throw new Error('打包清单缺少合法 tarball 文件名');
  return filename;
}

async function toolIdentity(pnpm: ResolvedPnpm, root: string, runner: PackRunner, logDir: string, timeoutMs: number, signal?: AbortSignal) {
  const result = await runner(pnpm.command, [...pnpm.prefix, '--version'], {
    cwd: root,
    env: buildEnvironment(),
    logPath: join(logDir, `pnpm-version-${process.pid}-${randomUUID().slice(0, 8)}.log`),
    timeoutMs,
    signal,
  });
  signal?.throwIfAborted();
  if (result.code !== 0 || result.timedOut) throw new Error('无法读取 pnpm 版本');
  const version =
    result.out
      .trim()
      .split(/\r?\n/u)
      .find((line) => line !== '') ?? '';
  if (version === '') throw new Error('pnpm 版本输出为空');
  const lockfile = await readFile(join(root, 'pnpm-lock.yaml')).catch(() => Buffer.alloc(0));
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    pnpmVersion: version,
    pnpmCommand: pnpm.command,
    pnpmPrefix: pnpm.prefix,
    pnpmSource: pnpm.source,
    lockSha256: digest(lockfile),
  };
}

async function snapshot(options: PackCacheOptions, root: string, runner: PackRunner, logDir: string, timeoutMs: number): Promise<Snapshot> {
  options.signal?.throwIfAborted();
  const realRoot = await realpath(root);
  const manifest = await manifestOf(root);
  const list = await packList(options.pnpm, root, runner, logDir, timeoutMs, options.signal);
  const paths = packPaths(list);
  const packed = packedManifest(manifest, list);
  const filename = validatePackList(packed, list, paths);
  const digests = new Map<string, Promise<FileDigest>>();
  const readDigest: ReadDigest = (path) => {
    const existing = digests.get(path);
    if (existing !== undefined) return existing;
    const pending = fileDigest(root, realRoot, path);
    digests.set(path, pending);
    return pending;
  };
  const source = await sourceDigests(root, readDigest);
  const inputs = await Promise.all(paths.map((path) => readDigest(path)));
  const tools = await toolIdentity(options.pnpm, root, runner, logDir, timeoutMs, options.signal);
  const stableInputs = inputs.filter((entry) => !entry.path.startsWith('dist/'));
  const lockKey = digest(stableJson({ version: VERSION, manifest, source, stableInputs, tools }));
  const key = digest(stableJson({ version: VERSION, lockKey, paths, inputs, packedManifest: packed, filename }));
  return { key, lockKey, paths, filename };
}

async function readBytes(path: string): Promise<Buffer> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('安装包不是普通文件');
  return readFile(path);
}

function storedManifest(value: unknown, key: string): StoredManifest | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const manifest = value as Partial<StoredManifest>;
  if (
    manifest.version !== VERSION ||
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
    !/^[0-9a-f]{64}$/u.test(manifest.sha256) ||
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
    const manifest: StoredManifest = { version: VERSION, key, name, size: bytes.length, sha256: digest(bytes), buildMs };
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
      const current = await snapshot(options, root, runner, logDir, remaining());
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
        if (bytes.length === 0) throw new Error('pnpm pack 产物为空');
        const after = await snapshot(options, root, runner, logDir, remaining());
        options.signal?.throwIfAborted();
        if (after.lockKey !== current.lockKey) {
          if (Date.now() >= deadline) throw new Error('打包输入持续变化，未发布缓存产物');
          log('[pack-cache] 打包期间输入发生变化，重试');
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
  if (
    !['inspect', 'pack'].includes(mode ?? '') ||
    rootArg === undefined ||
    cacheDir === undefined ||
    packDir === undefined ||
    logDir === undefined
  )
    throw new Error('用法：pack-cache.ts <inspect|pack> <root> <cacheDir> <packDir> <logDir> [timeoutMs]');
  const root = resolve(rootArg);
  const timeoutMs = timeoutArg === undefined ? BUILD_TIMEOUT_MS : Number(timeoutArg);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs 必须是正数');
  const pnpm = await resolvePnpm();
  if (pnpm === undefined) throw new Error('pnpm is required to pack the desktop plugin');
  const options: PackCacheOptions = { pnpm, root, cacheDir, packDir, logDir, timeoutMs };
  if (mode === 'inspect') {
    const logDirPath = resolve(logDir);
    await mkdir(logDirPath, { recursive: true });
    const value = await snapshot(options, root, runLogged, logDirPath, timeoutMs);
    process.stdout.write(`${JSON.stringify({ key: value.key, files: value.paths })}\n`);
    return;
  }
  const logPath = join(resolve(logDir), 'pack-cache.log');
  const result = await packWithCache({ ...options, log: (message) => appendFileSync(logPath, `${message}\n`) });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const invoked = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
if (invoked === fileURLToPath(import.meta.url)) await runPackCacheCli(process.argv.slice(2));
