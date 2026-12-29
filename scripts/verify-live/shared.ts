#!/usr/bin/env node

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  copyFile,
  cp,
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { isSecretParam, SECRET_PARAM_SOURCE } from '../redaction-rules.ts';

export const ARTIFACT_ROOT = join(tmpdir(), 'dsh-reach-verify');
export const BUILD_TIMEOUT_MS = 600_000;
export const VERDICT_CODES = Object.freeze({ VERIFIED: 0, 'NOT VERIFIED': 1, INCONCLUSIVE: 2 });
export type Verdict = keyof typeof VERDICT_CODES;
interface RunResult {
  code: number;
  out: string;
  err: string;
  ms: number;
  timedOut: boolean;
}
interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}
interface RunLoggedResult extends RunResult {
  logPath: string;
}
interface ResolvedDsh {
  command: string | undefined;
  prefix: string[];
  source: string;
  reason?: string;
}
export interface ResolvedPnpm {
  command: string;
  prefix: string[];
  source: string;
}
interface NpmHostLayout {
  entry: string;
  packageRoot: string;
  packageJson: string;
  libDir: string;
}
interface ShadowCandidate {
  packageDir: string;
  manifestPath: string;
  name: string;
  version: string;
}
interface HostShadowReport {
  status: 'clean' | 'conflict' | 'unverified';
  candidates: ShadowCandidate[];
  reason?: string;
}
interface PreparedDshHost {
  command: string;
  prefix: string[];
  source: string;
  isolated: boolean;
  anchor: 'verified-clean' | 'isolated' | 'unverified';
  tempRoot?: string;
}
type PrepareDshHostResult =
  { ok: true; host: PreparedDshHost; evidence: string[] } | { ok: false; message: string; shadow?: HostShadowReport };
type PluginCandidateResult =
  { ok: true; name: string; version: string; manifestPath: string } | { ok: false; message: string; manifestPath: string };
const DSH_HOST_PACKAGE = '@deepseek-ai/dsh';
const DSH_HOST_ENTRY_PARTS = [...DSH_HOST_PACKAGE.split('/'), 'lib', 'bin.js'];
export const TAIL_LINES = 20;
export const TAIL_BYTES = 64 * 1024;
export const EVIDENCE_BYTES = 32 * 1024;

const QUOTED_VALUE = String.raw`"(?:[^"\\\r\n]|\\.)*(?:"|$)|'(?:[^'\\\r\n]|\\.)*(?:'|$)`;
const SECRET_TEXT = new RegExp(
  String.raw`(?<query>[?&#](?<queryName>(?:${SECRET_PARAM_SOURCE}|(?=[^=&#?\s"'\x60]*%)[^=&#?\s"'\x60]+))=)(?<queryValue>${QUOTED_VALUE}|(?:[a-z][a-z0-9_-]*[ \t]+)?[^&#?\s"'\x60]*)|(?<authorization>(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?:[a-z][a-z0-9_-]*[ \t]+)?(?:${QUOTED_VALUE}|[^\s"',;]+)|(?<bearer>bearer[ \t]+)[A-Za-z0-9._~+/=-]+|(?<assignment>(?:api[-_]?key|apikey|cookie|secret)[ \t]*[:=][ \t]*)(?:${QUOTED_VALUE}|[^\s"',;]+)`,
  'gimu',
);
const CLAIM_NAME = /^[A-Za-z0-9._-]{1,64}$/u;
const SYSTEM_ENV_KEYS = Object.freeze([
  'SystemDrive',
  'SystemRoot',
  'windir',
  'ComSpec',
  'PATH',
  'PATHEXT',
  'TEMP',
  'TMP',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION',
  'NUMBER_OF_PROCESSORS',
  'PSModulePath',
  'DSH_E2E_HOST_NODE_OPTIONS',
  'DSH_E2E_NETWORK_FIXTURE',
  'DSH_E2E_NETWORK_LOG',
  'DSH_E2E_COV_DIR',
  'DSH_E2E_REPO_ROOT',
  'MOCK_MODEL_PORT',
  'E2E_DSH_API_KEY',
  'NODE_V8_COVERAGE',
]);
const POWERSHELL_ENV_KEYS = Object.freeze(['SystemDrive', 'SystemRoot', 'windir', 'TEMP', 'TMP']);

export function elapsed(started: bigint): number {
  return Number((process.hrtime.bigint() - started) / 1_000_000n);
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>((settle) => setTimeout(settle, ms));
}

function tailBuffer(limit: number) {
  let text = '';
  return {
    push(chunk: string) {
      text += chunk;
      if (text.length > limit) text = text.slice(text.length - limit);
    },
    text: () => text,
  };
}

