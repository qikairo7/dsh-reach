import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '..');
const OFFLINE = join(ROOT, 'scripts/check-dependency-channels.ts');
const ONLINE = join(ROOT, 'scripts/dependency-channels.ts');
const WORKFLOW = join(ROOT, '.github/workflows/dependency-channels.yml');
const PACKAGES = ['e2e', '@e2e-dev/core', '@e2e-dev/html-reporter', '@e2e-dev/web'] as const;
const TARGET = 'tests/dev-runtime-process-cleanup.e2e.ts';
const BETA = {
  e2e: '0.27.0-beta.2',
  '@e2e-dev/core': '0.27.0-beta.2',
  '@e2e-dev/html-reporter': '0.0.5-beta.2',
  '@e2e-dev/web': '0.18.0-beta.2',
};
const NIGHTLY = {
  e2e: '0.27.0-nightly-20270102031210',
  '@e2e-dev/core': '0.27.0-nightly-20270102031210',
  '@e2e-dev/html-reporter': '0.0.5-nightly-20270102031210',
  '@e2e-dev/web': '0.18.0-nightly-20270102031210',
};
const LATEST = { e2e: '0.26.1', '@e2e-dev/core': '0.26.1', '@e2e-dev/html-reporter': '0.0.4', '@e2e-dev/web': '0.17.2' };

interface WorkflowStep {
  id?: string;
  uses?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  run?: string;
}

interface WorkflowView {
  on?: Record<string, unknown>;
  permissions?: Record<string, unknown>;
  jobs?: Record<string, { 'runs-on'?: string; steps?: WorkflowStep[] }>;
}

interface CallRecord {
  tool: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  manifest?: { devDependencies: Record<string, string> };
}

interface OnlineReport {
  schemaVersion: string;
  registry: string;
  main: Record<string, string>;
  tags: Record<string, Record<string, string | null>>;
  candidates: Record<string, { coherent: boolean; channel: string | null; train: string | null; problems: string[] }>;
  validation: {
    status: string;
    candidate: Record<string, string> | null;
    installed: Record<string, string | null>;
    stages: Record<string, { status: string; durationMs: number; detail?: string }>;
    e2e: { target: string; selected: number; passed: number; failed: number };
  };
  isolation: Record<string, unknown>;
  error?: string;
}

function run(script: string, cwd: string, args: readonly string[] = [], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: 90_000, windowsHide: true });
}

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'git failed');
}

function writeOfflineFixture(
  directory: string,
  versions: Record<string, string>,
  options: { lockSpecifiers?: Record<string, string>; lockVersions?: Record<string, string>; omitPackage?: string } = {},
): void {
  const devDependencies: Record<string, string> = {
    ...versions,
    react: '19.3.1',
    typescript: '7.1.2',
    '@ui-sdk/core': '0.1.0-beta.26',
  };
  const importer: Record<string, { specifier: string; version: string }> = {};
  const packages: Record<string, Record<string, never>> = {};
  for (const name of PACKAGES) {
    const version = versions[name] ?? '';
    importer[name] = {
      specifier: options.lockSpecifiers?.[name] ?? version,
      version: `${options.lockVersions?.[name] ?? version}(${name}@peer)`,
    };
    if (options.omitPackage !== name) packages[`${name}@${options.lockVersions?.[name] ?? version}`] = {};
  }
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'fixture', private: true, devDependencies }, null, 2) + '\n');
  const configDocument = { lockfileVersion: '9.0', importers: { '.': { configDependencies: {} } }, packages: {} };
  const projectDocument = { lockfileVersion: '9.0', importers: { '.': { devDependencies: importer } }, packages };
  writeFileSync(join(directory, 'pnpm-lock.yaml'), JSON.stringify(configDocument) + '\n---\n' + JSON.stringify(projectDocument) + '\n');
}

