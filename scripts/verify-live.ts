#!/usr/bin/env node

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILD_TIMEOUT_MS,
  EVIDENCE_BYTES,
  INVARIANT_TALLY,
  REPLAY_TALLY,
  RUN_TIMEOUT_MS,
  TAIL_LINES,
  VERDICT_CODES,
  type Verdict,
  type ResolvedPnpm,
  artifactDirOf,
  assertOwnedArtifactPath,
  claimOf,
  delay,
  elapsed,
  envFor,
  evidenceLine,
  exists,
  finish,
  lastMatch,
  packageNameOf,
  portOpen,
  prepareDshHost,
  processStartedAt,
  pruneArtifactRoot,
  readPluginCandidate,
  readSession,
  redact,
  removeQuietly,
  resolveClaimSessionPath,
  resolveDsh,
  resolvePnpm,
  runCapture,
  runLogged,
  stopProcess,
  tailLines,
} from './verify-live/shared.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMPILED = import.meta.url.endsWith('.js');
const SCRIPT_EXT = COMPILED ? '.js' : '.ts';
const TSX_LOADER = COMPILED ? '' : import.meta.resolve('tsx');
const NODE_COMMAND = COMPILED ? 'node' : 'node --import tsx';
const INSTALL_TIMEOUT_MS = 600_000;
const DEFAULT_READY_TIMEOUT_MS = 180_000;
const URL_LINE = /dsh web:\s*(https?:\/\/\S+)/u;
const LOOPBACK_URL = /(https?:\/\/127\.0\.0\.1:\d+\S*)/u;
const ADDRESS_IN_USE = /EADDRINUSE|address already in use/iu;
const NETWORK_HINTS = /ERR_PNPM_FETCH|ERR_PNPM_META_FETCH|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT/iu;
interface VerifyLayer {
  name: string;
  script: string;
  tally: RegExp;
  timeoutMs: number;
  counted: (match: RegExpExecArray) => string;
  threshold: (match: RegExpExecArray | null) => string;
}
interface ClaimPaths {
  artifact: string;
  run: string;
  home: string;
  profile: string;
  session: string;
}
interface TeardownSession {
  pid: unknown;
  port: unknown;
  pidStartedAt: unknown;
  hasPidStartedAt: boolean;
}
interface TeardownLayout {
  paths: ClaimPaths;
  session: TeardownSession;
}
type PackResult = { failure: string; logPath: string } | { failure?: undefined; tarball: string; buildMs: number; packName: string };
type AddressResult =
  | { url: string; exitCode?: undefined; text?: undefined }
  | { url?: undefined; exitCode: number; text: string }
  | { url?: undefined; exitCode?: undefined; text: string };

