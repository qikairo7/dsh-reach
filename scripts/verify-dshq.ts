#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TMP_ROOT = join(ROOT, 'tmp');
const DSHQ_CLI = join(ROOT, 'node_modules', '@dshq', 'cli', 'dist', 'index.js');
const DSHQ_CLI_VERSION = '2.1.3';
const DSHQ_CORE_VERSION = '2.1.3';
const EXPECTED_NORMAL_SCORE = 99;
const EXPECTED_UNKNOWN_SCORE = 69;
const AUTH_SERVICE = 'connection.authentication';
const UNKNOWN_SERVICE = 'dsh-reach-unknown-service';

class GateError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'GateError';
    this.exitCode = Number.isInteger(exitCode) && exitCode > 0 ? exitCode : 1;
  }
}

interface DshqFinding {
  readonly ruleId: string;
  readonly severity: string;
  readonly evidenceStrength: string;
  readonly message: string;
  readonly target: string | undefined;
}

interface DshqReport {
  readonly schemaVersion: number;
  readonly runtime: string;
  readonly isolation: string;
  readonly score: number;
  readonly badge: string;
  readonly compatibility: string;
  readonly pluginName: string;
  readonly pluginVersion: string;
  readonly pluginPath: string;
  readonly serviceNames: ReadonlySet<string>;
  readonly findings: readonly DshqFinding[];
}

interface CapturedResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface GateOptions {
  readonly skipBuild: boolean;
  readonly tarball: string | undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function requireString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new GateError(`${label}.${key} 不是字符串`);
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new GateError(`${label}.${key} 不是有限数字`);
  return value;
}

function requireRecord(record: Record<string, unknown>, key: string, label: string): Record<string, unknown> {
  const value = record[key];
  if (!isRecord(value)) throw new GateError(`${label}.${key} 不是对象`);
  return value;
}

function requireArray(record: Record<string, unknown>, key: string, label: string): readonly unknown[] {
  const value = record[key];
  if (!isUnknownArray(value)) throw new GateError(`${label}.${key} 不是数组`);
  return value;
}

function parseFinding(value: unknown, index: number): DshqFinding {
  const label = `report.findings[${index}]`;
  if (!isRecord(value)) throw new GateError(`${label} 不是对象`);
  const target = value.target;
  if (target !== undefined && typeof target !== 'string') throw new GateError(`${label}.target 不是字符串`);
  return {
    ruleId: requireString(value, 'ruleId', label),
    severity: requireString(value, 'severity', label),
    evidenceStrength: requireString(value, 'evidenceStrength', label),
    message: requireString(value, 'message', label),
    target: typeof target === 'string' ? target : undefined,
  };
}

function parseReport(raw: string): DshqReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new GateError(`DSHQ doctor 输出不是合法 JSON：${messageOf(error)}`);
  }
  if (!isRecord(parsed)) throw new GateError('DSHQ doctor 报告不是对象');
  const plugin = requireRecord(parsed, 'plugin', 'report');
  const coverage = requireRecord(parsed, 'coverage', 'report');
  const graph = requireRecord(parsed, 'graph', 'report');
  const findingValues = requireArray(parsed, 'findings', 'report');
  const nodeValues = requireArray(graph, 'nodes', 'report.graph');
  const serviceNames = new Set<string>();
  for (const [index, nodeValue] of nodeValues.entries()) {
    const label = `report.graph.nodes[${index}]`;
    if (!isRecord(nodeValue)) throw new GateError(`${label} 不是对象`);
    const kind = requireString(nodeValue, 'kind', label);
    const name = requireString(nodeValue, 'name', label);
    if (kind === 'service') serviceNames.add(name);
  }
  return {
    schemaVersion: requireNumber(parsed, 'schemaVersion', 'report'),
    runtime: requireString(parsed, 'runtime', 'report'),
    isolation: requireString(parsed, 'isolation', 'report'),
    score: requireNumber(parsed, 'score', 'report'),
    badge: requireString(parsed, 'badge', 'report'),
    compatibility: requireString(coverage, 'compatibility', 'report.coverage'),
    pluginName: requireString(plugin, 'name', 'report.plugin'),
    pluginVersion: requireString(plugin, 'version', 'report.plugin'),
    pluginPath: requireString(plugin, 'path', 'report.plugin'),
    serviceNames,
    findings: findingValues.map((value, index) => parseFinding(value, index)),
  };
}