function createToolFixture(
  base: string,
  tags: Record<string, { latest: string; beta: string; nightly: string }>,
  mode: { failTypes?: boolean } = {},
) {
  const source = join(base, 'source');
  const runnerTemp = join(base, 'runner-temp');
  const outputs = join(base, 'outputs');
  const tools = join(base, 'tools');
  const pnpmPackage = join(tools, 'node_modules', 'corepack', 'dist');
  mkdirSync(runnerTemp, { recursive: true });
  mkdirSync(outputs, { recursive: true });
  mkdirSync(pnpmPackage, { recursive: true });
  writeOfflineFixture(source, BETA);
  git(source, ['init', '--quiet']);
  git(source, ['config', 'core.autocrlf', 'false']);
  git(source, ['add', 'package.json', 'pnpm-lock.yaml']);
  const callsPath = join(tools, 'calls.jsonl');
  writeFileSync(callsPath, '', 'utf8');
  writeFileSync(join(tools, 'tags.json'), JSON.stringify(tags));
  writeFileSync(join(tools, 'mode.json'), JSON.stringify(mode));
  writeFileSync(join(tools, 'package.json'), '{"type":"commonjs"}\n');
  const pnpmShim = join(tools, 'pnpm.cmd');
  writeFileSync(pnpmShim, '@echo off\r\n');
  const pnpmEntry = join(pnpmPackage, 'pnpm.js');
  writeFileSync(
    pnpmEntry,
    `const fs = require('node:fs');
const path = require('node:path');
const tools = ${JSON.stringify(tools)};
const calls = path.join(tools, 'calls.jsonl');
const args = process.argv.slice(2);
const cwd = process.cwd();
const mode = JSON.parse(fs.readFileSync(path.join(tools, 'mode.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
const record = (extra) => fs.appendFileSync(calls, JSON.stringify({ tool: 'pnpm', args, cwd, env: process.env, ...extra }) + '\\n');
if (args[0] === 'install') {
  record({ manifest });
  for (const [name, version] of Object.entries(manifest.devDependencies)) {
    if (!${JSON.stringify(PACKAGES)}.includes(name)) continue;
    const target = path.join(cwd, 'node_modules', ...name.split('/'));
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name, version }));
  }
  process.exit(0);
}
record({ manifest });
if (args[0] === 'run' && args[1] === 'check:types') process.exit(mode.failTypes ? 17 : 0);
if (args[0] === 'run' && args[1] === 'e2e') {
  fs.mkdirSync(path.join(cwd, '.e2e', 'run'), { recursive: true });
  const results = [1, 2].map((index) => ({
    file: ${JSON.stringify(TARGET)},
    testId: ${JSON.stringify(TARGET)} + '::case-' + index,
    selected: true,
    status: 'passed',
  }));
  fs.writeFileSync(path.join(cwd, '.e2e', 'run', 'report.json'), JSON.stringify({ schemaVersion: 'report-1', run: { status: 'passed', results } }));
  process.exit(0);
}
process.exit(19);
`,
  );
  const npmEntry = join(tools, 'fake-npm.cjs');
  writeFileSync(
    npmEntry,
    `const fs = require('node:fs');
const path = require('node:path');
const tools = ${JSON.stringify(tools)};
const args = process.argv.slice(2);
const tags = JSON.parse(fs.readFileSync(path.join(tools, 'tags.json'), 'utf8'));
fs.appendFileSync(path.join(tools, 'calls.jsonl'), JSON.stringify({ tool: 'npm', args, cwd: process.cwd(), env: process.env }) + '\\n');
if (!args[1] || !tags[args[1]]) process.exit(2);
process.stdout.write(JSON.stringify(tags[args[1]]));
`,
  );
  return { source, runnerTemp, outputs, tools, pnpmShim, npmEntry, callsPath };
}

function readCalls(path: string): CallRecord[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CallRecord);
}