const LAYERS = Object.freeze([
  {
    name: '离线门禁',
    script: `scripts/check-invariants${SCRIPT_EXT}`,
    tally: INVARIANT_TALLY,
    timeoutMs: BUILD_TIMEOUT_MS,
    counted: (match) => `${match[1]} scripts, ${match[2]} passed / ${match[3]} failing`,
    threshold: (match) => (match === null ? '要打印一行汇总' : '0 failing'),
  },
  {
    name: '离线回放',
    script: `e2e/replay${SCRIPT_EXT}`,
    tally: REPLAY_TALLY,
    timeoutMs: RUN_TIMEOUT_MS,
    counted: (match) => `${match[1]}/${match[2]} passed`,
    threshold: (match) => (match === null ? '要打印一行汇总' : `${match[2]}/${match[2]} passed`),
  },
] satisfies VerifyLayer[]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function usage() {
  return [
    `用法：${NODE_COMMAND} scripts/verify-live${SCRIPT_EXT} [选项]`,
    '',
    `默认跑离线两层：${NODE_COMMAND} scripts/check-invariants${SCRIPT_EXT} 与 ${NODE_COMMAND} e2e/replay${SCRIPT_EXT}，各记耗时。`,
    '',
    '选项：',
    '  --live                 在 %TEMP% 下建隔离 home，构建、打包、装进隔离实例并起 dsh web',
    '  --port <端口>          实例监听端口，默认 0 由系统挑；压力测试时指向已占用的端口',
    '  --package <安装包>     跳过构建打包，直接装这个 tarball；文件不存在直接报错',
    '  --claim <主张名>       产物目录名，默认 offline（离线）或 live（真机）',
    '  --timeout <毫秒>       实例就绪等待上限，默认 180000',
    '  --teardown <会话文件>  按进程号停实例、删临时目录与产物目录，核对没有残留',
    '  --verdict <判决>       把结论落到产物目录：VERIFIED、NOT VERIFIED 或 INCONCLUSIVE',
    '  --evidence <文件>      与 --verdict 一起用，读了写到产物目录的 verdict.md',
    '  --help                 打印这段用法，不跑验证',
    '',
    '最后一行只会是 VERIFIED（退出码 0）、NOT VERIFIED（1）或 INCONCLUSIVE（2）之一。',
  ].join('\n');
}

type VerifyMode = 'offline' | 'live' | 'teardown' | 'verdict' | 'help';
interface VerifyOptions {
  mode: VerifyMode;
  port?: number;
  packagePath?: string;
  claim?: string;
  timeoutMs: number;
  sessionPath?: string;
  verdict?: Verdict;
  evidencePath?: string;
}
interface LiveFailureContext {
  run?: string;
  logPath?: string;
  port?: number;
}

function isVerdict(value: string): value is Verdict {
  return Object.hasOwn(VERDICT_CODES, value);
}

function parseArgs(argv: string[]): VerifyOptions {
  const options: VerifyOptions = {
    mode: 'offline',
    port: undefined,
    packagePath: undefined,
    claim: undefined,
    timeoutMs: DEFAULT_READY_TIMEOUT_MS,
  };
  const pending = [...argv];
  let verdict: string | undefined;
  while (pending.length > 0) {
    const flag = pending.shift();
    const value = () => {
      const next = pending.shift();
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} 需要一个值`);
      return next;
    };
    if (flag === '--live') options.mode = 'live';
    else if (flag === '--teardown') {
      options.mode = 'teardown';
      options.sessionPath = value();
    } else if (flag === '--verdict') {
      options.mode = 'verdict';
      verdict = value();
    } else if (flag === '--evidence') options.evidencePath = value();
    else if (flag === '--port') {
      const port = Number(value());
      if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`${flag} 之后要给 0 到 65535 的端口`);
      options.port = port;
    } else if (flag === '--package') options.packagePath = resolve(value());
    else if (flag === '--claim') options.claim = value();
    else if (flag === '--timeout') {
      const timeout = Number(value());
      if (!Number.isInteger(timeout) || timeout < 1_000) throw new Error('--timeout 至少 1000 毫秒');
      options.timeoutMs = timeout;
    } else if (flag === '--help' || flag === '-h') options.mode = 'help';
    else throw new Error(`看不懂的参数：${flag}`);
  }
  if (options.mode === 'verdict') {
    if (verdict === undefined) throw new Error('--verdict 需要一个判决');
    if (!isVerdict(verdict)) throw new Error(`判决只能是 VERIFIED、NOT VERIFIED 或 INCONCLUSIVE：${verdict}`);
    if (options.evidencePath === undefined) throw new Error('--verdict 需要配 --evidence <文件>');
    options.evidencePath = resolve(options.evidencePath);
    options.verdict = verdict;
  }
  return options;
}

async function offlineMode(options: VerifyOptions): Promise<void> {
  const claim = claimOf(options.claim, 'offline');
  const started = process.hrtime.bigint();
  const lines: string[] = [];
  let failure: { verdict: Verdict; why: string } | undefined;
  console.log(`主张：${claim}`);
  for (const layer of LAYERS) {
    const script = join(ROOT, layer.script);
    const result = await runCapture(process.execPath, COMPILED ? [script] : ['--import', TSX_LOADER, script], {
      cwd: ROOT,
      env: process.env,
      timeoutMs: layer.timeoutMs,
    });
    const match = lastMatch(result.out, layer.tally);
    lines.push(evidenceLine(`${layer.name}（${NODE_COMMAND} ${layer.script}）退出码`, '无', String(result.code), '无', '0'));
    lines.push(
      evidenceLine(`${layer.name}通过数`, '无', match === null ? '没有汇总行' : layer.counted(match), '无', layer.threshold(match)),
    );
    lines.push(evidenceLine(`${layer.name}耗时`, '无', `${result.ms} ms`, '无', '不设'));
    if (result.timedOut) failure = { verdict: 'INCONCLUSIVE', why: `${layer.name}超过 ${layer.timeoutMs} ms 没跑完` };
    else if (result.code !== 0) failure = { verdict: 'NOT VERIFIED', why: `${layer.name}退出码 ${result.code}` };
    else if (match === null) failure = { verdict: 'NOT VERIFIED', why: `${layer.name}没有打印汇总行，结果不可信` };
    if (failure !== undefined) {
      const detail = tailLines(`${result.out}\n${result.err}`);
      if (detail !== '') lines.push(`失败详情（${layer.name}，最后 ${TAIL_LINES} 行）：\n${detail}`);
      break;
    }
  }
  lines.push(evidenceLine('离线总耗时', '无', `${elapsed(started)} ms`, '无', '不设'));
  for (const line of lines) console.log(line);
  if (failure === undefined) finish('VERIFIED');
  else finish(failure.verdict, [`原因：${failure.why}`]);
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

async function buildAndPack(pnpm: ResolvedPnpm, logDir: string, packDir: string): Promise<PackResult> {
  const pack = await runLogged(pnpm.command, [...pnpm.prefix, 'pack', '--pack-destination', packDir], {
    cwd: ROOT,
    env: process.env,
    logPath: join(logDir, 'pack.log'),
    timeoutMs: BUILD_TIMEOUT_MS,
  });
  const produced = (await readdir(packDir).catch(() => [])).filter((name) => name.endsWith('.tgz'));
  if (pack.code !== 0 || produced.length === 0) return { failure: 'pnpm pack 没产出安装包', logPath: pack.logPath };
  return { tarball: join(packDir, produced[0]), buildMs: pack.ms, packName: produced[0] };
}

async function waitForAddress(logPath: string, child: ChildProcess, timeoutMs: number): Promise<AddressResult> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = await readFile(logPath, 'utf8').catch(() => '');
    const found = URL_LINE.exec(text) ?? LOOPBACK_URL.exec(text);
    if (found !== null) return { url: found[1] };
    if (child.exitCode !== null && child.exitCode !== undefined) return { exitCode: child.exitCode, text };
    if (Date.now() > deadline) return { text };
    await delay(250);
  }
}

function claimPaths(claim: string): ClaimPaths {
  const artifact = artifactDirOf(claim);
  const run = join(artifact, 'run');
  const home = join(run, 'home');
  return { artifact, run, home, profile: join(home, 'profiles', 'web'), session: join(artifact, 'session.json') };
}

async function validateTeardownLayout(rawSession: unknown, claim: string): Promise<TeardownLayout> {
  if (rawSession === null || typeof rawSession !== 'object' || Array.isArray(rawSession)) throw new Error('会话缺少 claim');
  if (!('claim' in rawSession) || typeof rawSession.claim !== 'string') throw new Error('会话缺少 claim');
  if (claimOf(rawSession.claim, '') !== claim) throw new Error('会话 claim 与目录不一致');
  const paths = claimPaths(claim);
  const records: Array<[label: string, value: unknown, expected: string]> = [
    ['artifactDir', 'artifactDir' in rawSession ? rawSession.artifactDir : undefined, paths.artifact],
    ['tempDir', 'tempDir' in rawSession ? rawSession.tempDir : undefined, paths.run],
    ['homeDir', 'homeDir' in rawSession ? rawSession.homeDir : undefined, paths.home],
    ['profileDir', 'profileDir' in rawSession ? rawSession.profileDir : undefined, paths.profile],
  ];
  for (const [label, value, expected] of records) {
    if (typeof value !== 'string' || !isAbsolute(value) || normalize(value) !== value || relative(value, expected) !== '') {
      throw new Error(`${label} 不属于会话 claim`);
    }
  }
  await assertOwnedArtifactPath(paths.profile);
  return {
    paths,
    session: {
      pid: 'pid' in rawSession ? rawSession.pid : undefined,
      port: 'port' in rawSession ? rawSession.port : undefined,
      pidStartedAt: 'pidStartedAt' in rawSession ? rawSession.pidStartedAt : undefined,
      hasPidStartedAt: Object.hasOwn(rawSession, 'pidStartedAt'),
    },
  };
}

function stopHeldChild(child: ChildProcess): Promise<boolean> {
  if (child.exitCode !== null && child.exitCode !== undefined) return Promise.resolve(true);
  return new Promise<boolean>((settle) => {
    const done = (stopped: boolean): void => {
      clearTimeout(timer);
      settle(stopped);
    };
    const timer = setTimeout(() => done(child.exitCode !== null && child.exitCode !== undefined), 2_000);
    child.once('exit', () => done(true));
    try {
      if (!child.kill()) done(child.exitCode !== null && child.exitCode !== undefined);
    } catch {
      done(child.exitCode !== null && child.exitCode !== undefined);
    }
  });
}

async function liveMode(options: VerifyOptions): Promise<void> {
  const claim = claimOf(options.claim, 'live');
  const { artifact, run, home, profile: profileDir, session: sessionPath } = claimPaths(claim);
  const profile = 'web';
  const logDir = join(run, 'logs');
  const packDir = join(run, 'pack');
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
    env,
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
  const args = [...prepared.host.prefix, 'web', '--no-open', '--port', String(options.port ?? 0)];
  const child = spawn(prepared.host.command, args, {
    cwd: run,
    env: {
      ...env,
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
  let origin = ready.url;
  let port = 0;
  try {
    const parsed = new URL(ready.url);
    origin = parsed.origin;
    port = Number(parsed.port);
  } catch {
    origin = ready.url;
  }
  if (startedAt === undefined) {
    await liveFailure(artifact, '实例在登记进程身份前已退出', 'INCONCLUSIVE', { run, port: options.port, logPath });
    return;
  }
  const version = await runCapture(prepared.host.command, [...prepared.host.prefix, '--version'], {
    cwd: run,
    env,
    timeoutMs: 30_000,
  });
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
  for (const line of evidence) console.log(line);
  console.log(`产物目录：${artifact}`);
  console.log(`会话文件：${sessionPath}`);
  console.log(`地址：${origin}`);
  console.log(`进程号：${child.pid}`);
  console.log(`临时目录：${run}`);
  console.log('登录地址带本机登录令牌，只写进会话文件，收尾随临时目录一起删除');
  finish('INCONCLUSIVE', ['原因：实例已就绪，冒烟结果还没跑；按功能地图逐项冒烟，再用 --verdict 落结论']);
}

async function teardownMode(options: VerifyOptions): Promise<void> {
  const sessionPathArg = options.sessionPath;
  if (sessionPathArg === undefined) {
    finish('NOT VERIFIED', ['原因：缺少会话文件路径，未发送信号、未删除目录']);
    return;
  }
  const requestedSessionPath = resolve(sessionPathArg);
  let claim: string;
  let sessionPath: string;
  try {
    ({ claim, sessionPath } = await resolveClaimSessionPath(requestedSessionPath));
    if (options.claim !== undefined && claimOf(options.claim, '') !== claim) throw new Error('--claim 与会话目录不一致');
  } catch (error) {
    finish('NOT VERIFIED', [`原因：会话路径或主张校验失败，未发送信号、未删除目录：${errorMessage(error)}`]);
    return;
  }
  let rawSession: unknown;
  try {
    rawSession = await readSession(sessionPath);
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：会话文件读不到或不是 JSON：${sessionPath}（${errorMessage(error)}）`]);
    return;
  }
  let layout: TeardownLayout;
  let startedAt: string | undefined;
  try {
    layout = await validateTeardownLayout(rawSession, claim);
    if (layout.session.hasPidStartedAt) {
      if (
        typeof layout.session.pidStartedAt !== 'string' ||
        layout.session.pidStartedAt === '' ||
        layout.session.pidStartedAt.length > 128
      ) {
        throw new Error('pidStartedAt 格式无效');
      }
      startedAt = layout.session.pidStartedAt;
    }
  } catch (error) {
    finish('NOT VERIFIED', [`原因：会话归属或格式校验失败，未发送信号、未删除目录：${errorMessage(error)}`]);
    return;
  }
  const { paths, session } = layout;
  const lines: string[] = [];
  const pid = session.pid;
  const port = session.port;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
    finish('NOT VERIFIED', ['原因：会话没有有效进程号，未发送信号、未删除目录']);
    return;
  }
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port > 65_535) {
    finish('NOT VERIFIED', ['原因：会话没有可核实的端口，未发送信号、未删除目录']);
    return;
  }
  if (await portOpen(port)) {
    if (startedAt === undefined) {
      finish('NOT VERIFIED', [`原因：旧会话缺少进程启动时间且端口 ${port} 仍在监听，未发送信号、未删除目录`]);
      return;
    }
    const stop = await stopProcess(pid, startedAt);
    await delay(300);
    const listeningAfter = await portOpen(port);
    if (!stop.stopped || listeningAfter) {
      const why = listeningAfter ? `端口 ${port} 仍在监听` : stop.note;
      finish('NOT VERIFIED', [`原因：${why}，实例与端口未同时确认，保留现场`]);
      return;
    }
    lines.push(evidenceLine('实例进程', '无', stop.note, '无', '已退出'));
    lines.push(evidenceLine('端口', '无', `已释放 ${port}`, '无', '不再监听'));
  } else {
    let current;
    try {
      current = await processStartedAt(pid);
    } catch (error) {
      finish('NOT VERIFIED', [`原因：${errorMessage(error)}，保留现场且不删除目录`]);
      return;
    }
    if (current !== undefined) {
      finish('NOT VERIFIED', [`原因：端口 ${port} 已释放但记录 PID ${pid} 仍存活，保留现场且不发送信号`]);
      return;
    }
    lines.push(evidenceLine('实例进程', '无', '记录进程号已不存在', '无', '已退出'));
    lines.push(evidenceLine('端口', '无', `已释放 ${port}`, '无', '不再监听'));
  }
  const verdictText = await readFile(join(paths.artifact, 'verdict.md'), 'utf8').catch(() => '');
  const runGone = await removeQuietly(paths.run).then(
    () => true,
    () => false,
  );
  lines.push(evidenceLine('临时目录', '无', runGone ? '已删除' : '没有删掉', '无', '已删除'));
  if (!runGone) {
    console.log(`会话文件：${sessionPath}`);
    finish('NOT VERIFIED', [...lines, '原因：临时目录未删除，保留产物现场']);
    return;
  }
  const artifactGone = await removeQuietly(paths.artifact).then(
    () => true,
    () => false,
  );
  await pruneArtifactRoot();
  lines.push(evidenceLine('产物目录', '无', artifactGone ? '已删除' : '没有删掉', '无', '已删除'));
  if (verdictText !== '') lines.push(`结论文件摘要（目录删除前带出）：\n${redact(verdictText).trim()}`);
  console.log(`会话文件：${sessionPath}`);
  if (!artifactGone) {
    finish('NOT VERIFIED', [...lines, '原因：清理后仍有残留，见上面的行']);
    return;
  }
  finish('VERIFIED', lines);
}

