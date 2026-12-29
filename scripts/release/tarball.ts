import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { parseStableTag } from '../release-notes.ts';
import { PACKAGE_NAME_PATTERN } from './git.ts';
import { buildNpmRunnerArgs, NPM_REGISTRY } from './npm.ts';
import { defaultRunner, errnoCode, exitStatus, isPlainObject } from './process.ts';
import type { TarballMatchOptions } from './types.ts';

export const MANIFEST_LIMIT = 1024 * 1024;
export const MAX_TARBALL_BYTES = 100 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const NPM_METADATA_IGNORED_FIELDS = new Set([
  '_from',
  '_id',
  '_integrity',
  '_nodeVersion',
  '_npmUser',
  '_resolved',
  '_where',
  '_shasum',
  'gitHead',
  'npmCommand',
]);

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

function assertSafeArchiveEntries(listOutput: string): void {
  for (const rawLine of listOutput.split(/\r?\n/u)) {
    const entry = rawLine.trim();
    if (entry === '') continue;
    if (entry.startsWith('/') || /^[A-Za-z]:/u.test(entry) || entry.includes('\\') || entry.includes('\0')) {
      throw new Error(`tarball 含有非法路径条目：${entry}`);
    }
    const segments = entry.replace(/\/$/u, '').split('/');
    if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
      throw new Error(`tarball 含有目录穿越或异常条目：${entry}`);
    }
  }
}

function collectRegularFiles(dir: string, baseDir = dir, output = new Map<string, string>()): Map<string, string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isSymbolicLink()) throw new Error(`解包目录不允许符号链接：${full}`);
    if (stat.isDirectory()) {
      collectRegularFiles(full, baseDir, output);
    } else if (stat.isFile()) {
      const rel = relative(baseDir, full).split(sep).join('/');
      if (!rel.startsWith('package/')) throw new Error(`tarball 包含 package/ 之外的文件：${rel}`);
      output.set(rel, full);
    } else {
      throw new Error(`tarball 包含不支持的文件类型：${full}`);
    }
  }
  return output;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function packageJsonEquivalent(localBuf: Buffer, publishedBuf: Buffer): boolean {
  if (localBuf.equals(publishedBuf)) return true;
  try {
    const localJson: unknown = JSON.parse(localBuf.toString('utf8'));
    const publishedJson: unknown = JSON.parse(publishedBuf.toString('utf8'));
    if (!isPlainObject(localJson) || !isPlainObject(publishedJson)) return false;
    const strip = (record: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(record).filter(([key]) => !NPM_METADATA_IGNORED_FIELDS.has(key)));
    return stableJson(strip(localJson)) === stableJson(strip(publishedJson));
  } catch {
    return false;
  }
}