test.describe('依赖更新通道', { platforms: ['node'], tags: ['smoke', 'integration', 'governance'] }, () => {
  test('离线检查通过当前主线并允许同通道 beta 组更新与其他依赖变更', () => {
    const current = run(OFFLINE, ROOT);
    expect(current.status, current.stderr).toBe(0);
    expect(current.stdout).toContain('check-dependency-channels: passed');
    const directory = mkdtempSync(join(tmpdir(), 'dsh-channel-offline-'));
    try {
      writeOfflineFixture(directory, BETA);
      const before = [readFileSync(join(directory, 'package.json'), 'utf8'), readFileSync(join(directory, 'pnpm-lock.yaml'), 'utf8')];
      const baseline = run(OFFLINE, directory);
      expect(baseline.status, baseline.stderr).toBe(0);
      const beta3 = {
        e2e: '0.27.0-beta.3',
        '@e2e-dev/core': '0.27.0-beta.3',
        '@e2e-dev/html-reporter': '0.0.5-beta.3',
        '@e2e-dev/web': '0.18.0-beta.3',
      };
      writeOfflineFixture(directory, beta3);
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
      manifest.devDependencies.typescript = '9.9.9-nightly-20260101000000';
      writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
      const updated = run(OFFLINE, directory);
      expect(updated.status, updated.stderr).toBe(0);
      expect([readFileSync(join(directory, 'package.json'), 'utf8'), readFileSync(join(directory, 'pnpm-lock.yaml'), 'utf8')]).not.toEqual(
        before,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('离线检查拒绝混用、nightly 主线升级、beta 序列分裂、锁文件漂移与范围版本', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-channel-reject-'));
    try {
      const mixed = { ...BETA, e2e: LATEST.e2e };
      writeOfflineFixture(directory, mixed);
      const mixedResult = run(OFFLINE, directory);
      expect(mixedResult.status).toBe(1);
      expect(mixedResult.stderr).toContain('通道混用');

      writeOfflineFixture(directory, NIGHTLY);
      const nightlyResult = run(OFFLINE, directory);
      expect(nightlyResult.status).toBe(1);
      expect(nightlyResult.stderr).toContain('main 禁止升级到 nightly');

      writeOfflineFixture(directory, { ...BETA, '@e2e-dev/web': '0.18.0-beta.3' });
      const splitResult = run(OFFLINE, directory);
      expect(splitResult.status).toBe(1);
      expect(splitResult.stderr).toContain('beta 组版本不一致');

      const beta3 = {
        ...BETA,
        e2e: '0.27.0-beta.3',
        '@e2e-dev/core': '0.27.0-beta.3',
        '@e2e-dev/html-reporter': '0.0.5-beta.3',
        '@e2e-dev/web': '0.18.0-beta.3',
      };
      writeOfflineFixture(directory, beta3, { lockVersions: BETA });
      const drift = run(OFFLINE, directory);
      expect(drift.status).toBe(1);
      expect(drift.stderr).toContain('锁定版本与 package.json 不一致');

      writeOfflineFixture(directory, beta3, { omitPackage: '@e2e-dev/web' });
      const missing = run(OFFLINE, directory);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('pnpm-lock.yaml 缺少 @e2e-dev/web@0.18.0-beta.3');

      writeOfflineFixture(directory, { ...BETA, e2e: '^0.27.0-beta.2' });
      const rangeResult = run(OFFLINE, directory);
      expect(rangeResult.status).toBe(1);
      expect(rangeResult.stderr).toContain('不支持的版本格式');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('工作流每日与手动触发且只读、固定 action SHA、无凭据和共享缓存', () => {
    const raw = readFileSync(WORKFLOW, 'utf8');
    const workflow = parse(raw) as WorkflowView;
    expect(Object.keys(workflow.on ?? {})).toEqual(expect.arrayContaining(['schedule', 'workflow_dispatch']));
    expect(Object.keys(workflow.on ?? {})).not.toContain('pull_request');
    const schedule = workflow.on?.schedule as Array<{ cron?: string }> | undefined;
    expect(schedule).toHaveLength(1);
    expect(schedule?.[0]?.cron).toMatch(/^\d+ \d+ \* \* \*$/u);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(raw).not.toMatch(/secrets\.|github\.token/iu);
    expect(raw).not.toContain('actions/cache');
    const jobs = Object.values(workflow.jobs ?? {});
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.['runs-on']).toBe('windows-latest');
    const steps = jobs.flatMap((job) => job.steps ?? []);
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/u);
    expect(checkout?.with).toMatchObject({ 'persist-credentials': false, 'fetch-depth': 1 });
    const actionSteps = steps.filter((step) => step.uses !== undefined);
    expect(actionSteps.length).toBeGreaterThanOrEqual(3);
    for (const step of actionSteps) expect(step.uses).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u);
    expect(steps.some((step) => step.uses?.toLowerCase().startsWith('pnpm/setup'))).toBe(false);
    expect(steps.some((step) => step.uses?.toLowerCase().startsWith('actions/cache'))).toBe(false);
    const setupNode = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
    expect(setupNode?.uses).toBe('actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce');
    expect(setupNode?.with).toEqual({ 'node-version-file': '.node-version', 'package-manager-cache': false });
    const bootstrap = steps.find((step) => step.run?.includes('node scripts/bootstrap-dependency-pnpm.ts'));
    expect(bootstrap?.id).toBe('pnpm');
    expect(bootstrap?.run).toContain('$pnpm = & node scripts/bootstrap-dependency-pnpm.ts --destination (Join-Path $env:RUNNER_TEMP ');
    expect(bootstrap?.run).toContain('if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }');
    expect(bootstrap?.run).toContain('"pnpm-bin=$pnpm" | Out-File -FilePath $env:GITHUB_OUTPUT');
    expect(bootstrap?.run).not.toContain('PNPM_BIN');
    const audit = steps.find((step) => step.run?.includes('node scripts/dependency-channels.ts'));
    expect(audit?.run).toContain('--report');
    expect(audit?.run).toContain('--summary');
    expect(audit?.env?.PNPM_BIN).toBe('${{ steps.pnpm.outputs.pnpm-bin }}');
    const upload = steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/u);
  });

  test('在线审计按精确 nightly 组在隔离副本安装、类型检查与 E2E，并剥离凭据且不写主线', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-channel-online-'));
    const sentinel = 'SENTINEL_CREDENTIAL_7f3a';
    try {
      const fixture = createToolFixture(directory, {
        e2e: { latest: LATEST.e2e, beta: BETA.e2e, nightly: NIGHTLY.e2e },
        '@e2e-dev/core': { latest: LATEST['@e2e-dev/core'], beta: BETA['@e2e-dev/core'], nightly: NIGHTLY['@e2e-dev/core'] },
        '@e2e-dev/html-reporter': {
          latest: LATEST['@e2e-dev/html-reporter'],
          beta: BETA['@e2e-dev/html-reporter'],
          nightly: NIGHTLY['@e2e-dev/html-reporter'],
        },
        '@e2e-dev/web': { latest: LATEST['@e2e-dev/web'], beta: BETA['@e2e-dev/web'], nightly: NIGHTLY['@e2e-dev/web'] },
      });
      const reportPath = join(fixture.outputs, 'report.json');
      const summaryPath = join(fixture.outputs, 'report.md');
      const before = [
        readFileSync(join(fixture.source, 'package.json'), 'utf8'),
        readFileSync(join(fixture.source, 'pnpm-lock.yaml'), 'utf8'),
      ];
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        RUNNER_TEMP: fixture.runnerTemp,
        npm_execpath: fixture.npmEntry,
        PNPM_BIN: fixture.pnpmShim,
        NODE_AUTH_TOKEN: sentinel,
        NPM_TOKEN: sentinel,
        GITHUB_TOKEN: sentinel,
        MY_PRIVATE_TOKEN: sentinel,
        TYPESAFE_AI_API_KEY: sentinel,
        COREPACK_NPM_REGISTRY: 'https://invalid.example',
      };
      const result = run(ONLINE, fixture.source, ['--report', reportPath, '--summary', summaryPath], env);
      expect(result.status, result.stderr).toBe(0);
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as OnlineReport;
      expect(report.schemaVersion).toBe('dependency-channels-report-v1');
      expect(report.registry).toBe('https://registry.npmjs.org');
      expect(report.main).toMatchObject(BETA);
      expect(report.tags.latest).toMatchObject(LATEST);
      expect(report.tags.beta).toMatchObject(BETA);
      expect(report.tags.nightly).toMatchObject(NIGHTLY);
      for (const tag of ['latest', 'beta', 'nightly'])
        expect(report.candidates[tag]?.coherent, JSON.stringify(report.candidates[tag])).toBe(true);
      expect(report.validation.status).toBe('passed');
      expect(report.validation.candidate).toMatchObject(NIGHTLY);
      expect(report.validation.installed).toMatchObject(NIGHTLY);
      expect(report.validation.stages.install?.status).toBe('passed');
      expect(report.validation.stages.types?.status).toBe('passed');
      expect(report.validation.stages.e2e?.status).toBe('passed');
      expect(report.validation.e2e).toEqual({ target: TARGET, selected: 2, passed: 2, failed: 0 });
      expect(report.isolation).toEqual({
        workspace: 'external-temp',
        lifecycleScripts: 'disabled',
        credentials: 'not-forwarded',
        sharedCacheWrites: false,
      });
      const summary = readFileSync(summaryPath, 'utf8');
      expect(summary).toContain('nightly 候选');
      expect(summary).toContain('2/2');
      const calls = readCalls(fixture.callsPath);
      const npmCalls = calls.filter((call) => call.tool === 'npm');
      const pnpmCalls = calls.filter((call) => call.tool === 'pnpm');
      expect(npmCalls).toHaveLength(4);
      for (const call of npmCalls) {
        expect(call.args).toEqual(
          expect.arrayContaining(['view', 'dist-tags', '--json', '--registry=https://registry.npmjs.org', '--ignore-scripts']),
        );
      }
      expect(pnpmCalls.map((call) => call.args.slice(0, 2))).toEqual([
        ['install', '--no-frozen-lockfile'],
        ['run', 'check:types'],
        ['run', 'e2e'],
      ]);
      const install = pnpmCalls[0];
      const types = pnpmCalls[1];
      const e2e = pnpmCalls[2];
      expect(install?.cwd).not.toBe(fixture.source);
      expect(types?.cwd).toBe(install?.cwd);
      expect(e2e?.cwd).toBe(install?.cwd);
      expect(install?.args).toEqual(
        expect.arrayContaining(['--ignore-scripts', '--no-frozen-lockfile', '--registry=https://registry.npmjs.org']),
      );
      expect(install?.manifest?.devDependencies).toMatchObject(NIGHTLY);
      expect(install?.manifest?.devDependencies.react).toBe('19.3.1');
      const isolationRoot = resolve(install?.cwd ?? '', '..');
      expect(install?.args).toEqual(
        expect.arrayContaining([`--store-dir=${join(isolationRoot, 'pnpm-store')}`, `--state-dir=${join(isolationRoot, 'pnpm-state')}`]),
      );
      expect(e2e?.args).toEqual(['run', 'e2e', '--target', 'logic', '--workers', '1', TARGET]);
      for (const call of calls) {
        expect(JSON.stringify(call.env)).not.toContain(sentinel);
        expect(Object.keys(call.env).filter((key) => /(?:token|secret|password|credential|api_key)/iu.test(key))).toEqual([]);
      }
      for (const call of pnpmCalls) {
        expect(call.env.HOME).toContain(isolationRoot);
        expect(call.env.npm_config_cache).toContain(isolationRoot);
        expect(call.env.COREPACK_HOME).toContain(isolationRoot);
      }
      expect(readFileSync(join(fixture.source, 'package.json'), 'utf8')).toBe(before[0]);
      expect(readFileSync(join(fixture.source, 'pnpm-lock.yaml'), 'utf8')).toBe(before[1]);
      expect(existsSync(join(fixture.source, 'node_modules'))).toBe(false);
      expect(existsSync(join(fixture.source, '.e2e'))).toBe(false);
      expect(readdirSync(fixture.runnerTemp)).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('在线审计拒绝不一致 nightly 组且不调用 pnpm，阶段失败仍写出失败报告', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-channel-fail-'));
    try {
      const tags = {
        e2e: { latest: LATEST.e2e, beta: BETA.e2e, nightly: NIGHTLY.e2e },
        '@e2e-dev/core': { latest: LATEST['@e2e-dev/core'], beta: BETA['@e2e-dev/core'], nightly: NIGHTLY['@e2e-dev/core'] },
        '@e2e-dev/html-reporter': {
          latest: LATEST['@e2e-dev/html-reporter'],
          beta: BETA['@e2e-dev/html-reporter'],
          nightly: NIGHTLY['@e2e-dev/html-reporter'],
        },
        '@e2e-dev/web': { latest: LATEST['@e2e-dev/web'], beta: BETA['@e2e-dev/web'], nightly: '0.18.0-nightly-20270102031211' },
      };
      const fixture = createToolFixture(join(directory, 'mismatch'), tags);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        RUNNER_TEMP: fixture.runnerTemp,
        npm_execpath: fixture.npmEntry,
        PNPM_BIN: fixture.pnpmShim,
      };
      const reportPath = join(fixture.outputs, 'report.json');
      const mismatch = run(ONLINE, fixture.source, ['--report', reportPath], env);
      expect(mismatch.status).toBe(1);
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as OnlineReport;
      expect(report.validation.status).toBe('failed');
      expect(report.error).toContain('标签组与通道不一致');
      expect(report.validation.candidate).toBeNull();
      expect(readCalls(fixture.callsPath).some((call) => call.tool === 'pnpm')).toBe(false);
      expect(readdirSync(fixture.runnerTemp)).toEqual([]);

      const failing = createToolFixture(join(directory, 'stage'), tags, { failTypes: true });
      const coherentTags = { ...tags, '@e2e-dev/web': { ...tags['@e2e-dev/web'], nightly: NIGHTLY['@e2e-dev/web'] } };
      writeFileSync(join(failing.tools, 'tags.json'), JSON.stringify(coherentTags));
      const failingEnv: NodeJS.ProcessEnv = {
        ...process.env,
        RUNNER_TEMP: failing.runnerTemp,
        npm_execpath: failing.npmEntry,
        PNPM_BIN: failing.pnpmShim,
      };
      const failingReportPath = join(failing.outputs, 'report.json');
      const failed = run(ONLINE, failing.source, ['--report', failingReportPath], failingEnv);
      expect(failed.status).toBe(1);
      const failedReport = JSON.parse(readFileSync(failingReportPath, 'utf8')) as OnlineReport;
      expect(failedReport.validation.status).toBe('failed');
      expect(failedReport.validation.stages.install?.status).toBe('passed');
      expect(failedReport.validation.stages.types?.status).toBe('failed');
      expect(failedReport.validation.stages.e2e?.status).toBe('skipped');
      const failingCalls = readCalls(failing.callsPath).filter((call) => call.tool === 'pnpm');
      expect(failingCalls.map((call) => call.args.slice(0, 2))).toEqual([
        ['install', '--no-frozen-lockfile'],
        ['run', 'check:types'],
      ]);
      expect(readdirSync(failing.runnerTemp)).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
