#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EVIDENCE_BYTES,
  TAIL_LINES,
  VERDICT_CODES,
  artifactDirOf,
  claimOf,
  delay,
  elapsed,
  envFor,
  evidenceLine,
  exists,
  finish,
  lastMatch,
  portOpen,
  pruneArtifactRoot,
  readSession,
  redact,
  removeQuietly,
  resolveDsh,
  resolvePnpm,
  runCapture,
  runLogged,
  stopProcess,
  tailLines,
} from './verify-live/shared.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_TIMEOUT_MS = 600_000;
const RUN_TIMEOUT_MS = 300_000;
const INSTALL_TIMEOUT_MS = 600_000;
const DEFAULT_READY_TIMEOUT_MS = 180_000;
const INVARIANT_TALLY = /^invariant gates: (\d+) scripts, (\d+) passed \/ (\d+) failing \/ (\d+) skipped in (\d+) ms$/u;
const REPLAY_TALLY = /^e2e replay: (\d+)\/(\d+) passed in (\d+)ms$/u;
const URL_LINE = /dsh web:\s*(https?:\/\/\S+)/u;
const LOOPBACK_URL = /(https?:\/\/127\.0\.0\.1:\d+\S*)/u;
const ADDRESS_IN_USE = /EADDRINUSE|address already in use/iu;
const NETWORK_HINTS = /ERR_PNPM_FETCH|ERR_PNPM_META_FETCH|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT/iu;
const LAYERS = Object.freeze([
  {
    name: '离线门禁',
    script: 'scripts/check-invariants.mjs',
    tally: INVARIANT_TALLY,
    timeoutMs: BUILD_TIMEOUT_MS,
    counted: (match) => `${match[1]} scripts, ${match[2]} passed / ${match[3]} failing`,
    threshold: (match) => (match === null ? '要打印一行汇总' : '0 failing'),
  },
  {
    name: '离线回放',
    script: 'e2e/replay.mjs',
    tally: REPLAY_TALLY,
    timeoutMs: RUN_TIMEOUT_MS,
    counted: (match) => `${match[1]}/${match[2]} passed`,
    threshold: (match) => (match === null ? '要打印一行汇总' : `${match[2]}/${match[2]} passed`),
  },
]);

