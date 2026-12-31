#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { resolvePnpm } from './verify-live/shared.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DSHQ_CLI = join(ROOT, 'node_modules', '@dshq', 'cli', 'dist', 'index.js');
const MINIMUM_SCORE = 99;
const PROBE_SERVICE = 'dsh-reach-dshq-unknown-service-probe';

interface DshqFinding {
  readonly ruleId: string;
  readonly severity: string;
  readonly evidenceStrength: string;
  readonly target?: string;
}

interface DoctorOutcome {
  readonly exitCode: number;
  readonly score: number;
  readonly badge: string;
  readonly runtime: string;
  readonly pluginName: string;
  readonly pluginVersion: string;
  readonly findings: readonly DshqFinding[];
  readonly stderr: string;
}

function runCaptured(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error !== undefined) throw result.error;
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function corepackCache(): string | undefined {
  const explicit = process.env.COREPACK_HOME?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, 'node', 'corepack')
        : undefined
      : process.env.XDG_CACHE_HOME
        ? join(process.env.XDG_CACHE_HOME, 'node', 'corepack')
        : process.env.HOME
          ? join(process.env.HOME, '.cache', 'node', 'corepack')
          : undefined;
  return base !== undefined && existsSync(base) ? base : undefined;
}

function isolatedEnv(workDir: string): NodeJS.ProcessEnv {
  const home = join(workDir, 'home');
  const temp = join(workDir, 'temp');
  const corepack = corepackCache();
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  return {
    HOME: home,
    USERPROFILE: home,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    ...(process.env.PATH !== undefined ? { PATH: process.env.PATH } : {}),
    ...(process.env.PATHEXT !== undefined ? { PATHEXT: process.env.PATHEXT } : {}),
    ...(process.env.SystemRoot !== undefined ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.ComSpec !== undefined ? { ComSpec: process.env.ComSpec } : {}),
    ...(corepack !== undefined ? { COREPACK_HOME: corepack } : {}),
    DSH_TELEMETRY_DISABLED: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    NO_UPDATE_NOTIFIER: '1',
  };
}

function parseDoctorJson(stdout: string): Record<string, unknown> {
  const trimmed = stdout.trim();
  const start = trimmed.indexOf('{');
  if (start < 0) throw new Error(`dshq doctor 输出不是 JSON：${trimmed.slice(-400)}`);
  return JSON.parse(trimmed.slice(start)) as Record<string, unknown>;
}

function runDoctor(pluginDir: string, workDir: string): DoctorOutcome {
  mkdirSync(workDir, { recursive: true });
  const run = runCaptured(
    process.execPath,
    [DSHQ_CLI, 'doctor', '--plugin', pluginDir, '--runtime-mode', 'mock', '--allow-untested', '--isolation', 'best-effort', '--json'],
    workDir,
    isolatedEnv(workDir),
  );
  const raw = parseDoctorJson(run.stdout);
  const plugin = (raw.plugin ?? {}) as Record<string, unknown>;
  const findingsRaw = Array.isArray(raw.findings) ? raw.findings : [];
  const findings: DshqFinding[] = findingsRaw.map((item) => {
    const f = (item ?? {}) as Record<string, unknown>;
    return {
      ruleId: String(f.ruleId ?? ''),
      severity: String(f.severity ?? ''),
      evidenceStrength: String(f.evidenceStrength ?? ''),
      ...(typeof f.target === 'string' ? { target: f.target } : {}),
    };
  });
  return {
    exitCode: run.status,
    score: typeof raw.score === 'number' ? raw.score : 0,
    badge: typeof raw.badge === 'string' ? raw.badge : '',
    runtime: typeof raw.runtime === 'string' ? raw.runtime : '',
    pluginName: typeof plugin.name === 'string' ? plugin.name : '',
    pluginVersion: typeof plugin.version === 'string' ? plugin.version : '',
    findings,
    stderr: run.stderr,
  };
}

function normalProblems(outcome: DoctorOutcome, expectedName: string, expectedVersion: string): string[] {
  const problems: string[] = [];
  if (outcome.exitCode !== 0) problems.push(`doctor exit=${outcome.exitCode}，预期 0`);
  if (outcome.score < MINIMUM_SCORE) problems.push(`score=${outcome.score}，低于门槛 ${MINIMUM_SCORE}`);
  if (outcome.badge !== 'clean' && outcome.badge !== 'warning') problems.push(`badge=${outcome.badge}`);
  if (outcome.runtime !== 'mock') problems.push(`runtime=${outcome.runtime}，预期 mock`);
  if (outcome.pluginName !== expectedName || outcome.pluginVersion !== expectedVersion) {
    problems.push(`插件标识为 ${outcome.pluginName}@${outcome.pluginVersion}，预期 ${expectedName}@${expectedVersion}`);
  }
  for (const f of outcome.findings) {
    if (f.severity === 'error') problems.push(`error finding: ${f.ruleId} (${f.target ?? ''})`);
  }
  return problems;
}

