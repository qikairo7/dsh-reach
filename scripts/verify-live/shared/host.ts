import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';

import { exists, runCapture } from './process.ts';
import { assertOwnedArtifactPath, errorCode } from './text.ts';
import type {
  HostShadowReport,
  NpmHostLayout,
  PluginCandidateResult,
  PrepareDshHostResult,
  ResolvedDsh,
  ShadowCandidate,
} from './types.ts';

const DSH_HOST_PACKAGE = '@deepseek-ai/dsh';
const DSH_HOST_ENTRY_PARTS = [...DSH_HOST_PACKAGE.split('/'), 'lib', 'bin.js'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function samePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

export function npmHostLayoutOf(dsh: ResolvedDsh): NpmHostLayout | undefined {
  if (dsh.prefix.length !== 1) return undefined;
  const entry = resolve(dsh.prefix[0]);
  const expected = DSH_HOST_ENTRY_PARTS;
  const parts = entry.split(sep);
  if (parts.length < expected.length) return undefined;
  const tail = parts.slice(-expected.length);
  const matches =
    process.platform === 'win32'
      ? tail.every((part, index) => part.toLowerCase() === expected[index].toLowerCase())
      : tail.every((part, index) => part === expected[index]);
  if (!matches) return undefined;
  const libDir = dirname(entry);
  const packageRoot = dirname(libDir);
  return { entry, packageRoot, packageJson: join(packageRoot, 'package.json'), libDir };
}

function manifestString(manifest: Record<string, unknown>, field: string): string {
  const value = manifest[field];
  return typeof value === 'string' ? value : '';
}

export function packageNameOf(manifest: unknown): string {
  return isRecord(manifest) ? manifestString(manifest, 'name') : '';
}

async function inspectCandidate(packageDir: string, packageName: string): Promise<ShadowCandidate | undefined> {
  const manifestPath = join(packageDir, 'package.json');
  try {
    const info = await lstat(manifestPath);
    if (!info.isFile() && !info.isSymbolicLink()) return undefined;
    const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!isRecord(manifest)) throw new Error(`${manifestPath} 不是 JSON 对象`);
    const name = manifestString(manifest, 'name');
    if (name !== packageName) return undefined;
    return { packageDir, manifestPath, name, version: manifestString(manifest, 'version') };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

function shadowIdentity(text: string): { name: string; version: string } {
  try {
    const manifest: unknown = JSON.parse(text);
    if (!isRecord(manifest)) return { name: '', version: '' };
    return { name: manifestString(manifest, 'name'), version: manifestString(manifest, 'version') };
  } catch {
    return { name: '', version: '' };
  }
}

async function inspectShadowCandidate(packageDir: string): Promise<ShadowCandidate | undefined> {
  const manifestPath = join(packageDir, 'package.json');
  const info = await lstat(manifestPath).then(
    (value) => value,
    (error: unknown) => {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    },
  );
  if (info === undefined) return undefined;
  if (!info.isFile()) return { packageDir, manifestPath, name: '', version: '' };
  const text = await readFile(manifestPath, 'utf8').catch(() => '');
  const identity = text === '' ? { name: '', version: '' } : shadowIdentity(text);
  return { packageDir, manifestPath, ...identity };
}

export async function inspectHostShadowing(anchorPackageJson: string, packageName: string, profileDir?: string): Promise<HostShadowReport> {
  let searchPaths: string[] | null;
  try {
    searchPaths = createRequire(resolve(anchorPackageJson)).resolve.paths(packageName);
  } catch {
    return { status: 'unverified', candidates: [], reason: '无法解析 Node 查找路径' };
  }
  if (searchPaths === null) return { status: 'unverified', candidates: [], reason: 'Node 没有返回包查找路径' };
  const intended = profileDir === undefined ? undefined : join(profileDir, 'node_modules', ...packageName.split('/'));
  const candidates: ShadowCandidate[] = [];
  for (const searchPath of searchPaths) {
    const packageDir = join(searchPath, ...packageName.split('/'));
    if (intended !== undefined && samePath(packageDir, intended)) continue;
    try {
      const candidate = await inspectShadowCandidate(packageDir);
      if (candidate !== undefined) candidates.push(candidate);
    } catch {
      return { status: 'unverified', candidates, reason: '无法读取候选清单' };
    }
  }
  return { status: candidates.length === 0 ? 'clean' : 'conflict', candidates };
}

async function linkDirectory(source: string, target: string): Promise<void> {
  const actual = await realpath(source);
  await symlink(actual, target, process.platform === 'win32' ? 'junction' : 'dir');
}

function declaredDependencyNames(manifest: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const field of ['dependencies', 'optionalDependencies']) {
    const dependencies = manifest[field];
    if (!isRecord(dependencies)) continue;
    for (const name of Object.keys(dependencies)) names.add(name);
  }
  return [...names].sort();
}

async function resolveDeclaredDependency(anchorPackageJson: string, dependencyName: string): Promise<ShadowCandidate | undefined> {
  let searchPaths: string[] | null;
  try {
    searchPaths = createRequire(resolve(anchorPackageJson)).resolve.paths(dependencyName);
  } catch {
    return undefined;
  }
  if (searchPaths === null) return undefined;
  for (const searchPath of searchPaths) {
    const candidate = await inspectCandidate(join(searchPath, ...dependencyName.split('/')), dependencyName);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

async function createIsolatedHost(
  layout: NpmHostLayout,
  packageName: string,
  run: string,
  env: NodeJS.ProcessEnv,
  profileDir: string,
): Promise<PrepareDshHostResult> {
  await assertOwnedArtifactPath(run);
  const hostManifest: unknown = JSON.parse(await readFile(layout.packageJson, 'utf8'));
  if (!isRecord(hostManifest)) return { ok: false, message: '宿主 package.json 不是 JSON 对象，未验证' };
  const declaredDependencies = declaredDependencyNames(hostManifest);
  if (declaredDependencies.includes(packageName)) {
    return { ok: false, message: '宿主声明依赖与插件同名，无法可靠隔离，未验证' };
  }
  const tempRoot = await mkdtemp(join(run, 'host-'));
  const privateModules = join(tempRoot, 'node_modules');
  const tempHost = join(privateModules, ...DSH_HOST_PACKAGE.split('/'));
  const tempEntry = join(tempHost, 'lib', 'bin.js');
  await mkdir(tempHost, { recursive: true });
  await copyFile(layout.packageJson, join(tempHost, 'package.json'));
  await cp(layout.libDir, join(tempHost, 'lib'), { recursive: true, force: false, errorOnExist: true });
  for (const dependencyName of declaredDependencies) {
    const target = join(privateModules, ...dependencyName.split('/'));
    const dependency = await resolveDeclaredDependency(layout.packageJson, dependencyName);
    if (dependency === undefined) return { ok: false, message: `宿主声明依赖 ${dependencyName} 无法从私有目录或外层解析，未验证` };
    await mkdir(dirname(target), { recursive: true });
    await linkDirectory(dependency.packageDir, target);
  }
  for (const dependencyName of declaredDependencies) {
    const dependency = await inspectCandidate(join(privateModules, ...dependencyName.split('/')), dependencyName);
    if (dependency === undefined) return { ok: false, message: `宿主声明依赖 ${dependencyName} 未进入私有 node_modules，未验证` };
  }
  const shadow = await inspectHostShadowing(join(tempHost, 'package.json'), packageName, profileDir);
  if (shadow.status !== 'clean') {
    return {
      ok: false,
      message:
        shadow.status === 'conflict'
          ? '隔离后的临时入口仍能找到同名包，未验证'
          : `隔离后的临时入口无法核验同名包，未验证：${shadow.reason ?? '未知原因'}`,
      shadow,
    };
  }
  const probe = await runCapture(process.execPath, [tempEntry, '--version'], { cwd: tempHost, env, timeoutMs: 30_000 });
  if (probe.code !== 0) {
    return {
      ok: false,
      message: `隔离入口 --version 探针失败，退出码 ${probe.code}${probe.timedOut ? '，超时' : ''}，未验证`,
      shadow,
    };
  }
  return {
    ok: true,
    host: { command: process.execPath, prefix: [tempEntry], source: layout.entry, isolated: true, anchor: 'isolated', tempRoot },
    evidence: ['发现先于 profile 的同名包，已复制宿主 package.json 与 lib 并用私有 node_modules 隔离入口'],
  };
}

export async function prepareDshHost(
  dsh: ResolvedDsh,
  packageName: string,
  run: string,
  env: NodeJS.ProcessEnv,
  profileDir?: string,
): Promise<PrepareDshHostResult> {
  const layout = npmHostLayoutOf(dsh);
  if (layout === undefined) {
    return {
      ok: true,
      host: {
        command: dsh.command ?? process.execPath,
        prefix: [...dsh.prefix],
        source: dsh.source,
        isolated: false,
        anchor: 'unverified',
      },
      evidence: ['宿主安装锚点未核验：DSH_BIN 或非 npm 入口，保留原入口'],
    };
  }
  if (!(await exists(layout.entry)) || !(await exists(layout.packageJson)) || !(await exists(layout.libDir))) {
    return { ok: false, message: 'npm 宿主缺少入口、package.json 或 lib，无法核验安装锚点，未验证' };
  }
  const configuredProfile = env.DSH_PROFILE_DIR?.trim() ?? '';
  const actualProfile = profileDir ?? (configuredProfile === '' ? join(run, 'home', 'profiles', 'web') : resolve(configuredProfile));
  const shadow = await inspectHostShadowing(layout.packageJson, packageName, actualProfile);
  if (shadow.status === 'unverified') return { ok: false, message: `宿主安装锚点未验证：${shadow.reason ?? '未知原因'}`, shadow };
  if (shadow.status === 'clean') {
    return {
      ok: true,
      host: {
        command: dsh.command ?? process.execPath,
        prefix: [...dsh.prefix],
        source: dsh.source,
        isolated: false,
        anchor: 'verified-clean',
      },
      evidence: ['宿主安装锚点已核验：未发现先于 profile 的同名包，复用原入口'],
    };
  }
  try {
    return await createIsolatedHost(layout, packageName, run, env, actualProfile);
  } catch {
    return { ok: false, message: '无法准备隔离宿主入口，未验证', shadow };
  }
}

export async function readPluginCandidate(profileDir: string, packageName: string): Promise<PluginCandidateResult> {
  const manifestPath = join(profileDir, 'node_modules', ...packageName.split('/'), 'package.json');
  try {
    const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!isRecord(manifest)) return { ok: false, message: '插件候选清单不是 JSON 对象', manifestPath };
    const name = manifestString(manifest, 'name');
    const version = manifestString(manifest, 'version');
    if (name !== packageName) return { ok: false, message: `插件候选名称不符，未验证：${name === '' ? '空' : name}`, manifestPath };
    if (version === '') return { ok: false, message: '插件候选版本不可读，未验证', manifestPath };
    return { ok: true, name, version, manifestPath };
  } catch {
    return { ok: false, message: '插件候选清单不可读，未验证', manifestPath };
  }
}
