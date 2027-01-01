import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WINDOWS_JOB_WRAPPER_FAILURE_EXIT_CODE = 125;

const WRAPPER_SOURCE = fileURLToPath(new URL('./windows-job-wrapper.cs', import.meta.url));
const COMPILER_CANDIDATES = [
  ['Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'],
  ['Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'],
] as const;
const managedChildren = new WeakSet<ChildProcess>();
let compiledExecutable: string | undefined;
let buildDirectory: string | undefined;
let cleanupRegistered = false;

function privateBuildDirectory(directory: string): boolean {
  if (!isAbsolute(directory)) return false;
  try {
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || !basename(directory).startsWith('dsh-reach-job-wrapper-')) return false;
    const tempRoot = realpathSync.native(tmpdir());
    const actual = realpathSync.native(directory);
    return dirname(actual) === tempRoot && basename(actual) === basename(directory);
  } catch {
    return false;
  }
}
function cleanupFailureMessage(directory: string): string {
  return `Windows Job 包装器临时目录清理失败：${basename(directory)}；目录位于系统临时目录，未改用裸 PID 终止`;
}

function cleanupBuildDirectory(): void {
  const directory = buildDirectory;
  if (directory === undefined) return;
  if (!existsSync(directory)) {
    buildDirectory = undefined;
    return;
  }
  if (!privateBuildDirectory(directory)) {
    console.error(`Windows Job 包装器临时目录清理跳过：${basename(directory)} 已变化，未删除无关路径`);
    buildDirectory = undefined;
    return;
  }
  try {
    rmSync(directory, { recursive: true, force: false, maxRetries: 8, retryDelay: 50 });
    if (existsSync(directory)) console.error(cleanupFailureMessage(directory));
    else buildDirectory = undefined;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      buildDirectory = undefined;
      return;
    }
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? `（${error.code}）` : '';
    console.error(`${cleanupFailureMessage(directory)}${code}`);
  }
}

function systemCompiler(): string {
  const systemRoot = process.env.SystemRoot ?? process.env.windir;
  if (!systemRoot || !/^[A-Za-z]:[\\/]/u.test(systemRoot)) {
    throw new Error('Windows Job 包装器编译失败：SystemRoot 无效，拒绝改用未受控执行路径');
  }
  for (const parts of COMPILER_CANDIDATES) {
    const candidate = join(systemRoot, ...parts);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  throw new Error('Windows Job 包装器编译失败：找不到系统自带的 .NET Framework csc.exe，拒绝改用未受控执行路径');
}

function compilerFailure(output: string, directory: string): string {
  const sanitized = output.replaceAll(directory, '<private-temp>').replaceAll(WRAPPER_SOURCE, 'scripts/windows-job-wrapper.cs').trim();
  return sanitized === '' ? '编译器没有输出诊断信息' : sanitized.slice(-2000);
}

export function windowsJobWrapperExecutable(): string {
  if (process.platform !== 'win32') throw new Error('Windows Job 包装器只能在 win32 上运行');
  if (compiledExecutable !== undefined && existsSync(compiledExecutable)) return compiledExecutable;
  if (!existsSync(WRAPPER_SOURCE)) throw new Error('Windows Job 包装器源码缺失：scripts/windows-job-wrapper.cs');
  const compiler = systemCompiler();
  const directory = mkdtempSync(join(tmpdir(), 'dsh-reach-job-wrapper-'), { encoding: 'utf8' });
  buildDirectory = directory;
  if (!cleanupRegistered) {
    cleanupRegistered = true;
    process.once('exit', cleanupBuildDirectory);
  }
  const executable = join(directory, 'job-wrapper.exe');
  const result = spawnSync(
    compiler,
    ['/nologo', '/target:exe', '/optimize+', '/platform:anycpu', '/utf8output', `/out:${executable}`, WRAPPER_SOURCE],
    {
      cwd: directory,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (result.error !== undefined || result.status !== 0 || !existsSync(executable)) {
    cleanupBuildDirectory();
    const status = result.status === null ? `signal ${result.signal ?? 'unknown'}` : `exit ${result.status}`;
    const output = [result.error?.message ?? '', result.stdout ?? '', result.stderr ?? ''].filter(Boolean).join('\n');
    throw new Error(`Windows Job 包装器编译失败（${status}）：${compilerFailure(output, directory)}`);
  }
  compiledExecutable = executable;
  return executable;
}

export function isManagedWindowsChild(child: ChildProcess): boolean {
  return managedChildren.has(child);
}

export function spawnManagedProcess(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  if (process.platform !== 'win32') return spawn(command, args, options);
  if (options.shell) throw new Error('Windows Job 包装器不接受 shell 模式，请显式传入可执行文件与参数');
  if (options.detached) throw new Error('Windows Job 包装器只管理随父进程等待的短生命周期进程，不接受 detached 模式');
  if (options.windowsVerbatimArguments) throw new Error('Windows Job 包装器不接受 windowsVerbatimArguments');
  if (Array.isArray(options.stdio) && options.stdio.includes('ipc')) {
    throw new Error('Windows Job 包装器不代理 Node IPC 通道');
  }
  const wrapper = windowsJobWrapperExecutable();
  const child = spawn(wrapper, [command, ...args], options);
  managedChildren.add(child);
  return child;
}

export function terminateManagedWindowsChild(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform !== 'win32') throw new Error('Windows Job 包装器取消只适用于 win32');
  if (!managedChildren.has(child)) throw new Error('Windows 进程未由 Job 包装器托管，拒绝改用 PID 或 taskkill 降级终止');
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  let killed = false;
  try {
    killed = child.kill(signal);
  } catch (error) {
    throw new Error(`Windows Job 包装器终止失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!killed && child.exitCode === null && child.signalCode === null) {
    throw new Error('Windows Job 包装器终止失败，未执行无保护的 PID 终止');
  }
}