function createChildEnv(tempRoot: string): NodeJS.ProcessEnv {
  const home = join(tempRoot, 'home');
  const temp = join(tempRoot, 'temp');
  const directories = [
    home,
    temp,
    join(home, 'AppData', 'Roaming'),
    join(home, 'AppData', 'Local'),
    join(home, '.config'),
    join(home, '.cache'),
    join(home, '.local', 'share'),
    join(home, '.local', 'state'),
  ];
  for (const directory of directories) mkdirSync(directory, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    NO_UPDATE_NOTIFIER: '1',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  };
  for (const key of ['PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'WINDIR', 'OS']) {
    const value = process.env[key];
    if (value !== undefined && value !== '') env[key] = value;
  }
  return env;
}

function runInherited(command: string, args: readonly string[], env: NodeJS.ProcessEnv): number {
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: 'inherit', windowsHide: true });
  if (result.error !== undefined) throw new GateError(`${command} 启动失败：${result.error.message}`);
  if (result.signal !== null) throw new GateError(`${command} 被信号 ${result.signal} 中止`);
  if (result.status === null) throw new GateError(`${command} 未返回退出码`);
  return result.status;
}

function runCaptured(command: string, args: readonly string[], env: NodeJS.ProcessEnv): CapturedResult {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error !== undefined) throw new GateError(`${command} 启动失败：${result.error.message}`);
  if (result.signal !== null) throw new GateError(`${command} 被信号 ${result.signal} 中止`);
  if (result.status === null) throw new GateError(`${command} 未返回退出码`);
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  return { status: result.status, stdout, stderr };
}

function runPnpmInherited(args: readonly string[], env: NodeJS.ProcessEnv, npmExecPath: string): number {
  return runInherited(process.execPath, [npmExecPath, ...args], env);
}

function runPnpmCaptured(args: readonly string[], env: NodeJS.ProcessEnv, npmExecPath: string): CapturedResult {
  return runCaptured(process.execPath, [npmExecPath, ...args], env);
}

function readInstalledCliVersion(): string {
  const manifestPath = join(ROOT, 'node_modules', '@dshq', 'cli', 'package.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new GateError(`无法读取 @dshq/cli 版本：${messageOf(error)}`);
  }
  if (!isRecord(parsed)) throw new GateError('@dshq/cli package.json 格式无效');
  const version = requireString(parsed, 'version', '@dshq/cli package.json');
  if (version !== DSHQ_CLI_VERSION) throw new GateError(`@dshq/cli 版本为 ${version}，门禁要求 ${DSHQ_CLI_VERSION}`);
  return version;
}

function parseOptions(args: readonly string[]): GateOptions {
  let skipBuild = false;
  let tarball: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--skip-build') {
      if (skipBuild) throw new GateError('--skip-build 不能重复', 2);
      skipBuild = true;
      continue;
    }
    if (argument === '--tarball') {
      if (tarball !== undefined) throw new GateError('--tarball 不能重复', 2);
      const value = args[index + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new GateError('--tarball 需要 tarball 路径', 2);
      }
      tarball = resolve(value);
      index += 1;
      continue;
    }
    throw new GateError(`不支持参数：${argument}。用法：pnpm check:dshq [--skip-build] [--tarball <package.tgz>]`, 2);
  }
  return { skipBuild, tarball };
}

