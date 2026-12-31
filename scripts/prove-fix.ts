import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

function enforceLocalE2eGate() {
  if (process.env.DSH_LOCAL_E2E === '1') return;
  if (process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true') return;
  console.error(
    'LOCAL_E2E_BLOCKED (prove-fix)：按仓库规则，本机禁止运行 prove-fix 测试；验证请交由 GitHub Actions 远端执行。仅当主人明确要求本机复现时，显式设置环境变量 DSH_LOCAL_E2E=1 后重试。',
  );
  process.exit(78);
}

interface RevertedFile {
  readonly path: string;
  readonly absolute: string;
  readonly current: Buffer;
  readonly baseline: Buffer;
  readonly currentSha256: string;
}

type ProofStatus = 'proven' | 'not_proven' | 'broken';

interface ProofRecord {
  readonly schema: 'prove-fix-v1';
  readonly status: ProofStatus;
  readonly base: string;
  readonly tests: readonly string[];
  readonly grep: string;
  readonly revertedFiles: readonly string[];
  readonly withoutFixExit: number;
  readonly withFixExit: number;
  readonly restoredByteIdentical: boolean;
  readonly logs: { withoutFix: string; withFix: string };
  readonly hint: string;
}

function digest(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function repoRoot(): string {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 15_000 });
  if (result.status !== 0) throw new Error('当前目录不在 Git 仓库内；请在项目 worktree 根目录运行 pnpm prove-fix。');
  return resolve(result.stdout.trim());
}

function insideRepo(root: string, candidate: string): string {
  const rel = relative(root, candidate).replaceAll('\\', '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.startsWith('.git/') || rel.startsWith('.e2e/')) {
    throw new Error(`路径越界或属于内部目录：${candidate}；只允许传入仓库内需要还原验证的源文件。`);
  }
  return rel;
}

function collectValues(flag: string): string[] {
  const values: string[] = [];
  for (let index = 2; index < process.argv.length; index += 1) {
    if (process.argv[index] === flag) {
      const value = process.argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`参数 ${flag} 缺少取值；示例：${flag} <值>`);
      values.push(value);
    }
  }
  return values;
}

function optionValue(flag: string, fallback: string): string {
  const values = collectValues(flag);
  return values.length > 0 ? (values.at(-1) ?? fallback) : fallback;
}

function resolveBase(root: string, explicit: string | undefined): string {
  const candidates = explicit ? [explicit] : ['origin/main', 'HEAD~1'];
  for (const ref of candidates) {
    const check = spawnSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: root, encoding: 'utf8', timeout: 15_000 });
    if (check.status === 0) return (check.stdout ?? '').trim();
  }
  throw new Error(`找不到可用的基准提交（已尝试 ${candidates.join(', ')}）；请先用 --base <提交或分支> 显式指定含修复前代码的提交。`);
}

function showBaseline(root: string, base: string, rel: string): Buffer {
  const result = spawnSync('git', ['show', `${base}:${rel}`], { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 20_000 });
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
    throw new Error(`基准 ${base.slice(0, 12)} 中不存在文件 ${rel}；如果是全新文件，请改用删除该文件后运行的手动反向验证。`);
  }
  return result.stdout;
}

function runTargetTests(
  root: string,
  tests: readonly string[],
  grep: string,
  phase: 'without-fix' | 'with-fix',
): { code: number; logPath: string } {
  const outDir = join('.e2e', 'prove-fix', `${phase}-${process.pid}-${Date.now()}`);
  const logDir = join(root, outDir);
  mkdirSync(logDir, { recursive: true });
  const args = [join(root, 'scripts/e2e-run.ts'), '--target', 'logic', '--fast', '--no-cache', '--reporter', 'line', '--output', outDir];
  if (grep) args.push('--grep', grep);
  args.push(...tests);
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 900_000,
    windowsHide: true,
  });
  const logPath = join(logDir, 'run.log');
  writeFileSync(logPath, `${result.stdout ?? ''}\n${result.stderr ?? ''}\n`, 'utf8');
  return { code: result.error ? 1 : (result.status ?? 1), logPath };
}

