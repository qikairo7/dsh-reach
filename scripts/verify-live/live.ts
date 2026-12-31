import { spawn } from 'node:child_process';
import { constants, copyFile, lstat, mkdir, mkdtemp, open, readFile, writeFile } from 'node:fs/promises';
import { basename, delimiter, isAbsolute, join, relative, resolve } from 'node:path';

import { buildAndPack, stopHeldChild, waitForAddress } from './build.ts';
import { claimPaths } from './layout.ts';
import type { VerifyOptions } from './options.ts';
import { ROOT } from './root.ts';
import {
  TAIL_LINES,
  assertOwnedArtifactPath,
  claimOf,
  envFor,
  errorCode,
  errorMessage,
  evidenceLine,
  exists,
  finish,
  packageNameOf,
  prepareDshHost,
  processStartedAt,
  pruneArtifactRoot,
  readPluginCandidate,
  redact,
  removeQuietly,
  resolveDsh,
  resolvePnpm,
  runCapture,
  runLogged,
  stopProcess,
  tailLines,
  type Verdict,
} from './shared.ts';

const INSTALL_TIMEOUT_MS = 600_000;
const ADDRESS_IN_USE = /EADDRINUSE|address already in use/iu;
const NETWORK_HINTS = /ERR_PNPM_FETCH|ERR_PNPM_META_FETCH|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT/iu;
const SEARCH_PROVIDER_KEY_ENV: Readonly<Record<string, readonly string[]>> = Object.freeze({
  anysearch: ['ANYSEARCH_API_KEY'],
  tavily: ['TAVILY_API_KEY'],
  exa: ['EXA_API_KEY'],
  keenable: ['KEENABLE_API_KEY'],
  firecrawl: ['FIRECRAWL_API_KEY'],
  crawl4ai: ['CRAWL4AI_API_KEY'],
  tinyfish: ['TINYFISH_API_KEY'],
  zhihu: ['ZHIHU_API_KEY'],
});
async function assertNoSymlinkPath(target: string, base: string): Promise<void> {
  const baseInfo = await lstat(resolve(base)).catch(() => undefined);
  if (baseInfo !== undefined && baseInfo.isSymbolicLink()) throw new Error(`受控根目录不能是符号链接或 junction：${base}`);
  const rel = relative(resolve(base), resolve(target));
  let current = resolve(base);
  const parts = rel.split(/[\\/]+/u).filter(Boolean);
  for (const part of parts) {
    current = join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (info === undefined) throw new Error(`--model-patch 文件不存在：${current}；修法：先由 e2e-live 写入 patch 再启动`);
    if (info.isSymbolicLink()) throw new Error(`路径包含符号链接或 junction，拒绝解析：${current}`);
  }
}

async function resolveModelPatchPath(raw: string | undefined, run: string, repoE2e: string): Promise<string | undefined> {
  if (raw === undefined) return undefined;
  const target = resolve(raw);
  if (!/\.ya?ml$/iu.test(basename(target))) throw new Error('--model-patch 仅接受 .yml 或 .yaml 文件');
  const candidates = [resolve(run), resolve(repoE2e)];
  let matchedBase: string | undefined;
  for (const base of candidates) {
    const rel = relative(base, target);
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) {
      matchedBase = base;
      break;
    }
  }
  if (matchedBase === undefined) {
    throw new Error('--model-patch 必须位于本次隔离运行目录或仓库 .e2e 目录内；修法：将 patch 文件放入 .e2e/live-host-p<slot>/ 下');
  }
  await assertNoSymlinkPath(target, matchedBase);
  return target;
}

