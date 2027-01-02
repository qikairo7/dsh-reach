import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  E2E_RELEASE_TAGS,
  E2E_RUNTIME_PACKAGES,
  NPM_REGISTRY,
  TARGET_E2E_TEST,
  evaluateE2eGroup,
  offlineChannelProblems,
  type E2eReleaseTag,
  type E2eRuntimePackage,
  type ReleaseChannel,
  type VersionMap,
} from './dependency-channel-policy.ts';
import {
  clipped,
  copyRepository,
  createIsolation,
  resolveNpmExecutable,
  resultDetail,
  runProcess,
  type Isolation,
  type NpmExecutable,
} from './dependency-channel-sandbox.ts';
import { resolvePnpmExecutable, type PnpmExecutable } from './dev-runtime.ts';

const OUTER_TIMEOUT_MS = 45_000;
const INSTALL_TIMEOUT_MS = 12 * 60_000;
const TYPES_TIMEOUT_MS = 5 * 60_000;
const E2E_TIMEOUT_MS = 10 * 60_000;

interface StageResult {
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  detail?: string;
}

interface ChannelEvaluation {
  coherent: boolean;
  channel: ReleaseChannel | null;
  train: string | null;
  problems: string[];
}

interface ValidationReport {
  schemaVersion: 'dependency-channels-report-v1';
  generatedAt: string;
  registry: string;
  group: readonly string[];
  main: VersionMap;
  mainProblems: string[];
  tags: Record<E2eReleaseTag, Partial<Record<E2eRuntimePackage, string | null>>>;
  candidates: Record<E2eReleaseTag, ChannelEvaluation>;
  validation: {
    status: 'passed' | 'failed' | 'skipped';
    candidate: VersionMap | null;
    installed: Partial<Record<E2eRuntimePackage, string | null>>;
    stages: { install: StageResult; types: StageResult; e2e: StageResult };
    e2e: { target: string; selected: number; passed: number; failed: number };
  };
  isolation: { workspace: 'external-temp'; lifecycleScripts: 'disabled'; credentials: 'not-forwarded'; sharedCacheWrites: false };
  error?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordOf(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readMainVersions(root: string): VersionMap {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as unknown;
  if (!recordOf(manifest) || !recordOf(manifest.devDependencies)) throw new Error('package.json 缺少 devDependencies');
  const versions: VersionMap = {};
  for (const name of E2E_RUNTIME_PACKAGES) {
    const value = manifest.devDependencies[name];
    if (typeof value === 'string') versions[name] = value;
  }
  return versions;
}

async function queryPackageTags(
  npm: NpmExecutable,
  isolation: Isolation,
  name: E2eRuntimePackage,
): Promise<Record<E2eReleaseTag, string | null>> {
  const result = await runProcess(
    npm.command,
    [
      ...npm.prefix,
      'view',
      name,
      'dist-tags',
      '--json',
      `--registry=${NPM_REGISTRY}`,
      `--cache=${isolation.npmCache}`,
      `--userconfig=${isolation.userNpmrc}`,
      `--globalconfig=${isolation.globalNpmrc}`,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--update-notifier=false',
      '--fetch-retries=0',
      '--fetch-timeout=30000',
    ],
    { cwd: isolation.root, env: isolation.env, timeoutMs: OUTER_TIMEOUT_MS },
  );
  if (result.code !== 0 || result.timedOut) {
    throw new Error(`npm view ${name} dist-tags 失败（退出码 ${result.code}${result.timedOut ? '，超时' : ''}）：${resultDetail(result)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.out.trim());
  } catch {
    throw new Error(`npm view ${name} 返回了无效 JSON：${clipped(result.out)}`);
  }
  if (!recordOf(parsed)) throw new Error(`npm view ${name} 返回了非对象 dist-tags`);
  const tags = {} as Record<E2eReleaseTag, string | null>;
  for (const tag of E2E_RELEASE_TAGS) {
    const value = parsed[tag];
    tags[tag] = typeof value === 'string' && value !== '' ? value : null;
  }
  return tags;
}

function evaluationFor(tag: E2eReleaseTag, versions: VersionMap): ChannelEvaluation {
  const group = evaluateE2eGroup(versions);
  const problems = [...group.problems];
  const expected: ReleaseChannel = tag === 'latest' ? 'stable' : tag;
  if (group.channel !== undefined && group.channel !== expected) {
    problems.push(`${tag} 标签实际指向 ${group.channel} 通道，应为 ${expected}`);
  }
  return {
    coherent: problems.length === 0 && group.channel === expected,
    channel: group.channel ?? null,
    train: group.train ?? null,
    problems: [...new Set(problems)],
  };
}

function writeCandidateManifest(candidate: string, versions: VersionMap): void {
  const manifestPath = join(candidate, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
  if (!recordOf(manifest) || !recordOf(manifest.devDependencies)) throw new Error('隔离副本缺少 devDependencies');
  for (const name of E2E_RUNTIME_PACKAGES) {
    const version = versions[name];
    if (version === undefined) throw new Error(`缺少 ${name} 的 nightly 候选版本`);
    manifest.devDependencies[name] = version;
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

async function runStage(
  report: ValidationReport,
  name: 'install' | 'types' | 'e2e',
  pnpm: PnpmExecutable,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<void> {
  const started = Date.now();
  const result = await runProcess(pnpm.command, [...pnpm.prefix, ...args], { cwd, env, timeoutMs });
  const passed = result.code === 0 && !result.timedOut;
  report.validation.stages[name] = {
    status: passed ? 'passed' : 'failed',
    durationMs: Date.now() - started,
    ...(passed ? {} : { detail: resultDetail(result) }),
  };
  if (!passed) {
    throw new Error(`nightly 候选 ${name} 阶段失败（退出码 ${result.code}${result.timedOut ? '，超时' : ''}）：${resultDetail(result)}`);
  }
}

function verifyInstalledVersions(candidate: string, expected: VersionMap): Partial<Record<E2eRuntimePackage, string | null>> {
  const installed: Partial<Record<E2eRuntimePackage, string | null>> = {};
  for (const name of E2E_RUNTIME_PACKAGES) {
    const packagePath = join(candidate, 'node_modules', ...name.split('/'), 'package.json');
    if (!existsSync(packagePath)) {
      installed[name] = null;
      throw new Error(`隔离安装缺少 ${name}`);
    }
    const packageJson = JSON.parse(readFileSync(packagePath, 'utf8')) as unknown;
    const version = recordOf(packageJson) && typeof packageJson.version === 'string' ? packageJson.version : null;
    installed[name] = version;
    if (version !== expected[name]) {
      throw new Error(`隔离安装版本不匹配：${name} 期望 ${expected[name] ?? '缺失'}，实际 ${version ?? '缺失'}`);
    }
  }
  return installed;
}

function readE2eCounts(candidate: string): { selected: number; passed: number; failed: number } {
  const reportPath = join(candidate, '.e2e', 'run', 'report.json');
  if (!existsSync(reportPath)) throw new Error('定向 E2E 未生成 report.json');
  const document = JSON.parse(readFileSync(reportPath, 'utf8')) as unknown;
  if (!recordOf(document) || !recordOf(document.run) || !Array.isArray(document.run.results)) {
    throw new Error('定向 E2E 报告结构无效');
  }
  const results = document.run.results.filter((entry): entry is Record<string, unknown> => recordOf(entry) && entry.selected !== false);
  const targetResults = results.filter((entry) => {
    if (entry.file === TARGET_E2E_TEST) return true;
    return typeof entry.testId === 'string' && entry.testId.startsWith(`${TARGET_E2E_TEST}::`);
  });
  if (targetResults.length === 0 || targetResults.length !== results.length) {
    throw new Error(`定向 E2E 选择结果异常：期望仅 ${TARGET_E2E_TEST}`);
  }
  const passed = targetResults.filter((entry) => entry.status === 'passed').length;
  const failed = targetResults.length - passed;
  if (failed !== 0 || passed < 1) throw new Error(`定向 E2E 未全部通过：${passed}/${targetResults.length}`);
  if (process.platform === 'win32' && (passed !== 2 || targetResults.length !== 2)) {
    throw new Error(`Windows 定向 E2E 应为 2/2：实际 ${passed}/${targetResults.length}`);
  }
  if (typeof document.run.status === 'string' && document.run.status !== 'passed') {
    throw new Error(`定向 E2E 状态为 ${document.run.status}`);
  }
  return { selected: targetResults.length, passed, failed };
}

function snapshotMain(root: string) {
  return ['package.json', 'pnpm-lock.yaml'].map((file) => ({
    file,
    digest: createHash('sha256')
      .update(readFileSync(join(root, file)))
      .digest('hex'),
  }));
}

function assertMainUnchanged(root: string, before: ReturnType<typeof snapshotMain>): void {
  for (const entry of before) {
    const digest = createHash('sha256')
      .update(readFileSync(join(root, entry.file)))
      .digest('hex');
    if (digest !== entry.digest) throw new Error(`主线文件在隔离验证期间发生变化：${entry.file}`);
  }
}

function createReport(): ValidationReport {
  const emptyStage = (): StageResult => ({ status: 'skipped', durationMs: 0 });
  return {
    schemaVersion: 'dependency-channels-report-v1',
    generatedAt: new Date().toISOString(),
    registry: NPM_REGISTRY,
    group: E2E_RUNTIME_PACKAGES,
    main: {},
    mainProblems: [],
    tags: { latest: {}, beta: {}, nightly: {} },
    candidates: {
      latest: { coherent: false, channel: null, train: null, problems: [] },
      beta: { coherent: false, channel: null, train: null, problems: [] },
      nightly: { coherent: false, channel: null, train: null, problems: [] },
    },
    validation: {
      status: 'skipped',
      candidate: null,
      installed: {},
      stages: { install: emptyStage(), types: emptyStage(), e2e: emptyStage() },
      e2e: { target: TARGET_E2E_TEST, selected: 0, passed: 0, failed: 0 },
    },
    isolation: {
      workspace: 'external-temp',
      lifecycleScripts: 'disabled',
      credentials: 'not-forwarded',
      sharedCacheWrites: false,
    },
  };
}

async function execute(report: ValidationReport): Promise<void> {
  const root = resolve(process.cwd());
  const before = snapshotMain(root);
  const isolation = createIsolation(root);
  try {
    report.main = readMainVersions(root);
    report.mainProblems = offlineChannelProblems(report.main);
    const runtime = { command: process.execPath, directory: dirname(process.execPath), version: process.version.slice(1) };
    const pnpm = resolvePnpmExecutable(runtime, process.env);
    const npm = resolveNpmExecutable(process.env);
    for (const name of E2E_RUNTIME_PACKAGES) {
      const tags = await queryPackageTags(npm, isolation, name);
      for (const tag of E2E_RELEASE_TAGS) report.tags[tag][name] = tags[tag];
    }
    for (const tag of E2E_RELEASE_TAGS) {
      const versions: VersionMap = {};
      for (const name of E2E_RUNTIME_PACKAGES) {
        const value = report.tags[tag][name];
        if (typeof value === 'string') versions[name] = value;
      }
      report.candidates[tag] = evaluationFor(tag, versions);
    }
    if (report.mainProblems.length > 0) throw new Error(`main 通道策略失败：${report.mainProblems.join('；')}`);
    const invalid = E2E_RELEASE_TAGS.filter((tag) => !report.candidates[tag].coherent);
    if (invalid.length > 0) {
      const detail = invalid.flatMap((tag) => report.candidates[tag].problems.map((problem) => `${tag}: ${problem}`));
      throw new Error(`npm 标签组与通道不一致：${detail.join('；')}`);
    }
    const candidate: VersionMap = {};
    for (const name of E2E_RUNTIME_PACKAGES) {
      const version = report.tags.nightly[name];
      if (typeof version !== 'string') throw new Error(`缺少 ${name} 的 nightly 版本`);
      candidate[name] = version;
    }
    report.validation.candidate = candidate;
    await copyRepository(root, isolation.candidate, isolation.env);
    writeCandidateManifest(isolation.candidate, candidate);
    await runStage(
      report,
      'install',
      pnpm,
      [
        'install',
        '--no-frozen-lockfile',
        '--ignore-scripts',
        `--store-dir=${isolation.store}`,
        `--state-dir=${isolation.state}`,
        `--registry=${NPM_REGISTRY}`,
        `--npmrc-auth-file=${isolation.userNpmrc}`,
        '--reporter=append-only',
        '--color=false',
      ],
      isolation.candidate,
      isolation.env,
      INSTALL_TIMEOUT_MS,
    );
    report.validation.installed = verifyInstalledVersions(isolation.candidate, candidate);
    await runStage(report, 'types', pnpm, ['run', 'check:types'], isolation.candidate, isolation.env, TYPES_TIMEOUT_MS);
    await runStage(
      report,
      'e2e',
      pnpm,
      ['run', 'e2e', '--target', 'logic', '--workers', '1', TARGET_E2E_TEST],
      isolation.candidate,
      isolation.env,
      E2E_TIMEOUT_MS,
    );
    report.validation.e2e = { target: TARGET_E2E_TEST, ...readE2eCounts(isolation.candidate) };
    report.validation.status = 'passed';
  } finally {
    try {
      assertMainUnchanged(root, before);
    } finally {
      rmSync(isolation.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  }
}

function parseOptions(args: readonly string[]): { report?: string; summary?: string; help: boolean } {
  let report: string | undefined;
  let summary: string | undefined;
  let help = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--report' || arg === '--summary') {
      const value = args[index + 1];
      if (value === undefined || value === '') throw new Error(`${arg} 缺少路径`);
      if (arg === '--report') report = value;
      else summary = value;
      index += 1;
      continue;
    }
    throw new Error(`未知参数：${arg ?? ''}`);
  }
  return { ...(report === undefined ? {} : { report }), ...(summary === undefined ? {} : { summary }), help };
}

function renderMarkdown(report: ValidationReport): string {
  const cell = (value: string | null | undefined) => (value ?? '不可用').replaceAll('|', '\\|').replaceAll('\r', ' ').replaceAll('\n', ' ');
  const lines = [
    '## 依赖通道检查',
    '',
    `- 注册表：${report.registry}`,
    `- 生成时间：${report.generatedAt}`,
    `- 验证状态：${report.validation.status}`,
    '',
    '| 包 | main | latest | beta | nightly |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const name of E2E_RUNTIME_PACKAGES) {
    const values = report.tags;
    lines.push(
      `| ${name} | ${cell(report.main[name])} | ${cell(values.latest[name])} | ${cell(values.beta[name])} | ${cell(values.nightly[name])} |`,
    );
  }
  lines.push('');
  for (const tag of E2E_RELEASE_TAGS) {
    const candidate = report.candidates[tag];
    lines.push(
      `- ${tag}：coherent=${String(candidate.coherent)}，channel=${candidate.channel ?? 'unknown'}，train=${candidate.train ?? 'none'}${
        candidate.problems.length > 0 ? `，问题：${candidate.problems.join('；')}` : ''
      }`,
    );
  }
  if (report.validation.candidate !== null) {
    const versions = report.validation.candidate;
    lines.push('', `- nightly 候选：${E2E_RUNTIME_PACKAGES.map((name) => `${name}@${versions[name] ?? ''}`).join('，')}`);
  }
  lines.push(
    '',
    '| 验证阶段 | 结果 | 毫秒 |',
    '| --- | --- | --- |',
    ...(['install', 'types', 'e2e'] as const).map((name) => {
      const stage = report.validation.stages[name];
      return `| ${name} | ${stage.status} | ${stage.durationMs} |`;
    }),
  );
  if (report.validation.e2e.selected > 0) {
    lines.push(`- 定向 E2E：${report.validation.e2e.passed}/${report.validation.e2e.selected}（${report.validation.e2e.target}）`);
  }
  if (report.error !== undefined) lines.push('', `- 失败原因：${report.error}`);
  return lines.join('\n') + '\n';
}

function writeText(path: string, content: string): void {
  const target = resolve(path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let options: ReturnType<typeof parseOptions>;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
    options = { help: false };
  }
  if (options.help) {
    console.log('Usage: node scripts/dependency-channels.ts [--report <json>] [--summary <markdown>]');
  } else if (process.exitCode !== 1) {
    const report = createReport();
    try {
      await execute(report);
    } catch (error) {
      report.validation.status = 'failed';
      report.error = clipped(errorMessage(error));
      console.error(`dependency-channels failed: ${report.error}`);
      process.exitCode = 1;
    }
    const markdown = renderMarkdown(report);
    if (options.report !== undefined) writeText(options.report, JSON.stringify(report, null, 2) + '\n');
    if (options.summary !== undefined) writeText(options.summary, markdown);
    process.stdout.write(markdown);
  }
}
