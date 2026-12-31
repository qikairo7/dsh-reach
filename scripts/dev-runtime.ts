import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsKillProcessTree } from './windows-process-tree.ts';
import { processGroupAlive, watchPosixProcessGroup } from './posix-process-group.ts';

export interface NodeRuntime {
  command: string;
  directory: string;
  version: string;
}

export interface PnpmExecutable {
  command: string;
  prefix: string[];
}

const NODE_NAME = process.platform === 'win32' ? 'node.exe' : 'node';
const NODE_RUNTIMES = new Map<string, NodeRuntime>();
const SHIM_EXTENSIONS = /\.(?:exe|cmd|bat|ps1)$/u;

export function normalizeNodeVersion(value: string): string {
  const match = /^(?:v)?(\d+\.\d+\.\d+)$/u.exec(value.trim());
  if (!match?.[1]) throw new Error('Expected exact Node.js version, found: ' + value.trim());
  return match[1];
}

export function requiredNodeVersion(cwd = process.cwd()): string {
  const file = join(cwd, '.node-version');
  if (!existsSync(file)) throw new Error('Missing .node-version.');
  const source = readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/u).filter((line) => line.trim() !== '');
  if (lines.length !== 1) throw new Error('Expected one exact version in .node-version.');
  return normalizeNodeVersion(lines[0] ?? '');
}

function probe(command: string): string | undefined {
  try {
    const value = execFileSync(command, ['--version'], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return normalizeNodeVersion(value);
  } catch {
    return undefined;
  }
}

function runtimeAt(command: string, required: string): NodeRuntime | undefined {
  if (!existsSync(command)) return undefined;
  try {
    if (!statSync(command).isFile()) return undefined;
  } catch {
    return undefined;
  }
  if (probe(command) !== required) return undefined;
  return { command: resolve(command), directory: dirname(resolve(command)), version: required };
}

function pathDirectories(env: NodeJS.ProcessEnv): string[] {
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  return (env[key] ?? '').split(delimiter).filter((entry) => entry !== '');
}

function candidateCommands(required: string, env: NodeJS.ProcessEnv): string[] {
  const home = homedir();
  const local = env.LOCALAPPDATA ?? env.XDG_DATA_HOME ?? join(home, '.local', 'share');
  const roaming = env.APPDATA ?? join(home, '.config');
  const versions = [required, 'v' + required];
  const commands: string[] = [];
  commands.push(process.execPath);
  for (const version of versions) {
    commands.push(
      join(home, '.codex', 'runtimes', 'node', version, NODE_NAME),
      join(home, '.nvm', 'versions', 'node', version, 'bin', NODE_NAME),
      join(home, '.fnm', 'node-versions', version, 'installation', 'bin', NODE_NAME),
      join(home, '.volta', 'tools', 'image', 'node', version, 'bin', NODE_NAME),
      join(home, '.asdf', 'installs', 'nodejs', version, 'bin', NODE_NAME),
      join(home, '.local', 'share', 'mise', 'installs', 'node', version, 'bin', NODE_NAME),
      join(home, '.local', 'share', 'fnm', 'node-versions', version, 'installation', 'bin', NODE_NAME),
      join(local, 'nvm', version, NODE_NAME),
      join(roaming, 'nvm', version, NODE_NAME),
      join(local, 'fnm', 'node-versions', version, 'installation', NODE_NAME),
      join(roaming, 'fnm', 'node-versions', version, 'installation', NODE_NAME),
    );
    if (env.NVM_HOME) commands.push(join(env.NVM_HOME, version, NODE_NAME));
    if (env.NVM_SYMLINK) commands.push(join(env.NVM_SYMLINK, NODE_NAME));
  }
  if (process.platform === 'win32') {
    commands.push(
      join(env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', NODE_NAME),
      join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'nodejs', NODE_NAME),
    );
  } else {
    commands.push('/usr/local/bin/node', '/usr/bin/node', '/opt/homebrew/bin/node');
  }
  for (const directory of pathDirectories(env)) commands.push(join(directory, NODE_NAME), join(directory, 'node'));
  return [...new Set(commands)];
}

export function findNodeRuntime(required: string, env = process.env): NodeRuntime | undefined {
  const explicit = env.DSH_NODE_BIN?.trim();
  if (explicit) {
    const runtime = runtimeAt(resolve(explicit), required);
    if (!runtime) throw new Error('DSH_NODE_BIN is not Node.js ' + required + '.');
    return runtime;
  }
  const seen = new Set<string>();
  for (const command of candidateCommands(required, env)) {
    let key = command;
    try {
      key = realpathSync.native(command);
    } catch {
      key = resolve(command);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const runtime = runtimeAt(command, required);
    if (runtime) return { ...runtime, command: key, directory: dirname(key) };
  }
  return undefined;
}

export function selectNodeRuntime(cwd = process.cwd(), env = process.env): NodeRuntime {
  const required = requiredNodeVersion(cwd);
  const key = JSON.stringify([required, env.DSH_NODE_BIN ?? '', process.platform, env.PATH ?? '', env.Path ?? '']);
  const cached = NODE_RUNTIMES.get(key);
  let runtime = cached;
  if (!runtime || !existsSync(runtime.command) || probe(runtime.command) !== required) {
    NODE_RUNTIMES.delete(key);
    runtime = findNodeRuntime(required, env);
    if (runtime) NODE_RUNTIMES.set(key, runtime);
  }
  if (!runtime) throw new Error('No installed Node.js ' + required + ' found; expected ' + required + '.');
  return runtime;
}

export function runtimeEnvironment(runtime: NodeRuntime, base = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  env[key] = runtime.directory + delimiter + (env[key] ?? '');
  return env;
}

export function terminateProcess(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM', force = false): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    const rootAlive = child.exitCode === null && child.signalCode === null;
    try {
      windowsKillProcessTree(pid, rootAlive);
    } catch {
      if (rootAlive) {
        const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          timeout: 10_000,
          windowsHide: true,
        });
        if (result.error || result.status !== 0) child.kill();
      }
    }
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    if (!force) return;
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    }
  }
  try {
    process.kill(-pid, signal);
  } catch {
    child.kill(signal);
  }
}