export function tailLines(text: string, count = TAIL_LINES): string {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== '');
  return lines.slice(Math.max(0, lines.length - count)).join('\n');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

const redactText = (text: string): string =>
  text.replace(SECRET_TEXT, (match: string, ...args: unknown[]) => {
    const groups = args.at(-1);
    if (typeof groups !== 'object' || groups === null) return match;
    const query = 'query' in groups && typeof groups.query === 'string' ? groups.query : undefined;
    const queryName = 'queryName' in groups && typeof groups.queryName === 'string' ? groups.queryName : undefined;
    const queryValue = 'queryValue' in groups && typeof groups.queryValue === 'string' ? groups.queryValue : undefined;
    if (query !== undefined && queryName !== undefined && queryValue !== undefined) {
      if (isSecretParam(queryName)) return `${query}[redacted]`;
      return `${query}${redactText(queryValue)}`;
    }
    const authorization = 'authorization' in groups && typeof groups.authorization === 'string' ? groups.authorization : undefined;
    const bearer = 'bearer' in groups && typeof groups.bearer === 'string' ? groups.bearer : undefined;
    const assignment = 'assignment' in groups && typeof groups.assignment === 'string' ? groups.assignment : undefined;
    const prefix = authorization ?? bearer ?? assignment;
    return prefix === undefined ? match : `${prefix}[redacted]`;
  });

export const redact = redactText;

export function evidenceLine(metric: string, baseline: string, treatment: string, delta: string, threshold: string): string {
  return `${metric}：基线 ${baseline}；处理 ${treatment}；差值 ${delta}；阈值 ${threshold}`;
}

export function claimOf(raw: string | undefined, fallback: string): string {
  const claim = raw === undefined || raw === '' ? fallback : String(raw);
  if (!CLAIM_NAME.test(claim) || claim === '.' || claim === '..' || claim.endsWith('.')) {
    throw new Error(`主张名只能用字母、数字、点、下划线与连字符，且不能是点路径：${claim}`);
  }
  return claim;
}

export function artifactDirOf(claim: string): string {
  return join(ARTIFACT_ROOT, claimOf(claim, ''));
}

export async function assertOwnedArtifactPath(target: string): Promise<string> {
  const root = resolve(ARTIFACT_ROOT);
  const resolved = resolve(target);
  const rel = relative(root, resolved);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`拒绝访问 ${target}：它不在 ${ARTIFACT_ROOT} 的 claim 内`);
  }
  let current = root;
  for (const part of [null, ...rel.split(sep).filter((segment) => segment !== '')]) {
    if (part !== null) current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error(`拒绝访问 ${current}：检测到符号链接或目录联接`);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') break;
      throw error;
    }
  }
  return resolved;
}

export async function resolveClaimSessionPath(sessionPath: string): Promise<{ claim: string; sessionPath: string }> {
  const resolved = await assertOwnedArtifactPath(sessionPath);
  const rel = relative(resolve(ARTIFACT_ROOT), resolved);
  const parts = rel.split(sep);
  if (parts.length !== 2 || parts[1] !== 'session.json') throw new Error('会话文件不是主张目录下的 session.json');
  return { claim: claimOf(parts[0], ''), sessionPath: resolved };
}

export async function removeQuietly(target: string): Promise<void> {
  await rm(await assertOwnedArtifactPath(target), { recursive: true, force: true });
}

export async function pruneArtifactRoot(): Promise<void> {
  const root = resolve(ARTIFACT_ROOT);
  const info = await lstat(root).catch(() => null);
  if (info === null || info.isSymbolicLink()) return;
  const entries = await readdir(root).catch(() => null);
  if (entries?.length === 0) await rmdir(root).catch(() => undefined);
}