function existingTarball(path: string): string {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    throw new GateError(`无法读取 tarball ${path}：${messageOf(error)}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new GateError(`tarball 必须是普通文件：${path}`);
  return path;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function packActualPackage(tempRoot: string, env: NodeJS.ProcessEnv, npmExecPath: string): string {
  const packDir = join(tempRoot, 'pack');
  mkdirSync(packDir, { recursive: true });
  const result = runPnpmCaptured(['pack', '--config.ignore-scripts=true', '--pack-destination', packDir], env, npmExecPath);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    if (result.stdout.length > 0) process.stderr.write(result.stdout);
    throw new GateError(`pnpm pack 失败，退出码 ${result.status}`, result.status);
  }
  const tarballs = readdirSync(packDir).filter((name) => name.endsWith('.tgz'));
  if (tarballs.length !== 1) throw new GateError(`pnpm pack 应生成 1 个 tarball，实际生成 ${tarballs.length} 个`);
  const tarballName = tarballs[0];
  if (tarballName === undefined) throw new GateError('pnpm pack 未生成可读取的 tarball');
  return join(packDir, tarballName);
}

function extractTarball(tarball: string, tempRoot: string, env: NodeJS.ProcessEnv): string {
  const unpackedDir = join(tempRoot, 'unpacked');
  mkdirSync(unpackedDir, { recursive: true });
  const result = runCaptured('tar', ['-xzf', tarball, '-C', unpackedDir], env);
  if (result.status !== 0) {
    if (result.stdout.length > 0) process.stderr.write(result.stdout);
    if (result.stderr.length > 0) process.stderr.write(result.stderr);
    throw new GateError(`解包实际 tarball 失败，退出码 ${result.status}`, result.status);
  }
  const packageDir = join(unpackedDir, 'package');
  if (!existsSync(join(packageDir, 'package.json'))) throw new GateError('解包后的实际包缺少 package.json');
  return packageDir;
}

function runDoctor(packageDir: string, env: NodeJS.ProcessEnv): CapturedResult {
  if (!existsSync(DSHQ_CLI)) throw new GateError(`缺少 DSHQ CLI：${DSHQ_CLI}`);
  const result = runCaptured(
    process.execPath,
    [DSHQ_CLI, 'doctor', '--plugin', packageDir, '--runtime-mode', 'mock', '--allow-untested', '--isolation', 'best-effort', '--json'],
    env,
  );
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  return result;
}

function normalReportProblems(report: DshqReport, packageDir: string, status: number): string[] {
  const problems: string[] = [];
  if (status !== 0) problems.push(`doctor 退出码为 ${status}，预期 0`);
  if (report.schemaVersion !== 1) problems.push(`schemaVersion 为 ${report.schemaVersion}，预期 1`);
  if (resolve(report.pluginPath) !== resolve(packageDir)) problems.push(`doctor 检查路径为 ${report.pluginPath}，预期 ${packageDir}`);
  if (report.runtime !== 'mock') problems.push(`runtime 为 ${report.runtime}，预期 mock`);
  if (report.isolation !== 'best-effort') problems.push(`isolation 为 ${report.isolation}，预期 best-effort`);
  if (report.compatibility !== 'untested') problems.push(`compatibility 为 ${report.compatibility}，预期 untested`);
  if (report.score !== EXPECTED_NORMAL_SCORE) problems.push(`正常包 score 为 ${report.score}，预期 ${EXPECTED_NORMAL_SCORE}`);
  if (report.badge !== 'clean') problems.push(`正常包 badge 为 ${report.badge}，预期 clean`);
  if (!report.serviceNames.has(AUTH_SERVICE)) problems.push(`正常包图谱未包含服务 ${AUTH_SERVICE}`);
  const authMissing = report.findings.filter((finding) => finding.ruleId === 'graph/missing-service' && finding.target === AUTH_SERVICE);
  if (authMissing.length > 0) problems.push(`正常包仍报告 ${AUTH_SERVICE} 缺少服务`);
  const observedErrors = report.findings.filter((finding) => finding.severity === 'error' && finding.evidenceStrength === 'observed');
  if (observedErrors.length > 0) {
    const details = observedErrors
      .map((finding) => `${finding.ruleId}${finding.target === undefined ? '' : `:${finding.target}`}`)
      .join(', ');
    problems.push(`正常包存在 observed error：${details}`);
  }
  return problems;
}

function mutationReportProblems(report: DshqReport, status: number): string[] {
  const problems: string[] = [];
  if (status !== 1) problems.push(`doctor 退出码为 ${status}，预期 1`);
  if (report.runtime !== 'mock') problems.push(`变异包 runtime 为 ${report.runtime}，预期 mock`);
  if (report.isolation !== 'best-effort') problems.push(`变异包 isolation 为 ${report.isolation}，预期 best-effort`);
  if (report.compatibility !== 'untested') problems.push(`变异包 compatibility 为 ${report.compatibility}，预期 untested`);
  if (report.score !== EXPECTED_UNKNOWN_SCORE) problems.push(`未知服务变异 score 为 ${report.score}，预期 ${EXPECTED_UNKNOWN_SCORE}`);
  if (report.badge !== 'broken') problems.push(`未知服务变异 badge 为 ${report.badge}，预期 broken`);
  if (!report.serviceNames.has(UNKNOWN_SERVICE)) problems.push(`变异包图谱未包含服务 ${UNKNOWN_SERVICE}`);
  const detected = report.findings.some(
    (finding) =>
      finding.ruleId === 'graph/missing-service' &&
      finding.target === UNKNOWN_SERVICE &&
      finding.severity === 'error' &&
      finding.evidenceStrength === 'observed',
  );
  if (!detected) problems.push(`未知服务变异未命中 observed graph/missing-service（${UNKNOWN_SERVICE}）`);
  return problems;
}

function mutateUnknownService(packageDir: string): void {
  const entryFile = join(packageDir, 'dist', 'index.js');
  if (!existsSync(entryFile)) throw new GateError('打包产物缺少 dist/index.js，无法执行未知服务变异');
  const source = readFileSync(entryFile, 'utf8');
  const declaration = /const inject = \[([^\]]*)\];/u.exec(source);
  if (declaration === null) throw new GateError('打包产物 dist/index.js 中未找到 inject 数组，无法执行未知服务变异');
  const existing = declaration[1];
  if (existing === undefined) throw new GateError('打包产物 dist/index.js 中 inject 数组内容不可读');
  const trimmed = existing.trim();
  const base = trimmed.endsWith(',') ? trimmed.slice(0, -1).trimEnd() : trimmed;
  const literal = JSON.stringify(UNKNOWN_SERVICE);
  const replacement = `const inject = [${base.length === 0 ? literal : `${base}, ${literal}`}];`;
  const updated = `${source.slice(0, declaration.index)}${replacement}${source.slice(declaration.index + declaration[0].length)}`;
  writeFileSync(entryFile, updated, 'utf8');
}

function doctorFailure(result: CapturedResult, label: string): GateError {
  const detail = [result.stderr.trim(), result.stdout.trim()].filter((part) => part.length > 0).join('\n');
  const suffix = detail.length > 0 ? `：\n${detail}` : '';
  return new GateError(`${label} DSHQ doctor 退出码 ${result.status}${suffix}`, result.status);
}

function printSummary(
  normalReport: DshqReport,
  mutationReport: DshqReport,
  cliVersion: string,
  skipBuild: boolean,
  tarball: string,
  tarballSha256: string,
): void {
  console.log(`DSHQ 发布前门禁通过：${normalReport.pluginName}@${normalReport.pluginVersion}`);
  console.log(`- 构建：${skipBuild ? '复用已完成的 pnpm build' : '已执行 pnpm build'}`);
  console.log(`- 实际包：${tarball}`);
  console.log(`- 包哈希：sha256 ${tarballSha256}，检查前后一致`);
  console.log(`- 检查器：@dshq/cli ${cliVersion} 在临时解包副本上运行`);
  console.log(`- 项目补正：@dshq/core ${DSHQ_CORE_VERSION} 非上游原版，补丁仅将 ${AUTH_SERVICE} 加入 DSH_SERVICES`);
  console.log(
    `- 正常包：score=${normalReport.score} badge=${normalReport.badge} runtime=${normalReport.runtime} isolation=${normalReport.isolation} compatibility=${normalReport.compatibility}`,
  );
  console.log(
    `- 未知服务变异：${UNKNOWN_SERVICE} -> score=${mutationReport.score} badge=${mutationReport.badge}，命中 graph/missing-service`,
  );
  console.log('- 限制：mock + best-effort 不代表真实 DSH 兼容性，compatibility 仍为 untested');
}

function main(): void {
  const options = parseOptions(process.argv.slice(2));
  const reusingTarball = options.tarball !== undefined;
  const skipBuild = reusingTarball || options.skipBuild;
  const npmExecPath = process.env.npm_execpath;
  if (!reusingTarball && (npmExecPath === undefined || npmExecPath === '')) {
    throw new GateError('未找到 npm_execpath，请通过 pnpm check:dshq 运行');
  }
  mkdirSync(TMP_ROOT, { recursive: true });
  const tempRoot = mkdtempSync(join(TMP_ROOT, 'dshq-gate-'));
  try {
    const env = createChildEnv(tempRoot);
    const cliVersion = readInstalledCliVersion();
    if (!reusingTarball && !skipBuild) {
      assert(npmExecPath !== undefined);
      const buildStatus = runPnpmInherited(['build'], env, npmExecPath);
      if (buildStatus !== 0) throw new GateError(`pnpm build 失败，退出码 ${buildStatus}`, buildStatus);
    }
    let tarball: string;
    if (options.tarball === undefined) {
      assert(npmExecPath !== undefined);
      tarball = packActualPackage(tempRoot, env, npmExecPath);
    } else {
      tarball = existingTarball(options.tarball);
    }
    const tarballSha256 = sha256(tarball);
    const packageDir = extractTarball(tarball, tempRoot, env);
    const normalRun = runDoctor(packageDir, env);
    if (normalRun.status > 1) throw doctorFailure(normalRun, '正常包');
    const normalReport = parseReport(normalRun.stdout);
    const normalProblems = normalReportProblems(normalReport, packageDir, normalRun.status);
    if (normalProblems.length > 0) {
      throw new GateError(`正常包 DSHQ 检查失败：\n- ${normalProblems.join('\n- ')}`);
    }
    mutateUnknownService(packageDir);
    const mutationRun = runDoctor(packageDir, env);
    if (mutationRun.status > 1) throw doctorFailure(mutationRun, '未知服务变异');
    const mutationReport = parseReport(mutationRun.stdout);
    const mutationProblems = mutationReportProblems(mutationReport, mutationRun.status);
    if (mutationProblems.length > 0) {
      throw new GateError(`未知服务变异 DSHQ 检查失败：\n- ${mutationProblems.join('\n- ')}`);
    }
    const finalSha256 = sha256(tarball);
    if (finalSha256 !== tarballSha256) throw new GateError(`检查过程中 tarball 被修改：${tarballSha256} -> ${finalSha256}`);
    printSummary(normalReport, mutationReport, cliVersion, skipBuild, tarball, tarballSha256);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (error) {
    if (error instanceof GateError) {
      console.error(`DSHQ 门禁失败：${error.message}`);
      process.exitCode = error.exitCode;
    } else {
      console.error(`DSHQ 门禁失败：${messageOf(error)}`);
      process.exitCode = 1;
    }
  }
}