async function verdictMode(options: VerifyOptions): Promise<void> {
  const claim = claimOf(options.claim, 'live');
  const artifact = artifactDirOf(claim);
  const evidencePath = options.evidencePath;
  const verdict = options.verdict;
  if (evidencePath === undefined || verdict === undefined) {
    finish('INCONCLUSIVE', ['原因：--verdict 缺少证据文件或判决']);
    return;
  }
  let raw: string;
  try {
    raw = await readFile(evidencePath, 'utf8');
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：证据文件读不到：${evidencePath}（${errorMessage(error)}）`]);
    return;
  }
  const evidence = redact(raw).slice(0, EVIDENCE_BYTES);
  await mkdir(artifact, { recursive: true });
  const verdictFile = join(artifact, 'verdict.md');
  const body = [
    `# 验证结论：${claim}`,
    '',
    `判决：${verdict}`,
    `时间：${new Date().toISOString()}`,
    `证据来源：${basename(evidencePath)}`,
    '',
    '## 证据',
    '',
    evidence.trimEnd(),
    '',
  ].join('\n');
  await writeFile(verdictFile, body, 'utf8');
  console.log(`产物目录：${artifact}`);
  console.log(`结论文件：${verdictFile}`);
  console.log(`证据行数：${evidence.split(/\r?\n/u).filter((line) => line.trim() !== '').length}`);
  finish(verdict);
}

async function main(): Promise<void> {
  let options: VerifyOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：${errorMessage(error)}`, usage()]);
    return;
  }
  if (options.mode === 'help') {
    console.log(usage());
    finish('INCONCLUSIVE', ['原因：只打印了用法，没有跑验证']);
    return;
  }
  if (options.mode === 'offline') await offlineMode(options);
  else if (options.mode === 'live') await liveMode(options);
  else if (options.mode === 'teardown') await teardownMode(options);
  else await verdictMode(options);
}

await main();