export function finish(verdict: Verdict, details?: string[]): void {
  for (const line of details ?? []) console.log(line);
  console.log(verdict);
  process.exitCode = VERDICT_CODES[verdict];
}

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function pathDirs(): string[] {
  return (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter((entry) => entry !== '');
}

async function findOnPath(names: string[]): Promise<string | undefined> {
  for (const dir of pathDirs()) {
    for (const name of names) {
      const full = join(dir, name);
      try {
        const info = await stat(full);
        if (info.isFile()) return full;
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

export async function resolveDsh(): Promise<ResolvedDsh | undefined> {
  const configured = process.env.DSH_BIN;
  if (configured !== undefined && configured !== '') return { command: configured, prefix: [], source: 'DSH_BIN' };
  const shim = await findOnPath(process.platform === 'win32' ? ['dsh.cmd', 'dsh.ps1', 'dsh'] : ['dsh']);
  if (shim === undefined) return undefined;
  const entry = join(dirname(shim), 'node_modules', ...DSH_HOST_ENTRY_PARTS);
  if (await exists(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  if (process.platform !== 'win32') return { command: shim, prefix: [], source: shim };
  return { command: undefined, prefix: [], source: shim, reason: `${shim} 旁边找不到 node_modules/@deepseek-ai/dsh/lib/bin.js` };
}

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
    if (dependency === undefined) {
      return {
        ok: false,
        message: `宿主声明依赖 ${dependencyName} 无法从私有目录或外层解析，未验证`,
      };
    }
    await mkdir(dirname(target), { recursive: true });
    await linkDirectory(dependency.packageDir, target);
  }
  for (const dependencyName of declaredDependencies) {
    const dependency = await inspectCandidate(join(privateModules, ...dependencyName.split('/')), dependencyName);
    if (dependency === undefined) {
      return {
        ok: false,
        message: `宿主声明依赖 ${dependencyName} 未进入私有 node_modules，未验证`,
      };
    }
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
    host: {
      command: process.execPath,
      prefix: [tempEntry],
      source: layout.entry,
      isolated: true,
      anchor: 'isolated',
      tempRoot,
    },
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
  if (shadow.status === 'unverified') {
    return { ok: false, message: `宿主安装锚点未验证：${shadow.reason ?? '未知原因'}`, shadow };
  }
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

export async function resolvePnpm(): Promise<ResolvedPnpm | undefined> {
  const configured = process.env.PNPM_BIN;
  if (configured !== undefined && configured !== '') return { command: configured, prefix: [], source: 'PNPM_BIN' };
  const shim = await findOnPath(process.platform === 'win32' ? ['pnpm.exe', 'pnpm.cmd', 'pnpm.ps1', 'pnpm'] : ['pnpm']);
  if (shim === undefined) return undefined;
  if (shim.endsWith('.exe')) return { command: shim, prefix: [], source: shim };
  const entries = [
    join(dirname(shim), 'node_modules', 'corepack', 'dist', 'pnpm.js'),
    join(dirname(shim), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
    join(dirname(shim), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  ];
  for (const entry of entries) {
    if (await exists(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  }
  if (process.platform !== 'win32') return { command: shim, prefix: [], source: shim };
  return undefined;
}

export function runCapture(command: string, args: string[], { cwd, env, timeoutMs }: RunOptions): Promise<RunResult> {
  const started = process.hrtime.bigint();
  return new Promise<RunResult>((settle) => {
    const out = tailBuffer(TAIL_BYTES);
    const err = tailBuffer(TAIL_BYTES);
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      settle({ code: -1, out: '', err: errorMessage(error), ms: elapsed(started), timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid !== undefined) {
        const cleanup = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
        });
        if (cleanup.error !== undefined || cleanup.status !== 0) {
          err.push(`PROCESS_CLEANUP_TIMEOUT ${cleanup.error?.message ?? `taskkill exit ${cleanup.status ?? -1}`}`);
          child.kill('SIGKILL');
        }
      } else {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    const done = (code: number) => {
      clearTimeout(timer);
      settle({ code, out: out.text(), err: err.text(), ms: elapsed(started), timedOut });
    };
    if (child.stdout === null || child.stderr === null) {
      clearTimeout(timer);
      settle({ code: -1, out: out.text(), err: `${err.text()}子进程未提供输出流`, ms: elapsed(started), timedOut });
      return;
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => out.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      settle({ code: -1, out: out.text(), err: `${err.text()}${errorMessage(error)}`, ms: elapsed(started), timedOut });
    });
    child.on('close', (code) => done(code ?? -1));
  });
}

export async function runLogged(
  command: string,
  args: string[],
  { cwd, env, logPath, timeoutMs }: RunOptions & { logPath: string },
): Promise<RunLoggedResult> {
  const result = await runCapture(command, args, { cwd, env, timeoutMs });
  const body = [`$ ${basename(command)} ${args.join(' ')}`, `exit ${result.code}`, '', result.out, result.err].join('\n');
  await writeFile(logPath, `${body.trimEnd()}\n`, 'utf8');
  return { ...result, logPath };
}

function systemEnv(keys: readonly string[] = SYSTEM_ENV_KEYS): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function buildEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.TYPESAFE_AI_API_KEY;
  delete env.MAGPIE_API_KEY;
  return env;
}

export function envFor(home: string, profile: string): NodeJS.ProcessEnv {
  const temp = join(home, 'tmp');
  const appData = join(home, 'AppData');
  return {
    ...systemEnv(),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(appData, 'Roaming'),
    LOCALAPPDATA: join(appData, 'Local'),
    TEMP: temp,
    TMP: temp,
    DSH_HOME: home,
    DSH_PROFILE: profile,
    DSH_PROFILE_DIR: join(home, 'profiles', profile),
    DSH_TELEMETRY_DISABLED: '1',
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
  };
}

export function portOpen(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0) return Promise.resolve(false);
  return new Promise<boolean>((settle) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const done = (open: boolean) => {
      socket.destroy();
      settle(open);
    };
    socket.setTimeout(1_000);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function processStartedAt(pid: unknown): Promise<string | undefined> {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('没有有效进程号');
  const windows = process.platform === 'win32';
  const root = process.env['SystemRoot'];
  if (windows && (!root || !isAbsolute(root))) throw new Error('缺少 Windows 系统目录');
  const command = windows ? join(root ?? '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'ps';
  const args = windows
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'; try { $process = [System.Diagnostics.Process]::GetProcessById(${pid}) } catch [System.ArgumentException] { exit 0 }; try { $ticks = $process.StartTime.ToUniversalTime().Ticks; $ticks - ($ticks % 10) } finally { $process.Dispose() }`,
      ]
    : ['-p', String(pid), '-o', 'lstart='];
  const env = windows ? systemEnv(POWERSHELL_ENV_KEYS) : { ...systemEnv(), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' };
  const result = await runCapture(command, args, { cwd: process.cwd(), env, timeoutMs: windows ? 15_000 : 5_000 });
  if (windows && result.timedOut) throw new Error('Windows 进程身份查询超时');
  if (windows && result.code === 0 && result.out.trim() === '') return undefined;
  if (!windows) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (errorCode(error) === 'ESRCH') return undefined;
      throw new Error('无法核实进程状态');
    }
  }
  const startedAt = result.out.trim().replace(/\s+/gu, ' ');
  if (result.timedOut || result.code !== 0 || startedAt === '') {
    const detail = windows ? result.err.match(/FullyQualifiedErrorId\s*:\s*([A-Za-z0-9_.-]{1,80})/u)?.[1] : undefined;
    throw new Error(`无法核实进程身份（${basename(command)} 退出码 ${result.code}${detail ? `，${detail}` : ''}）`);
  }
  return startedAt;
}

function killWindowsTree(pid: number): { killed: boolean; note: string } {
  const args = ['/PID', String(pid), '/T', '/F'];
  const result = spawnSync('taskkill.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  if (result.error !== undefined) return { killed: false, note: `taskkill 失败：${errorMessage(result.error)}` };
  return { killed: result.status === 0, note: `taskkill 退出码 ${result.status ?? -1}` };
}

export async function stopProcess(pid: unknown, expectedStartedAt: string): Promise<{ stopped: boolean; note: string }> {
  if (
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof expectedStartedAt !== 'string' ||
    expectedStartedAt === '' ||
    expectedStartedAt.length > 128
  ) {
    return { stopped: false, note: '缺少可核实的进程启动时间，拒绝发送信号' };
  }
  const windows = process.platform === 'win32';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let current;
    try {
      current = await processStartedAt(pid);
    } catch (error) {
      return { stopped: false, note: errorMessage(error) };
    }
    if (current === undefined) return { stopped: true, note: attempt === 0 ? '进程号已不存在' : '已停止' };
    if (current !== expectedStartedAt) {
      return attempt === 0
        ? { stopped: false, note: '进程启动时间不符，拒绝发送信号' }
        : { stopped: true, note: '原进程已退出，进程号已被复用' };
    }
    if (windows) {
      const killed = killWindowsTree(pid);
      if (!killed.killed) {
        let after: string | undefined;
        try {
          after = await processStartedAt(pid);
        } catch (error) {
          return { stopped: false, note: errorMessage(error) };
        }
        if (after === undefined) return { stopped: true, note: '进程号已不存在' };
        return { stopped: false, note: killed.note };
      }
    } else {
      const signal = attempt === 0 ? 'SIGTERM' : 'SIGKILL';
      try {
        process.kill(pid, signal);
      } catch {
        return { stopped: false, note: `发不出 ${signal}` };
      }
    }
    for (let wait = 0; wait < 40; wait += 1) {
      let current: boolean;
      if (windows) {
        try {
          current = (await processStartedAt(pid)) !== undefined;
        } catch (error) {
          return { stopped: false, note: errorMessage(error) };
        }
      } else {
        try {
          process.kill(pid, 0);
          current = true;
        } catch (error) {
          if (errorCode(error) === 'ESRCH') current = false;
          else return { stopped: false, note: '无法核实进程状态' };
        }
      }
      if (!current) return { stopped: true, note: attempt === 0 ? '已停止' : '已强制停止' };
      await delay(200);
    }
  }
  return { stopped: false, note: `进程 ${pid} 还在` };
}

export async function readSession(sessionPath: string): Promise<unknown> {
  const text = await readFile(sessionPath, 'utf8');
  const parsed: unknown = JSON.parse(text);
  return parsed;
}