function terminateRuntimeChild(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    terminateProcess(child, signal, true);
    return;
  }
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH' && child.exitCode === null && child.signalCode === null) child.kill(signal);
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  }
}

function packageEntry(shim: string, name: string): string | undefined {
  const directory = dirname(shim);
  const entries = [
    join(directory, 'node_modules', 'corepack', 'dist', name + '.js'),
    join(directory, 'node_modules', name, 'bin', name + '.mjs'),
    join(directory, 'node_modules', name, 'bin', name + '.cjs'),
  ];
  for (const entry of entries) {
    try {
      if (statSync(entry).isFile()) return entry;
    } catch {
      continue;
    }
  }
  return shimScriptEntry(shim);
}

function shimScriptEntry(shim: string): string | undefined {
  let source: string;
  try {
    if (!statSync(shim).isFile()) return undefined;
    source = readFileSync(shim, 'utf8').slice(0, 64 * 1024);
  } catch {
    return undefined;
  }
  const candidates: string[] = [];
  if (/^#!.*\bnode\b/mu.test(source) && extname(shim) !== '') return resolve(shim);
  for (const match of source.matchAll(/"([^"]*%~dp0[^"]*)"/giu)) {
    const value = match[1] ?? '';
    if (/node\.exe$/iu.test(value)) continue;
    const relativePart = value.replace(/^%~dp0[\\/]?/iu, '');
    candidates.push(resolve(dirname(shim), relativePart));
  }
  for (const match of source.matchAll(/\$basedir[\\/]([^"\s]+)/giu)) {
    candidates.push(resolve(dirname(shim), match[1] ?? ''));
  }
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function resolvePnpmExecutable(runtime: NodeRuntime, env: NodeJS.ProcessEnv = process.env): PnpmExecutable {
  const configured = env.PNPM_BIN?.trim();
  if (configured) {
    const extension = extname(configured).toLowerCase();
    if (extension === '.exe') return { command: configured, prefix: [] };
    if (extension === '.cmd' || extension === '.bat' || extension === '.ps1' || process.platform === 'win32') {
      const entry = packageEntry(configured, 'pnpm');
      if (entry) return { command: runtime.command, prefix: [entry] };
      throw new Error('Unable to resolve pnpm JavaScript entry; refusing to invoke a cmd shim.');
    }
    return { command: configured, prefix: [] };
  }
  const names = process.platform === 'win32' ? ['pnpm.exe', 'pnpm.cmd', 'pnpm.ps1', 'pnpm'] : ['pnpm'];
  let found = false;
  for (const directory of pathDirectories(env)) {
    for (const name of names) {
      const shim = join(directory, name);
      let info;
      try {
        info = statSync(shim);
      } catch {
        continue;
      }
      if (!info.isFile()) continue;
      found = true;
      if (extname(shim).toLowerCase() === '.exe') return { command: shim, prefix: [] };
      const entry = packageEntry(shim, 'pnpm');
      if (entry) return { command: runtime.command, prefix: [entry] };
      if (process.platform !== 'win32') return { command: shim, prefix: [] };
    }
  }
  if (found) throw new Error('Unable to resolve pnpm JavaScript entry; refusing to invoke a cmd shim.');
  throw new Error('pnpm is unavailable on PATH.');
}

function commandFor(executable: string, args: string[], env: NodeJS.ProcessEnv, runtime: NodeRuntime) {
  const name = basename(executable).toLowerCase().replace(SHIM_EXTENSIONS, '');
  if (name === 'node') return { command: runtime.command, args };
  if (executable.includes('/') || executable.includes(sep)) {
    const extension = extname(executable).toLowerCase();
    if (extension === '.js' || extension === '.mjs' || extension === '.cjs')
      return { command: runtime.command, args: [executable, ...args] };
    if (name === 'pnpm') {
      if (extension === '.exe') return { command: executable, args };
      const entry = packageEntry(executable, 'pnpm');
      if (entry) return { command: runtime.command, args: [entry, ...args] };
      if (process.platform !== 'win32') return { command: executable, args };
      throw new Error('Unable to resolve JavaScript entry for ' + executable + '; refusing to invoke a cmd shim.');
    }
    if (process.platform === 'win32' && (extension === '.cmd' || extension === '.bat' || extension === '.ps1')) {
      const entry = shimScriptEntry(executable);
      if (entry) return { command: runtime.command, args: [entry, ...args] };
      throw new Error('Unable to resolve JavaScript entry for ' + executable + '; refusing to invoke a cmd shim.');
    }
    return { command: executable, args };
  }
  if (name === 'pnpm') {
    const pnpm = resolvePnpmExecutable(runtime, env);
    return { command: pnpm.command, args: [...pnpm.prefix, ...args] };
  }
  const names =
    process.platform === 'win32'
      ? extname(executable) === ''
        ? [executable + '.exe', executable + '.cmd', executable + '.bat']
        : [executable]
      : [executable];
  const directories =
    process.platform === 'win32' ? [join(process.cwd(), 'node_modules', '.bin'), ...pathDirectories(env)] : pathDirectories(env);
  for (const directory of directories) {
    for (const candidate of names) {
      const full = join(directory, candidate);
      let info;
      try {
        info = statSync(full);
      } catch {
        continue;
      }
      if (!info.isFile()) continue;
      const base = basename(full).toLowerCase().replace(SHIM_EXTENSIONS, '');
      const entry = packageEntry(full, base);
      if (entry) return { command: runtime.command, args: [entry, ...args] };
      const extension = extname(full).toLowerCase();
      if (process.platform === 'win32' && (extension === '.cmd' || extension === '.bat' || extension === '.ps1')) {
        const scriptEntry = shimScriptEntry(full);
        if (scriptEntry) return { command: runtime.command, args: [scriptEntry, ...args] };
        throw new Error('Unable to resolve JavaScript entry for ' + full + '; refusing to invoke a cmd shim.');
      }
      return { command: full, args };
    }
  }
  return { command: executable, args };
}

async function runProjectCommand(args: string[]): Promise<void> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log('Usage: node scripts/dev-runtime.ts <command> [args...]');
    if (args.length === 0) process.exitCode = 1;
    return;
  }
  const runtime = selectNodeRuntime(process.cwd());
  const env = runtimeEnvironment(runtime);
  const resolved = commandFor(args[0] ?? '', args.slice(1), env, runtime);
  const child = spawn(resolved.command, resolved.args, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let requestedSignal: NodeJS.Signals | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  let hardTimer: NodeJS.Timeout | undefined;
  const stop = (received: NodeJS.Signals) => {
    if (requestedSignal !== undefined) return;
    requestedSignal = received;
    terminateRuntimeChild(child, received);
    if (process.platform !== 'win32') {
      killTimer = setTimeout(() => {
        killTimer = undefined;
        if (!processGroupAlive(child)) return;
        terminateRuntimeChild(child, 'SIGKILL');
        hardTimer = setTimeout(() => {
          terminateRuntimeChild(child, 'SIGKILL');
          process.exitCode = requestedSignal === 'SIGINT' ? 130 : 143;
          process.exit(process.exitCode);
        }, 5_000);
      }, 3_000);
    }
  };
  const onInterrupt = () => stop('SIGINT');
  const onTerminate = () => stop('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  await new Promise<void>((settle) => {
    let ended = false;
    let childExited = child.exitCode !== null || child.signalCode !== null;
    let childClosed = false;
    const finish = (code: number | null, error?: Error) => {
      if (ended) return;
      ended = true;
      groupWatcher.stop();
      for (const timer of [killTimer, hardTimer]) if (timer !== undefined) clearTimeout(timer);
      killTimer = undefined;
      hardTimer = undefined;
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      if (error) console.error(error.message);
      if (requestedSignal) process.exitCode = requestedSignal === 'SIGINT' ? 130 : 143;
      else process.exitCode = code ?? 1;
      settle();
    };
    const groupWatcher = watchPosixProcessGroup(child, () => {
      if (childExited && childClosed) finish(child.exitCode);
    });
    child.once('exit', () => {
      childExited = true;
      if (childClosed && !processGroupAlive(child)) finish(child.exitCode);
    });
    child.once('error', (error) => finish(1, error));
    child.once('close', (code) => {
      childClosed = true;
      if (process.platform === 'win32' || (childExited && !processGroupAlive(child))) finish(code);
    });
  });
}

function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync.native(resolve(entry)) === realpathSync.native(fileURLToPath(metaUrl));
  } catch {
    return resolve(entry) === fileURLToPath(metaUrl);
  }
}

if (isMainModule(import.meta.url)) await runProjectCommand(process.argv.slice(2));