function extractTarball(tarballPath: string, label: string): Map<string, Buffer> {
  const stat = statSync(tarballPath);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_TARBALL_BYTES) throw new Error(`${label} tarball 大小不合法：${stat.size}`);
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-tar-verify-'));
  try {
    const list = spawnSync('tar', ['-tzf', tarballPath], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (list.error || list.status !== 0) throw new Error(`无法列出 ${label} tarball 内容`);
    assertSafeArchiveEntries(list.stdout);
    const extract = spawnSync('tar', ['-xzf', tarballPath, '-C', tempDir, '--no-same-owner', '--no-same-permissions'], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (extract.error || extract.status !== 0) throw new Error(`无法解包 ${label} tarball`);
    const files = collectRegularFiles(tempDir);
    const buffers = new Map<string, Buffer>();
    let totalBytes = 0;
    for (const [name, filePath] of files) {
      const full = resolve(filePath);
      if (!isInsideDir(resolve(tempDir), full)) throw new Error(`${label} tarball 解包路径越界`);
      const content = readFileSync(full);
      totalBytes += content.byteLength;
      if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error(`${label} tarball 解压后超过大小上限`);
      buffers.set(name, content);
    }
    if (!buffers.has('package/package.json')) throw new Error(`${label} tarball 缺少 package/package.json`);
    return buffers;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function verifyTarballContentsMatch(
  localTarballPath: string,
  publishedTarballPath: string,
  options: { label?: string } = {},
): { comparedFiles: number } {
  const label = options.label ?? 'npm';
  const localFiles = extractTarball(localTarballPath, '本地');
  const publishedFiles = extractTarball(publishedTarballPath, label);
  const localKeys = [...localFiles.keys()].sort();
  const publishedKeys = [...publishedFiles.keys()].sort();
  const localSet = new Set(localKeys);
  const publishedSet = new Set(publishedKeys);
  const onlyLocal = localKeys.filter((key) => !publishedSet.has(key));
  const onlyPublished = publishedKeys.filter((key) => !localSet.has(key));
  if (onlyLocal.length > 0 || onlyPublished.length > 0) {
    const details = [...onlyLocal.map((key) => `仅本地有 ${key}`), ...onlyPublished.map((key) => `仅 ${label} 有 ${key}`)];
    throw new Error(`本地 tarball 与 npm 已发布 tarball 文件列表不一致：${details.slice(0, 10).join('；')}`);
  }
  for (const key of localKeys) {
    const localContent = localFiles.get(key);
    const publishedContent = publishedFiles.get(key);
    if (!localContent || !publishedContent) throw new Error('Missing tarball entry: ' + key);
    if (localContent.equals(publishedContent)) continue;
    if (key === 'package/package.json' && packageJsonEquivalent(localContent, publishedContent)) continue;
    throw new Error(`本地 tarball 与 npm 已发布 tarball 文件内容不一致：${key}`);
  }
  return { comparedFiles: localKeys.length };
}

function expectedTarballBaseName(packageName: string, version: string): string {
  const base = packageName.includes('/') ? packageName.slice(packageName.indexOf('/') + 1) : packageName;
  return `${base}-${version}.tgz`;
}

function publishedTarballUrl(packageName: string, version: string): string {
  if (!PACKAGE_NAME_PATTERN.test(packageName) || parseStableTag(`v${version}`) === null) {
    throw new Error(`非法的包名或版本，拒绝构造 npm tarball URL：${packageName}@${version}`);
  }
  return `${NPM_REGISTRY}/${packageName}/-/${expectedTarballBaseName(packageName, version)}`;
}

function downloadPublishedTarball(packageName: string, version: string, targetDir: string, cwd: string, env: NodeJS.ProcessEnv): string {
  const url = publishedTarballUrl(packageName, version);
  const invocation = buildNpmRunnerArgs(['pack', url, '--pack-destination', targetDir, '--registry', NPM_REGISTRY, '--ignore-scripts']);
  const result = defaultRunner(invocation.command, invocation.args, { cwd, env, timeoutMs: 60_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`无法从 npm 拉取 ${packageName}@${version} tarball（退出码 ${exitStatus(result)}）`);
  }
  const produced = result.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.tgz'))
    .pop();
  if (produced === undefined) throw new Error('npm pack 未返回 tarball 文件名');
  const producedPath = join(targetDir, produced);
  const targetPath = join(targetDir, 'published.tgz');
  if (resolve(producedPath) !== resolve(targetPath)) renameSync(producedPath, targetPath);
  return targetPath;
}

export function fetchPublishedNpmTarball(packageName: string, version: string, fetchImpl: typeof fetch): Promise<Buffer> {
  const url = publishedTarballUrl(packageName, version);
  return (async () => {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (response.status !== 200) throw new Error(`npm tarball 下载返回 HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_TARBALL_BYTES) throw new Error('npm tarball 大小超出允许范围');
    return buffer;
  })();
}

export async function fetchNpmTarballViaHttp(
  packageName: string,
  version: string,
  targetPath: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const buffer = await fetchPublishedNpmTarball(packageName, version, fetchImpl);
  writeFileSync(targetPath, buffer);
}

export async function verifyPublishedTarballMatches(
  packageName: string,
  version: string,
  localTarballPath: string,
  options: TarballMatchOptions & { fetchImpl?: typeof fetch } = {},
): Promise<{ comparedFiles: number }> {
  const cwd = options.cwd ?? process.cwd();
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-npm-fetch-'));
  try {
    const targetPath = join(tempDir, 'published.tgz');
    if (options.downloadPublished !== undefined) {
      options.downloadPublished(targetPath);
    } else if (options.fetchImpl !== undefined) {
      await fetchNpmTarballViaHttp(packageName, version, targetPath, options.fetchImpl);
    } else {
      downloadPublishedTarball(packageName, version, tempDir, cwd, options.env ?? process.env);
    }
    return verifyTarballContentsMatch(localTarballPath, targetPath, { label: 'npm' });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function readTarballManifest(tarballPath: string): Record<string, unknown> {
  const result = spawnSync('tar', ['-xOzf', tarballPath, 'package/package.json'], {
    maxBuffer: MANIFEST_LIMIT,
    timeout: 30_000,
    windowsHide: true,
  });
  if (errnoCode(result.error) === 'ENOBUFS' || (result.stdout?.length ?? 0) > MANIFEST_LIMIT) {
    throw new Error('tarball 中的 package/package.json 超过 1 MiB 上限');
  }
  if (result.error || result.status !== 0 || result.stdout.length === 0) {
    throw new Error(`无法从 tarball 读取 package/package.json（退出码 ${exitStatus(result)}）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.toString('utf8'));
  } catch {
    throw new Error('tarball 中的 package/package.json 不是合法 JSON');
  }
  if (!isPlainObject(parsed)) throw new Error('tarball package.json 顶层必须是对象');
  return parsed;
}
