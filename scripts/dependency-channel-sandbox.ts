import type { ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { NPM_REGISTRY } from './dependency-channel-policy.ts';
import { terminateProcess } from './dev-runtime.ts';
import { spawnManagedProcess } from './windows-job-process.ts';

const OUTPUT_LIMIT = 4 * 1024 * 1024;
const ALLOWED_ENV_KEYS = new Set([
  'path',
  'pathext',
  'systemdrive',
  'systemroot',
  'windir',
  'comspec',
  'os',
  'processor_architecture',
  'processor_identifier',
  'processor_level',
  'processor_revision',
  'number_of_processors',
  'lang',
  'lc_all',
  'lc_ctype',
  'term',
]);

export interface CommandResult {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly timedOut: boolean;
}

export interface Isolation {
  readonly root: string;
  readonly candidate: string;
  readonly home: string;
  readonly temp: string;
  readonly npmCache: string;
  readonly store: string;
  readonly state: string;
  readonly pnpmHome: string;
  readonly corepackHome: string;
  readonly userNpmrc: string;
  readonly globalNpmrc: string;
  readonly gitConfig: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface NpmExecutable {
  readonly command: string;
  readonly prefix: string[];
}

export interface CommandOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function clipped(text: string, limit = 600): string {
  return text.replace(/\s+/gu, ' ').trim().slice(-limit);
}

export function resultDetail(result: CommandResult): string {
  return clipped(result.err || result.out);
}

export function runProcess(command: string, args: readonly string[], options: CommandOptions): Promise<CommandResult> {
  return new Promise((settle) => {
    let child: ChildProcess;
    try {
      child = spawnManagedProcess(command, [...args], {
        cwd: options.cwd,
        env: options.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      settle({ code: -1, out: '', err: errorMessage(error), timedOut: false });
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    let timedOut = false;
    const append = (current: string, chunk: string) => {
      const next = current + chunk;
      return next.length > OUTPUT_LIMIT ? next.slice(-OUTPUT_LIMIT) : next;
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        terminateProcess(child, 'SIGKILL', true);
      } catch (error) {
        err = append(err, `\n${errorMessage(error)}`);
      }
    }, options.timeoutMs);
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle({ code, out, err, timedOut });
    };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      out = append(out, chunk);
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      err = append(err, chunk);
    });
    child.once('error', (error) => {
      err = append(err, errorMessage(error));
      finish(-1);
    });
    child.once('close', (code) => finish(code ?? -1));
  });
}

function buildIsolatedEnvironment(isolation: Omit<Isolation, 'env'>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && ALLOWED_ENV_KEYS.has(key.toLowerCase())) env[key] = value;
  }
  const assignments: Record<string, string> = {
    HOME: isolation.home,
    USERPROFILE: isolation.home,
    APPDATA: join(isolation.home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(isolation.home, 'AppData', 'Local'),
    TEMP: isolation.temp,
    TMP: isolation.temp,
    XDG_CONFIG_HOME: join(isolation.home, '.config'),
    XDG_CACHE_HOME: join(isolation.home, '.cache'),
    XDG_DATA_HOME: join(isolation.home, '.local', 'share'),
    XDG_STATE_HOME: join(isolation.home, '.local', 'state'),
    PNPM_HOME: isolation.pnpmHome,
    COREPACK_HOME: isolation.corepackHome,
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    COREPACK_NPM_REGISTRY: NPM_REGISTRY,
    CI: 'true',
    NO_COLOR: '1',
    E2E_TELEMETRY_DISABLED: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: isolation.gitConfig,
    GIT_TERMINAL_PROMPT: '0',
    npm_config_userconfig: isolation.userNpmrc,
    npm_config_globalconfig: isolation.globalNpmrc,
    npm_config_cache: isolation.npmCache,
    npm_config_registry: NPM_REGISTRY,
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  };
  for (const [key, value] of Object.entries(assignments)) env[key] = value;
  return env;
}

export function createIsolation(sourceRoot: string): Isolation {
  const parent = resolve(process.env.RUNNER_TEMP?.trim() || tmpdir());
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'dsh-reach-dependency-channels-'));
  const fromSource = relative(sourceRoot, root);
  if (fromSource === '' || (!fromSource.startsWith('..') && !isAbsolute(fromSource))) {
    rmSync(root, { recursive: true, force: true });
    throw new Error('隔离目录不能位于源仓库内');
  }
  try {
    const base: Omit<Isolation, 'env'> = {
      root,
      candidate: join(root, 'repo'),
      home: join(root, 'home'),
      temp: join(root, 'temp'),
      npmCache: join(root, 'npm-cache'),
      store: join(root, 'pnpm-store'),
      state: join(root, 'pnpm-state'),
      pnpmHome: join(root, 'pnpm-home'),
      corepackHome: join(root, 'corepack'),
      userNpmrc: join(root, 'user.npmrc'),
      globalNpmrc: join(root, 'global.npmrc'),
      gitConfig: join(root, 'gitconfig'),
    };
    for (const directory of [
      base.home,
      base.temp,
      base.npmCache,
      base.store,
      base.state,
      base.pnpmHome,
      base.corepackHome,
      join(base.home, 'AppData', 'Roaming'),
      join(base.home, 'AppData', 'Local'),
    ]) {
      mkdirSync(directory, { recursive: true });
    }
    for (const file of [base.userNpmrc, base.globalNpmrc, base.gitConfig]) writeFileSync(file, '', 'utf8');
    return { ...base, env: buildIsolatedEnvironment(base) };
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    throw error;
  }
}

export function resolveNpmExecutable(env: NodeJS.ProcessEnv): NpmExecutable {
  const configured = env.npm_execpath?.trim();
  const candidates: string[] = [];
  if (configured !== undefined && /\.[cm]?js$/u.test(configured) && existsSync(configured)) candidates.push(configured);
  candidates.push(join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  candidates.push(resolve(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  candidates.push(resolve(dirname(process.execPath), '..', 'libexec', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  const entry = candidates.find((candidate) => existsSync(candidate));
  if (entry !== undefined) return { command: process.execPath, prefix: [entry] };
  if (process.platform === 'win32') throw new Error('找不到 npm CLI 入口');
  return { command: 'npm', prefix: [] };
}

export async function copyRepository(root: string, candidate: string, env: NodeJS.ProcessEnv, timeoutMs = 30_000): Promise<void> {
  const listing = await runProcess('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    env,
    timeoutMs,
  });
  if (listing.code !== 0 || listing.timedOut) {
    throw new Error(`无法枚举隔离副本文件（退出码 ${listing.code}）：${resultDetail(listing)}`);
  }
  const realRoot = realpathSync.native(root);
  mkdirSync(candidate, { recursive: true });
  for (const entry of listing.out.split('\0')) {
    if (entry === '') continue;
    const source = resolve(root, entry);
    const candidatePath = resolve(candidate, entry);
    const localPath = relative(root, source);
    const localTarget = relative(candidate, candidatePath);
    if (isAbsolute(localPath) || localPath.startsWith('..') || isAbsolute(localTarget) || localTarget.startsWith('..')) {
      throw new Error(`拒绝复制仓库外路径：${entry}`);
    }
    if (!existsSync(source)) continue;
    const realSource = realpathSync.native(source);
    const external = relative(realRoot, realSource);
    if (external.startsWith('..') || isAbsolute(external)) throw new Error(`拒绝复制指向仓库外的符号链接：${entry}`);
    if (!statSync(realSource).isFile()) continue;
    mkdirSync(dirname(candidatePath), { recursive: true });
    copyFileSync(realSource, candidatePath);
  }
}