function usage() {
  return [
    '用法：node scripts/verify-live.mjs [选项]',
    '',
    '默认跑离线两层：node scripts/check-invariants.mjs 与 node e2e/replay.mjs，各记耗时。',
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

function parseArgs(argv) {
  const options = { mode: 'offline', port: undefined, packagePath: undefined, claim: undefined, timeoutMs: DEFAULT_READY_TIMEOUT_MS };
  const pending = [...argv];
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
      options.verdict = value();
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
    if (options.verdict === undefined) throw new Error('--verdict 需要一个判决');
    if (!Object.hasOwn(VERDICT_CODES, options.verdict))
      throw new Error(`判决只能是 VERIFIED、NOT VERIFIED 或 INCONCLUSIVE：${options.verdict}`);
    if (options.evidencePath === undefined) throw new Error('--verdict 需要配 --evidence <文件>');
    options.evidencePath = resolve(options.evidencePath);
  }
  return options;
}

async function offlineMode(options) {
  const claim = claimOf(options.claim, 'offline');
  const started = process.hrtime.bigint();
  const lines = [];
  let failure;
  console.log(`主张：${claim}`);
  for (const layer of LAYERS) {
    const script = join(ROOT, layer.script);
    const result = await runCapture(process.execPath, [script], { cwd: ROOT, env: process.env, timeoutMs: layer.timeoutMs });
    const match = lastMatch(result.out, layer.tally);
    lines.push(evidenceLine(`${layer.name}（node ${layer.script}）退出码`, '无', String(result.code), '无', '0'));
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

async function liveFailure(artifact, message, verdict, { run, logPath, port } = {}) {
  const tail = logPath === undefined ? '' : await readFile(logPath, 'utf8').catch(() => '');
  if (run !== undefined) await removeQuietly(run).catch(() => {});
  await removeQuietly(artifact).catch(() => {});
  await pruneArtifactRoot();
  const details = [`原因：${message}`];
  if (port !== undefined) details.push(`端口：${port}`);
  if (tail !== '') details.push(`日志尾部（${TAIL_LINES} 行）：\n${redact(tailLines(tail, TAIL_LINES))}`);
  finish(verdict, details);
}

async function buildAndPack(pnpm, logDir, packDir) {
  const build = await runLogged(pnpm.command, [...pnpm.prefix, 'build'], {
    cwd: ROOT,
    env: process.env,
    logPath: join(logDir, 'build.log'),
    timeoutMs: BUILD_TIMEOUT_MS,
  });
  if (build.code !== 0) return { failure: 'pnpm build 失败', logPath: build.logPath };
  const pack = await runLogged(pnpm.command, [...pnpm.prefix, 'pack', '--pack-destination', packDir], {
    cwd: ROOT,
    env: process.env,
    logPath: join(logDir, 'pack.log'),
    timeoutMs: BUILD_TIMEOUT_MS,
  });
  const produced = (await readdir(packDir).catch(() => [])).filter((name) => name.endsWith('.tgz'));
  if (pack.code !== 0 || produced.length === 0) return { failure: 'pnpm pack 没产出安装包', logPath: pack.logPath };
  return { tarball: join(packDir, produced[0]), buildMs: build.ms, packName: produced[0] };
}

async function waitForAddress(logPath, child, timeoutMs) {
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

async function liveMode(options) {
  const claim = claimOf(options.claim, 'live');
  const artifact = artifactDirOf(claim);
  const run = join(artifact, 'run');
  const home = join(run, 'home');
  const profile = 'web';
  const profileDir = join(home, 'profiles', profile);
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
  for (const dir of [logDir, packDir, profileDir]) await mkdir(dir, { recursive: true });
  const env = envFor(home, profile);
  console.log(`DSH_HOME=${home}`);
  console.log(`DSH_PROFILE=${profile}`);
  console.log(`DSH_PROFILE_DIR=${profileDir}`);
  const evidence = [];
  let tarball = options.packagePath;
  if (tarball === undefined) {
    const packed = await buildAndPack(await resolvePnpm(), logDir, packDir);
    evidence.push(evidenceLine('构建与打包', '无', packed.failure === undefined ? `成功，${packed.packName}` : '失败', '无', '成功'));
    if (packed.buildMs !== undefined) evidence.push(evidenceLine('构建耗时', '无', `${packed.buildMs} ms`, '无', '不设'));
    if (packed.failure !== undefined) {
      await liveFailure(artifact, packed.failure, 'INCONCLUSIVE', { run, logPath: packed.logPath });
      return;
    }
    tarball = packed.tarball;
  }
  const install = await runLogged(dsh.command, [...dsh.prefix, 'plugin', '--profile', profile, 'add', tarball], {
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
  const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'));
  const installed = String(manifest?.dependencies?.['@qikairo7/dsh-reach'] ?? '');
  evidence.push(evidenceLine('已装版本', '无', installed === '' ? '清单里没有本插件' : installed, '无', '与 package.json 一致'));

  const logPath = join(logDir, 'web.log');
  const handle = await open(logPath, 'w');
  const args = [...dsh.prefix, 'web', '--no-open', '--port', String(options.port ?? 0)];
  const child = spawn(dsh.command, args, { cwd: run, env, stdio: ['ignore', handle.fd, handle.fd], windowsHide: true, detached: true });
  await handle.close();
  child.unref();
  const ready = await waitForAddress(logPath, child, options.timeoutMs);
  if (ready.url === undefined) {
    if (child.exitCode === null || child.exitCode === undefined) await stopProcess(child.pid);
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
  const version = await runCapture(dsh.command, [...dsh.prefix, '--version'], { timeoutMs: 30_000 });
  const session = {
    claim,
    startedAt: new Date().toISOString(),
    origin,
    loginUrl: ready.url,
    pid: child.pid,
    port,
    artifactDir: artifact,
    tempDir: run,
    homeDir: home,
    profileDir,
    tarball,
    logPath,
    dshSource: dsh.source,
    dshVersion: version.out.trim(),
    nodeVersion: process.version,
    repoRoot: ROOT,
  };
  const sessionPath = join(artifact, 'session.json');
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

async function teardownMode(options) {
  const sessionPath = resolve(options.sessionPath);
  let session;
  try {
    session = await readSession(sessionPath);
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：会话文件读不到或不是 JSON：${sessionPath}（${String(error.message)}）`]);
    return;
  }
  const claim = claimOf(options.claim, session.claim ?? 'live');
  const artifact = artifactDirOf(claim);
  const run = session.tempDir === undefined ? join(artifact, 'run') : resolve(String(session.tempDir));
  const verdictText = await readFile(join(artifact, 'verdict.md'), 'utf8').catch(() => '');
  const lines = [];
  const port = Number(session.port ?? 0);
  const portKnown = Number.isInteger(port) && port > 0;
  const listeningBefore = portKnown && (await portOpen(port));
  const stop =
    portKnown && !listeningBefore
      ? { stopped: true, note: '端口已释放，实例应已退出，不按进程号结束进程' }
      : await stopProcess(Number(session.pid ?? 0));
  lines.push(evidenceLine('实例进程', '无', stop.note, '无', '进程号已消失'));
  await delay(300);
  const listening = portKnown && (await portOpen(port));
  const portNote = portKnown ? (listening ? `仍在监听 ${port}` : `已释放 ${port}`) : '会话文件没有记端口';
  lines.push(evidenceLine('端口', '无', portNote, '无', '不再监听'));
  const runGone = await removeQuietly(run).then(
    () => true,
    () => false,
  );
  lines.push(evidenceLine('临时目录', '无', runGone ? '已删除' : '没有删掉', '无', '已删除'));
  const artifactGone = await removeQuietly(artifact).then(
    () => true,
    () => false,
  );
  await pruneArtifactRoot();
  lines.push(evidenceLine('产物目录', '无', artifactGone ? '已删除' : '没有删掉', '无', '已删除'));
  if (verdictText !== '') lines.push(`结论文件摘要（目录删除前带出）：\n${redact(verdictText).trim()}`);
  console.log(`会话文件：${sessionPath}`);
  for (const line of lines) console.log(line);
  if (!runGone || !artifactGone) {
    finish('NOT VERIFIED', ['原因：清理后仍有残留，见上面的行']);
    return;
  }
  if (!stop.stopped || listening) {
    finish('NOT VERIFIED', ['原因：进程或端口没有收干净']);
    return;
  }
  finish('VERIFIED');
}

async function verdictMode(options) {
  const claim = claimOf(options.claim, 'live');
  const artifact = artifactDirOf(claim);
  let raw;
  try {
    raw = await readFile(options.evidencePath, 'utf8');
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：证据文件读不到：${options.evidencePath}（${String(error.message)}）`]);
    return;
  }
  const evidence = redact(raw).slice(0, EVIDENCE_BYTES);
  await mkdir(artifact, { recursive: true });
  const verdictFile = join(artifact, 'verdict.md');
  const body = [
    `# 验证结论：${claim}`,
    '',
    `判决：${options.verdict}`,
    `时间：${new Date().toISOString()}`,
    `证据来源：${basename(options.evidencePath)}`,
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
  finish(options.verdict);
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：${String(error.message)}`, usage()]);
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