function main(): number {
  const root = repoRoot();
  const tests = [...new Set(collectValues('--test').map((file) => insideRepo(root, resolve(root, file))))];
  const revertPaths = [...new Set(collectValues('--revert').map((file) => insideRepo(root, resolve(root, file))))];
  if (tests.length === 0 || revertPaths.length === 0) {
    console.log(
      '反向验证参数不全：必须同时提供 --test <测试文件>（可重复）与 --revert <修复的源文件>（可重复），建议附 --grep <测试名正则> --base <修复前提交>；工具会临时还原源文件确认测试报错，再恢复确认通过。',
    );
    return 1;
  }
  for (const rel of revertPaths) {
    if (rel.startsWith('tests/') || tests.includes(rel)) {
      console.log(
        `反向验证拒绝执行：--revert 包含测试或测试支撑文件 ${rel}；还原测试会造成假阴性，请只传 --revert 被修复的源码或脚本文件。`,
      );
      return 1;
    }
  }
  const base = resolveBase(root, optionValue('--base', '') || undefined);
  const grep = optionValue('--grep', '');
  const items: RevertedFile[] = revertPaths.map((rel) => {
    const absolute = join(root, rel);
    if (!existsSync(absolute)) throw new Error(`目标文件不存在：${rel}；请确认路径拼写正确。`);
    const current = readFileSync(absolute);
    const baseline = showBaseline(root, base, rel);
    if (digest(current) === digest(baseline)) {
      throw new Error(`文件 ${rel} 与基准 ${base.slice(0, 12)} 内容完全相同（说明未在该基准引入修改）；请改用更早的 --base 提交。`);
    }
    return { path: rel, absolute, current, baseline, currentSha256: digest(current) };
  });
  let withoutFixExit = 0;
  let restoredByteIdentical = true;
  let withoutLog = '';
  try {
    for (const item of items) writeFileSync(item.absolute, item.baseline);
    const without = runTargetTests(root, tests, grep, 'without-fix');
    withoutFixExit = without.code;
    withoutLog = without.logPath;
  } finally {
    for (const item of items) writeFileSync(item.absolute, item.current);
    restoredByteIdentical = items.every((item) => digest(readFileSync(item.absolute)) === item.currentSha256);
  }
  const withFix = runTargetTests(root, tests, grep, 'with-fix');
  const withFixExit = withFix.code;
  let status: ProofStatus = 'proven';
  let hint = '反向验证成立：去掉修复后测试按预期失败，恢复修复后测试通过；证据可直接附到 PR 验证记录。';
  if (withFixExit !== 0 || !restoredByteIdentical) {
    status = 'broken';
    hint = `恢复修复后测试仍失败（退出码 ${withFixExit}）${restoredByteIdentical ? '' : '，且文件字节校验不一致'}；请检查恢复内容与测试稳定性，日志：${withFix.logPath}`;
  } else if (withoutFixExit === 0) {
    status = 'not_proven';
    hint = `拿掉修复后测试仍然通过（退出码 0），说明该测试未咬住被测修复；请补强断言或调整 --grep 后重跑，日志：${withoutLog}`;
  }
  const record: ProofRecord = {
    schema: 'prove-fix-v1',
    status,
    base,
    tests,
    grep,
    revertedFiles: revertPaths,
    withoutFixExit,
    withFixExit,
    restoredByteIdentical,
    logs: { withoutFix: withoutLog, withFix: withFix.logPath },
    hint,
  };
  const proofDir = join(root, '.e2e', 'prove-fix');
  mkdirSync(proofDir, { recursive: true });
  const proofPath = join(proofDir, 'proof.json');
  writeFileSync(proofPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  console.log(
    `反向验证 ${status}：去修复退出码=${withoutFixExit}、加修复退出码=${withFixExit}、字节恢复=${restoredByteIdentical}；${hint}；证据：${proofPath}`,
  );
  return status === 'proven' ? 0 : status === 'not_proven' ? 1 : 2;
}

if (import.meta.main) {
  enforceLocalE2eGate();
  try {
    process.exitCode = main();
  } catch (error) {
    console.log(
      `反向验证中止：${error instanceof Error ? error.message : String(error)}；请用 git status / git diff 核对工作树文件后重试。`,
    );
    process.exitCode = 2;
  }
}
