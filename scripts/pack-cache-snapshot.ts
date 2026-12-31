import { createHash, randomUUID } from 'node:crypto';
import { type Stats } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { buildEnvironment, runLogged, type ResolvedPnpm, type RunLoggedResult } from './verify-live/shared.ts';

export const PACK_CACHE_VERSION = 2;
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

export type PackageManifest = {
  name?: unknown;
  version?: unknown;
  files?: unknown;
  scripts?: Record<string, string>;
  packageManager?: unknown;
  engines?: Record<string, string>;
};

type PackList = { filename?: unknown; manifest?: unknown; files?: { path?: unknown }[] };
export type FileDigest = { path: string; sha256: string; mode: number; mtimeMs: number; ctimeMs: number };
export type PackSnapshot = {
  key: string;
  lockKey: string;
  paths: string[];
  filename: string;
  inputs: FileDigest[];
  packed: PackageManifest;
  observed: FileDigest[];
};
type ReadDigest = (path: string) => Promise<FileDigest>;
export type PackRunner = (command: string, args: string[], options: Parameters<typeof runLogged>[2]) => Promise<RunLoggedResult>;
type SnapshotOptions = {
  readonly pnpm: ResolvedPnpm;
  readonly root: string;
  readonly runner: PackRunner;
  readonly logDir: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
};

export function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stableJson(value: unknown): string {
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
  return {
    path: relativePath,
    sha256: digest(await readFile(full)),
    mode: info.mode & 0o111,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
  };
}

function stableFile(entry: FileDigest): Omit<FileDigest, 'mtimeMs' | 'ctimeMs'> {
  return { path: entry.path, sha256: entry.sha256, mode: entry.mode };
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

async function packList(options: SnapshotOptions): Promise<PackList> {
  const { pnpm, root, runner, logDir, timeoutMs, signal } = options;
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

async function toolIdentity(options: SnapshotOptions) {
  const { pnpm, root, runner, logDir, timeoutMs, signal } = options;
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

export async function createSnapshot(options: SnapshotOptions): Promise<PackSnapshot> {
  options.signal?.throwIfAborted();
  const realRoot = await realpath(options.root);
  const manifest = await manifestOf(options.root);
  const list = await packList(options);
  const paths = packPaths(list);
  const packed = packedManifest(manifest, list);
  const filename = validatePackList(packed, list, paths);
  const digests = new Map<string, Promise<FileDigest>>();
  const readDigest: ReadDigest = (path) => {
    const existing = digests.get(path);
    if (existing !== undefined) return existing;
    const pending = fileDigest(options.root, realRoot, path);
    digests.set(path, pending);
    return pending;
  };
  const source = await sourceDigests(options.root, readDigest);
  const inputs = await Promise.all(paths.map((path) => readDigest(path)));
  const tools = await toolIdentity(options);
  const stableInputs = inputs.filter((entry) => !entry.path.startsWith('dist/'));
  const lockKey = digest(
    stableJson({
      version: PACK_CACHE_VERSION,
      manifest,
      source: source.map(stableFile),
      stableInputs: stableInputs.map(stableFile),
      tools,
    }),
  );
  const key = digest(
    stableJson({ version: PACK_CACHE_VERSION, lockKey, paths, inputs: inputs.map(stableFile), packedManifest: packed, filename }),
  );
  return { key, lockKey, paths, filename, inputs, packed, observed: source };
}
