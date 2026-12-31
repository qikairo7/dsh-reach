import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function enforceLocalE2eGate() {
  if (process.env.DSH_LOCAL_E2E === '1') return;
  if (process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true') return;
  console.error(
    'LOCAL_E2E_BLOCKED (test:changed)：按仓库规则，本机禁止执行 test:changed 测试计划；验证请交由 GitHub Actions 远端执行。仅当主人明确要求本机复现时，显式设置环境变量 DSH_LOCAL_E2E=1 后重试。',
  );
  process.exit(78);
}

interface SelectionPlan {
  readonly kind: 'docs' | 'module' | 'desktop' | 'full';
  readonly reason: string;
  readonly files: readonly string[];
  readonly testFiles: readonly string[];
  readonly extraTags: readonly string[];
  readonly targets: readonly string[];
  readonly fullGate: boolean;
  readonly commands: readonly string[][];
}

const CORE_SMOKE_FILES = ['tests/host-selection.e2e.ts', 'tests/public-cache-boundary.e2e.ts'];
const DESKTOP_TEST_FILES = ['tests/x-settings.e2e.ts', 'tests/settings.e2e.ts', 'tests/settings-interactions.e2e.ts'];

function normalize(value: string): string {
  return value.trim().replaceAll('\\', '/').replace(/^\.\//u, '');
}

function testBase(file: string): string {
  return (file.split('/').pop() ?? '').replace(/\.e2e\.ts$|\.[cm]?[jt]sx?$/u, '').toLowerCase();
}

function intersectExisting(candidates: readonly string[], allTests: ReadonlySet<string>): string[] {
  return [...new Set(candidates.filter((file) => allTests.has(file)))].sort();
}

function matchingByStem(stem: string, allTests: readonly string[]): string[] {
  const base = stem.toLowerCase();
  const token = base.split('-')[0] ?? base;
  return allTests.filter((file) => {
    const name = testBase(file);
    if (base.length < 3) return name === base || name.startsWith(base + '-') || name.includes('-' + base + '-');
    return token.length >= 3 && name.includes(token);
  });
}

function buildSelectionPlan(changedFiles: readonly string[], availableTests: readonly string[]): SelectionPlan {
  const files = [...new Set(changedFiles.map(normalize).filter(Boolean))].sort();
  const allTests = new Set(availableTests.map(normalize).filter((file) => /^tests\/[\w./-]+\.e2e\.ts$/u.test(file)));
  if (files.length === 0) {
    return {
      kind: 'docs',
      reason: '无文件差异，运行文档检查与冒烟测试确认基线',
      files,
      testFiles: [...CORE_SMOKE_FILES],
      extraTags: ['smoke'],
      targets: ['logic'],
      fullGate: false,
      commands: [],
    };
  }
  const isDoc = (file: string) => /^docs\/[^/]+\.md$/u.test(file) || /^(?:README(?:\.en)?|CHANGELOG)\.md$/u.test(file);
  if (files.every(isDoc)) {
    const logicTests = intersectExisting(CORE_SMOKE_FILES, allTests);
    return {
      kind: 'docs',
      reason: '仅修改说明文档，运行文档一致性检查与冒烟测试',
      files,
      testFiles: logicTests,
      extraTags: ['smoke'],
      targets: ['logic'],
      fullGate: false,
      commands: [['check:readme']],
    };
  }
  const directTests = files.filter((file) => /^tests\/[^/]+\.e2e\.ts$/u.test(file) && allTests.has(file));
  const nonTestFiles = files.filter((file) => !directTests.includes(file));
  const globalFallback =
    nonTestFiles.some((file) => !file.startsWith('src/')) ||
    nonTestFiles.some((file) => /^tests\//u.test(file) && !directTests.includes(file));
  if (globalFallback) {
    return {
      kind: 'full',
      reason: '改动涉及脚本、配置、CI、锁文件或测试支撑设施，回退全量验收',
      files,
      testFiles: [],
      extraTags: [],
      targets: ['logic', 'desktop'],
      fullGate: true,
      commands: [],
    };
  }
  if (nonTestFiles.length === 0 && directTests.length > 0) {
    return {
      kind: 'module',
      reason: '仅修改测试用例，运行这些测试文件及核心冒烟测试',
      files,
      testFiles: [...new Set([...directTests, ...CORE_SMOKE_FILES].filter((file) => allTests.has(file)))].sort(),
      extraTags: [],
      targets: ['logic'],
      fullGate: false,
      commands: [],
    };
  }
  const touchesClient = nonTestFiles.some((file) => file.startsWith('src/client/'));
  if (touchesClient) {
    const logicTests = intersectExisting(CORE_SMOKE_FILES, allTests);
    return {
      kind: 'desktop',
      reason: '改动涉及前端界面 src/client/，运行桌面设置页测试与核心冒烟测试',
      files,
      testFiles: [...new Set([...intersectExisting(DESKTOP_TEST_FILES, allTests), ...directTests, ...logicTests])].sort(),
      extraTags: ['smoke'],
      targets: ['desktop', 'logic'],
      fullGate: false,
      commands: [],
    };
  }
  const sourceFiles = nonTestFiles.filter((file) => file.startsWith('src/'));
  const related = new Set<string>(directTests);
  for (const file of sourceFiles) {
    const base = testBase(file);
    for (const candidate of matchingByStem(base, [...allTests])) related.add(candidate);
    if (file.startsWith('src/providers/')) {
      for (const candidate of CORE_SMOKE_FILES) if (allTests.has(candidate)) related.add(candidate);
    }
  }
  for (const candidate of CORE_SMOKE_FILES) if (allTests.has(candidate)) related.add(candidate);
  const selected = [...related].sort();
  if (selected.length === 0 || (sourceFiles.length === 0 && directTests.length === 0)) {
    return {
      kind: 'full',
      reason: '未找到与该改动目录对应的测试文件，安全回退全量验收',
      files,
      testFiles: [],
      extraTags: [],
      targets: ['logic', 'desktop'],
      fullGate: true,
      commands: [],
    };
  }
  return {
    kind: 'module',
    reason: '按改动源码或测试文件名映射相关测试，并附带核心冒烟测试',
    files,
    testFiles: selected,
    extraTags: [],
    targets: ['logic'],
    fullGate: false,
    commands: [],
  };
}

function resolveTargetsByFile(files: readonly string[], cwd: string): Map<string, Set<string>> {
  const byTarget = new Map<string, Set<string>>([
    ['logic', new Set()],
    ['desktop', new Set()],
  ]);
  if (files.length === 0) return byTarget;
  const cliPackage = JSON.parse(readFileSync(join(cwd, 'node_modules/e2e/package.json'), 'utf8')) as { bin: string | { e2e: string } };
  const binRel = typeof cliPackage.bin === 'string' ? cliPackage.bin : cliPackage.bin.e2e;
  const cliBin = join(cwd, 'node_modules/e2e', binRel);
  const listed = spawnSync(process.execPath, [cliBin, 'list', '--reporter', 'json', ...files], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  if (listed.status !== 0) throw new Error(`e2e list 预检失败：${(listed.stderr ?? '').slice(0, 200)}`);
  const pairs =
    (JSON.parse(listed.stdout) as { pairs?: Array<{ kind?: string; disposition?: string; file?: string; target?: string }> }).pairs ?? [];
  for (const pair of pairs) {
    if (pair.kind !== 'test' || (pair.disposition !== 'run' && pair.disposition !== undefined) || !pair.file || !pair.target) continue;
    byTarget.get(pair.target)?.add(normalize(pair.file));
  }
  return byTarget;
}

function buildCommands(plan: SelectionPlan, cwd: string): string[][] {
  if (plan.fullGate) return [['scripts/e2e-run.ts', '--output', '.e2e/test-selection/e2e-run']];
  const commands: string[][] = plan.commands.map((command) => [...command]);
  if (plan.kind === 'desktop') {
    const byTarget = resolveTargetsByFile(plan.testFiles, cwd);
    const desktop = [...(byTarget.get('desktop') ?? new Set<string>())].sort();
    const logic = [...(byTarget.get('logic') ?? new Set<string>())].sort();
    if (desktop.length > 0)
      commands.push(['scripts/e2e-run.ts', '--target', 'desktop', '--fast', '--output', '.e2e/test-selection/e2e-desktop', ...desktop]);
    if (logic.length > 0)
      commands.push(['scripts/e2e-run.ts', '--target', 'logic', '--fast', '--output', '.e2e/test-selection/e2e-logic', ...logic]);
    return commands;
  }
  const byTarget = resolveTargetsByFile(plan.testFiles, cwd);
  for (const target of ['logic', 'desktop'] as const) {
    const group = [...(byTarget.get(target) ?? new Set<string>())].sort();
    if (group.length === 0) continue;
    const args = ['scripts/e2e-run.ts', '--target', target, '--fast', '--output', `.e2e/test-selection/e2e-${target}`];
    if (plan.extraTags.length > 0 && target === 'logic') args.push('--tag', plan.extraTags.join(','));
    args.push(...group);
    commands.push(args);
  }
  if (commands.length === plan.commands.length) {
    return [['scripts/e2e-run.ts', '--output', '.e2e/test-selection/e2e-run']];
  }
  return commands;
}

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function changedFromGit(base: string): string[] {
  const diff = spawnSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8', timeout: 20_000 });
  if (diff.status !== 0) throw new Error(`无法读取相对 ${base} 的差异，请确认基准分支存在并已 fetch：${(diff.stderr ?? '').trim()}`);
  const untracked = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8', timeout: 20_000 });
  return [...(diff.stdout ?? '').split(/\r?\n/u), ...(untracked.stdout ?? '').split(/\r?\n/u)].map(normalize).filter(Boolean);
}

function runPlan(): void {
  const explicitFiles: string[] = [];
  for (let index = 2; index < process.argv.length; index += 1) {
    const token = process.argv[index] ?? '';
    if (token === '--base') {
      index += 1;
      continue;
    }
    if (token.startsWith('--')) continue;
    explicitFiles.push(token);
  }
  const base = argValue('--base') ?? 'origin/main';
  const files = explicitFiles.length > 0 ? explicitFiles.map(normalize) : changedFromGit(base);
  const available = globSync('tests/**/*.e2e.ts').map(normalize);
  const plan = buildSelectionPlan(files, available);
  const cwd = process.cwd();
  const commands = buildCommands(plan, cwd);
  const reportDir = process.env.DSH_TEST_SELECTION_DIR?.trim() || join('.e2e', 'test-selection');
  mkdirSync(reportDir, { recursive: true });
  const planPath = join(reportDir, 'plan.json');
  writeFileSync(planPath, JSON.stringify({ ...plan, commands }, null, 2) + '\n', 'utf8');
  const shouldRun = process.argv.includes('--run');
  if (!shouldRun) {
    console.log(
      `测试选择：${plan.kind}（变更文件 ${files.length} 个），${plan.reason}，计划执行 ${commands.length} 条命令；计划文件：${planPath}（加 --run 执行）`,
    );
    return;
  }
  enforceLocalE2eGate();
  const runDir = join(reportDir, 'runs');
  mkdirSync(runDir, { recursive: true });
  let failedIndex = -1;
  const codes: number[] = [];
  for (const [index, args] of commands.entries()) {
    const logPath = join(runDir, `step-${index}.log`);
    const commandArgs =
      args[0] === 'scripts/e2e-run.ts'
        ? ['scripts/dev-runtime.ts', 'node', ...args]
        : ['scripts/dev-runtime.ts', 'pnpm', 'run', args[0] ?? ''];
    const result = spawnSync(process.execPath, commandArgs, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 3_600_000,
      windowsHide: true,
    });
    const output = (result.stdout ?? '') + '\n' + (result.stderr ?? '');
    writeFileSync(logPath, output, 'utf8');
    const code = result.status ?? 1;
    codes.push(code);
    if (code !== 0 && failedIndex < 0) failedIndex = index;
  }
  const summaryPath = join(reportDir, 'last-run.json');
  writeFileSync(summaryPath, JSON.stringify({ kind: plan.kind, codes, failedIndex, commands }, null, 2) + '\n', 'utf8');
  if (failedIndex >= 0) {
    console.log(
      `按目录测试失败：${codes.filter((code) => code === 0).length}/${codes.length} 步通过，首个失败步骤 ${commands[failedIndex]?.join(' ')}；修法：打开日志查看失败测试并修复后重跑；日志：${join(runDir, `step-${failedIndex}.log`)}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`按目录测试通过：${codes.length}/${codes.length} 步全部成功，选择模式 ${plan.kind}；运行记录：${summaryPath}`);
}

if (import.meta.main) {
  try {
    runPlan();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