function mutateUnknownService(packageDir: string): void {
  const entryFile = join(packageDir, 'dist', 'index.js');
  const source = readFileSync(entryFile, 'utf8');
  const match = /const inject = \[([^\]]*)\];/u.exec(source);
  if (match === null || match.index === undefined || match[1] === undefined) {
    throw new Error('打包产物 dist/index.js 未找到可注入的 inject 数组');
  }
  const inner = match[1].trim();
  const literal = JSON.stringify(PROBE_SERVICE);
  const replacement = `const inject = [${inner.length > 0 ? `${inner}, ${literal}` : literal}];`;
  writeFileSync(entryFile, `${source.slice(0, match.index)}${replacement}${source.slice(match.index + match[0].length)}`, 'utf8');
}

async function main(): Promise<void> {
  if (!existsSync(DSHQ_CLI)) throw new Error(`找不到 @dshq/cli：${DSHQ_CLI}，请先运行 pnpm install`);
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { name?: string; version?: string };
  const expectedName = manifest.name ?? '';
  const expectedVersion = manifest.version ?? '';

  const scratch = mkdtempSync(join(tmpdir(), 'dsh-reach-dshq-'));
  try {
    const packDir = join(scratch, 'pack');
    mkdirSync(packDir, { recursive: true });
    const pnpm = await resolvePnpm();
    if (pnpm === undefined) throw new Error('找不到 pnpm');
    const packed = runCaptured(
      pnpm.command,
      [...pnpm.prefix, 'pack', '--config.ignore-scripts=true', '--pack-destination', packDir],
      ROOT,
      { ...isolatedEnv(scratch), PNPM_CONFIG_PM_ON_FAIL: 'ignore' },
    );
    if (packed.status !== 0) throw new Error(`pnpm pack 失败：${packed.stderr.slice(-400)}`);
    const tarballs = readdirSync(packDir).filter((name) => name.endsWith('.tgz'));
    if (tarballs.length !== 1 || tarballs[0] === undefined) throw new Error(`期望 1 个 tarball，实际 ${tarballs.length}`);
    const tarball = join(packDir, tarballs[0]);
    const hashBefore = createHash('sha256').update(readFileSync(tarball)).digest('hex');

    const unpackDir = join(scratch, 'unpacked');
    mkdirSync(unpackDir, { recursive: true });
    const untar = runCaptured('tar', ['-xzf', 'pack/' + tarballs[0], '-C', 'unpacked'], scratch, isolatedEnv(scratch));
    if (untar.status !== 0) throw new Error(`tar 解包失败：${untar.stderr.slice(-400)}`);
    const packageDir = join(unpackDir, 'package');
    if (!existsSync(join(packageDir, 'dist', 'index.js'))) throw new Error('tarball 缺少 dist/index.js');
    symlinkSync(join(ROOT, 'node_modules'), join(packageDir, 'node_modules'), 'junction');
    const published = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    const mismatches: string[] = [];
    for (const [name, range] of Object.entries(published.peerDependencies)) {
      const { version } = JSON.parse(readFileSync(join(ROOT, 'node_modules', name, 'package.json'), 'utf8'));
      if (typeof range !== 'string' || !semver.satisfies(version, range)) mismatches.push(`${name}@${version} (${range})`);
      if (name === '@deepseek-ai/dsh-web' && !semver.satisfies(version, published.engines.dsh)) mismatches.push(`dsh@${version}`);
    }
    if (mismatches.length > 0) throw new Error(`发布包的版本范围未包含实测宿主依赖：${mismatches.join(', ')}`);

    const consumer = join(scratch, 'consumer');
    const scope = join(consumer, 'node_modules', '@qikairo7');
    mkdirSync(scope, { recursive: true });
    symlinkSync(packageDir, join(scope, 'dsh-reach'), 'junction');
    const startup = runCaptured(process.execPath, [join(ROOT, 'tests/support/packed-startup.ts')], consumer, {
      ...isolatedEnv(scratch),
      FIXTURE_KEY: 'fixture-secret',
      DSH_REACH_STATE_DIR: join(scratch, 'state'),
    });
    if (startup.status !== 0) throw new Error('发布包独立启动验收失败 ' + startup.stderr.slice(-900));
    console.log('Packed consumer: web_search passed with an unavailable optional provider');

    const normal = runDoctor(packageDir, join(scratch, 'normal'));
    const nProblems = normalProblems(normal, expectedName, expectedVersion);
    if (nProblems.length > 0) {
      throw new Error(`正常包 dshq 检查失败（score=${normal.score}）：\n- ${nProblems.join('\n- ')}\n${normal.stderr.slice(-500)}`);
    }

    mutateUnknownService(packageDir);
    const mutated = runDoctor(packageDir, join(scratch, 'mutated'));
    const caught = mutated.findings.some(
      (f) =>
        f.ruleId === 'graph/missing-service' && f.target === PROBE_SERVICE && f.severity === 'error' && f.evidenceStrength === 'observed',
    );
    if (!caught || mutated.exitCode === 0) {
      throw new Error(`未知服务变异未被拦截：exit=${mutated.exitCode} score=${mutated.score} findings=${JSON.stringify(mutated.findings)}`);
    }

    const hashAfter = createHash('sha256').update(readFileSync(tarball)).digest('hex');
    if (hashBefore !== hashAfter) throw new Error('检查过程中原始 tarball 被修改');
    console.log(`verify-dshq: passed (normal score=${normal.score} badge=${normal.badge}; mutated score=${mutated.score} rejected)`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