function forwardedCredentialEnv(base: NodeJS.ProcessEnv, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowedKeys = new Set<string>(['MAGPIE_API_KEY', ...Object.values(SEARCH_PROVIDER_KEY_ENV).flat()]);
  const declared = (env.DSH_E2E_FORWARD_KEYS ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter((key) => allowedKeys.has(key));
  for (const key of declared) {
    const value = env[key]?.trim();
    if (value) base[key] = value;
  }
  return base;
}

interface LiveFailureContext {
  run?: string;
  logPath?: string;
  port?: number;
}

async function liveFailure(
  artifact: string,
  message: string,
  verdict: Verdict,
  { run, logPath, port }: LiveFailureContext = {},
): Promise<void> {
  const tail = logPath === undefined ? '' : await readFile(logPath, 'utf8').catch(() => '');
  if (run !== undefined) await removeQuietly(run).catch(() => {});
  await removeQuietly(artifact).catch(() => {});
  await pruneArtifactRoot();
  const details = [`原因：${message}`];
  if (port !== undefined) details.push(`端口：${port}`);
  if (tail !== '') details.push(`日志尾部（${TAIL_LINES} 行）：\n${redact(tailLines(tail, TAIL_LINES))}`);
  finish(verdict, details);
}

async function e2eInstallEnv(env: NodeJS.ProcessEnv, run: string, manifest: unknown) {
  if (process.platform !== 'win32' || !env.PATH || run.includes(delimiter)) return env;
  if (!manifest || typeof manifest !== 'object' || !('packageManager' in manifest) || typeof manifest.packageManager !== 'string')
    return env;
  const version = /^pnpm@(\d+\.\d+\.\d+)$/u.exec(manifest.packageManager)?.[1];
  if (!version) return env;
  const { LOCALAPPDATA, COREPACK_HOME, XDG_CACHE_HOME } = process.env;
  const cacheHome =
    COREPACK_HOME ??
    (LOCALAPPDATA
      ? join(LOCALAPPDATA, 'node', 'corepack')
      : XDG_CACHE_HOME
        ? join(XDG_CACHE_HOME, 'node', 'corepack')
        : process.env.HOME
          ? join(process.env.HOME, '.cache', 'node', 'corepack')
          : undefined);
  if (cacheHome === undefined) return env;
  const native = join(cacheHome, 'v1', 'pnpm', version, 'pnpm-native.exe');
  const prefix = await assertOwnedArtifactPath(join(run, 'installer-'));
  try {
    if (!(await lstat(native)).isFile()) return env;
    const bin = await mkdtemp(prefix);
    await copyFile(native, join(bin, 'pnpm.exe'), constants.COPYFILE_EXCL);
    return { ...env, PATH: bin + delimiter + env.PATH };
  } catch (error) {
    console.warn('无法为隔离安装准备 pnpm，沿用原命令路径', errorCode(error));
    return env;
  }
}

export async function liveMode(options: VerifyOptions): Promise<void> {
  const claim = claimOf(options.claim, 'live');
  const { artifact, run, home, profile: profileDir, session: sessionPath } = claimPaths(claim);
  const profile = 'web';
  const logDir = join(run, 'logs');
  const packDir = join(run, 'pack');
  const repoE2e = join(ROOT, '.e2e');
  let modelPatchPath: string | undefined;
  try {
    modelPatchPath = await resolveModelPatchPath(options.modelPatchPath, run, repoE2e);
  } catch (error) {
    await liveFailure(artifact, error instanceof Error ? error.message : String(error), 'INCONCLUSIVE');
    return;
  }
  const dsh = await resolveDsh();
  if (dsh === undefined) {
    await liveFailure(
      artifact,
      '找不到 dsh 命令：PATH 里没有 dsh，也没有设置 DSH_BIN。装好 DSH，或把 dsh 所在目录放进 PATH，或设置 DSH_BIN 指向它的入口。',
      'INCONCLUSIVE',
    );
    return;
  }
  if (dsh.command === undefined) {
    await liveFailure(artifact, `dsh 命令不可用：${dsh.reason}`, 'INCONCLUSIVE');
    return;
  }
  if (options.packagePath !== undefined && !(await exists(options.packagePath))) {
    await liveFailure(artifact, `安装包不存在：${options.packagePath}`, 'INCONCLUSIVE');
    return;
  }
  if (options.packagePath === undefined && (await resolvePnpm()) === undefined) {
    await liveFailure(artifact, '找不到 pnpm 命令：构建与打包要用它，PATH 里没有 pnpm 也没有设置 PNPM_BIN', 'INCONCLUSIVE');
    return;
  }
  const isolatedTemp = join(home, 'tmp');
  const appData = join(home, 'AppData');
  for (const dir of [logDir, packDir, profileDir, isolatedTemp, join(appData, 'Local'), join(appData, 'Roaming')]) {
    await mkdir(dir, { recursive: true });
  }
  const env = envFor(home, profile);
  env.DSH_E2E_FORWARD_KEYS = process.env.DSH_E2E_FORWARD_KEYS ?? '';
  const hostChildEnv = forwardedCredentialEnv(env, process.env);
  console.log(`DSH_HOME=${home}`);
  console.log(`DSH_PROFILE=${profile}`);
  console.log(`DSH_PROFILE_DIR=${profileDir}`);
  const evidence: string[] = [];
  let repoManifest: unknown;
  try {
    repoManifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  } catch {
    await liveFailure(artifact, '无法读取或解析仓库 package.json，未验证', 'INCONCLUSIVE', { run });
    return;
  }
  const pluginName = packageNameOf(repoManifest);
  if (pluginName === '') {
    await liveFailure(artifact, '仓库 package.json 不是可读取插件名的 JSON 对象', 'INCONCLUSIVE', { run });
    return;
  }
  const prepared = await prepareDshHost(dsh, pluginName, run, env, profileDir);
  if (!prepared.ok) {
    await liveFailure(artifact, prepared.message, 'INCONCLUSIVE', { run });
    return;
  }
  evidence.push(evidenceLine('宿主入口', '无', prepared.evidence.join('；'), '无', '已核验或明确标为未核验'));
  let tarball = options.packagePath;
  if (tarball === undefined) {
    const pnpm = await resolvePnpm();
    if (pnpm === undefined) {
      await liveFailure(artifact, '找不到 pnpm 命令：构建与打包要用它，PATH 里没有 pnpm 也没有设置 PNPM_BIN', 'INCONCLUSIVE');
      return;
    }
    const packed = await buildAndPack(pnpm, logDir, packDir);
    evidence.push(evidenceLine('构建与打包', '无', packed.failure === undefined ? `成功，${packed.packName}` : '失败', '无', '成功'));
    if (packed.failure !== undefined) {
      await liveFailure(artifact, packed.failure, 'INCONCLUSIVE', { run, logPath: packed.logPath });
      return;
    }
    if (packed.buildMs !== undefined) evidence.push(evidenceLine('构建耗时', '无', `${packed.buildMs} ms`, '无', '不设'));
    tarball = packed.tarball;
  }
  const install = await runLogged(prepared.host.command, [...prepared.host.prefix, 'plugin', '--profile', profile, 'add', tarball], {
    cwd: run,
    env: options.e2eUi ? await e2eInstallEnv(env, run, repoManifest) : env,
    logPath: join(logDir, 'plugin-add.log'),
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
  evidence.push(evidenceLine('插件安装退出码', '无', String(install.code), '无', '0'));
  if (install.code !== 0) {
    const offline = NETWORK_HINTS.test(`${install.out}\n${install.err}`) ? 'INCONCLUSIVE' : 'NOT VERIFIED';
    const why = `插件安装失败${offline === 'INCONCLUSIVE' ? '，且看起来是联网或包管理器的问题' : ''}`;
    await liveFailure(artifact, why, offline, { run, logPath: install.logPath });
    return;
  }
  const candidate = await readPluginCandidate(profileDir, pluginName);
  if (!candidate.ok) {
    await liveFailure(artifact, candidate.message, 'INCONCLUSIVE', { run, logPath: install.logPath });
    return;
  }
  evidence.push(evidenceLine('插件候选版本', '无', `${candidate.name}@${candidate.version}`, '无', '名称与版本可读'));
  const logPath = join(logDir, 'web.log');
  const handle = await open(logPath, 'w');
  const args = [
    ...prepared.host.prefix,
    'web',
    ...(options.e2eUi ? ['--patch', join(ROOT, 'tests/support/e2e-host.patch.yml')] : []),
    ...(options.e2eUi && process.env.DSH_E2E_PRESET !== undefined
      ? ['--patch', join(ROOT, 'tests/support/e2e-host-preset.patch.yml')]
      : []),
    ...(modelPatchPath === undefined ? [] : ['--patch', modelPatchPath]),
    '--no-open',
    '--port',
    String(options.port ?? 0),
  ];
  const child = spawn(prepared.host.command, args, {
    cwd: run,
    env: {
      ...hostChildEnv,
      ...(process.env.DSH_E2E_HOST_NODE_OPTIONS === undefined ? {} : { NODE_OPTIONS: process.env.DSH_E2E_HOST_NODE_OPTIONS }),
    },
    stdio: ['ignore', handle.fd, handle.fd],
    windowsHide: true,
    detached: true,
  });
  await handle.close();
  child.unref();
  let startedAt: string | undefined;
  try {
    startedAt = await processStartedAt(child.pid);
  } catch (error) {
    const why = errorMessage(error);
    if (!(await stopHeldChild(child))) {
      finish('INCONCLUSIVE', [`原因：无法登记实例进程身份（${why}），实例进程未确认退出，保留现场：${run}`]);
      return;
    }
    await liveFailure(artifact, `无法登记实例进程身份：${why}`, 'INCONCLUSIVE', { run, logPath });
    return;
  }
  const ready = await waitForAddress(logPath, child, options.timeoutMs);
  if (ready.url === undefined) {
    if ((child.exitCode === null || child.exitCode === undefined) && startedAt !== undefined) {
      const stop = await stopProcess(child.pid, startedAt);
      if (!stop.stopped) {
        finish('INCONCLUSIVE', [`原因：实例启动失败且进程未确认退出（${stop.note}），保留现场：${run}`]);
        return;
      }
    }
    const why =
      ready.exitCode === undefined
        ? `实例 ${options.timeoutMs} ms 内没有打印地址`
        : ADDRESS_IN_USE.test(ready.text)
          ? `端口 ${options.port} 已被占用，dsh web 以退出码 ${ready.exitCode} 结束`
          : `实例起不来，dsh web 以退出码 ${ready.exitCode} 结束`;
    await liveFailure(artifact, why, 'INCONCLUSIVE', { run, port: options.port, logPath });
    return;
  }
  if (startedAt === undefined) {
    await liveFailure(artifact, '实例在登记进程身份前已退出', 'INCONCLUSIVE', { run, port: options.port, logPath });
    return;
  }
  let origin: string;
  let port: number;
  try {
    const parsed = new URL(ready.url);
    port = Number(parsed.port);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('就绪地址协议无效');
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error('就绪地址端口无效');
    origin = parsed.origin;
  } catch (error) {
    const stop = await stopProcess(child.pid, startedAt);
    await removeQuietly(sessionPath).catch(() => {});
    if (!stop.stopped) {
      finish('INCONCLUSIVE', [`原因：就绪地址无效且实例进程未确认退出（${stop.note}），保留现场：${run}`]);
      return;
    }
    throw error;
  }
  try {
    const version = await runCapture(prepared.host.command, [...prepared.host.prefix, '--version'], {
      cwd: run,
      env,
      timeoutMs: 30_000,
    });
    if (version.code !== 0 || version.timedOut || version.out.trim() === '') {
      throw new Error(`dsh --version 失败（退出码 ${version.code}${version.timedOut ? '，超时' : ''}）`);
    }
    const session = {
      claim,
      startedAt: new Date().toISOString(),
      origin,
      loginUrl: ready.url,
      pid: child.pid,
      pidStartedAt: startedAt,
      port,
      artifactDir: artifact,
      tempDir: run,
      homeDir: home,
      profileDir,
      tarball,
      logPath,
      dshSource: dsh.source,
      dshAnchor: prepared.host.anchor,
      dshVersion: version.out.trim(),
      nodeVersion: process.version,
      repoRoot: ROOT,
    };
    await writeFile(sessionPath, `${JSON.stringify(session, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    const stop = await stopProcess(child.pid, startedAt);
    await removeQuietly(sessionPath).catch(() => {});
    if (!stop.stopped) {
      finish('INCONCLUSIVE', [`原因：实例会话写入失败且进程未确认退出（${stop.note}），保留现场：${run}`]);
      return;
    }
    throw error;
  }
  for (const line of evidence) console.log(line);
  console.log(`产物目录：${artifact}`);
  console.log(`会话文件：${sessionPath}`);
  console.log(`地址：${origin}`);
  console.log(`进程号：${child.pid}`);
  console.log(`临时目录：${run}`);
  console.log('登录地址带本机登录令牌，只写进会话文件，收尾随临时目录一起删除');
  finish('INCONCLUSIVE', ['原因：实例已就绪，冒烟结果还没跑；按功能地图逐项冒烟，再用 --verdict 落结论']);
}
