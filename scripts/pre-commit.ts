import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instructionFileProblems, ruleDocumentProblems, withFix } from './rule-docs.ts';

type Violation = { id: string; location: string; message: string; fix: string };

const MAX_SOURCE_LINES = 1500;
const MAX_TOTAL_LINES = 4500;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const GENERATED_TARGETS = new Set(['docs/configuration.md', 'docs/configuration.en.md', 'docs/dependencies.md', 'docs/engineering.md']);

const LOCK_AND_GENERATED = new Set([...GENERATED_TARGETS, 'pnpm-lock.yaml', '.github/THIRD_PARTY_NOTICES.md']);

const GENERATION_GROUPS = [
  {
    id: 'generated/config-reference',
    sources: [
      'src/settings.ts',
      'src/settingsSpec.ts',
      'src/client/locale.ts',
      'src/client/locale-zh.ts',
      'src/client/catalog.ts',
      'scripts/config-reference.ts',
    ],
    targets: ['docs/configuration.md', 'docs/configuration.en.md'],
    script: 'config-reference.ts',
    args: ['--write'],
  },
  {
    id: 'generated/readme',
    sources: ['package.json', 'src/catalog.ts', 'src/settings.ts', 'scripts/check-readme.ts'],
    targets: ['README.md', 'README.en.md'],
    script: 'check-readme.ts',
    args: ['--write'],
  },
  {
    id: 'generated/dependencies',
    sources: ['package.json', 'pnpm-lock.yaml', 'scripts/dependency-reference.ts'],
    targets: ['docs/dependencies.md'],
    script: 'dependency-reference.ts',
    args: ['--write'],
  },
  {
    id: 'generated/engineering',
    sources: ['scripts/check-standards.ts', 'config/coverage.ts', 'scripts/engineering-reference.ts'],
    targets: ['docs/engineering.md'],
    script: 'engineering-reference.ts',
    args: ['--write'],
  },
] as const;

const require = createRequire(import.meta.url);

function git(args: readonly string[], cwd = process.cwd()): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', '--no-optional-locks', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
}

function spawn(cmd: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  return spawnSync(cmd, [...args], {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    timeout: 120_000,
  });
}

function installHooks(auto: boolean): void {
  const probe = spawn('git', ['rev-parse', '--is-inside-work-tree']);
  if (probe.status !== 0 || probe.stdout.trim() !== 'true') {
    if (auto) return;
    console.error('hooks/install: 当前目录不在 Git 工作树内；修法：在仓库根目录运行 pnpm hooks:install');
    process.exitCode = 1;
    return;
  }
  if (auto && (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true')) return;
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const hook = join(root, '.githooks', 'pre-commit');
  if (!existsSync(hook)) {
    if (auto) return;
    console.error(`pre-commit/install: 缺少 ${hook}；修法：确认当前分支包含已跟踪的 .githooks/pre-commit 后再运行 pnpm hooks:install`);
    process.exitCode = 1;
    return;
  }
  const current = (spawn('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root }).stdout ?? '').trim();
  if (current !== '.githooks') git(['config', '--local', 'core.hooksPath', '.githooks'], root);
  if (!auto) console.log(`hooks: core.hooksPath=${git(['config', '--local', '--get', 'core.hooksPath'], root).trim()}`);
}

function resolveBase(root: string): string {
  const merging = spawn('git', ['rev-parse', '--verify', 'MERGE_HEAD'], { cwd: root });
  if (merging.status === 0 && /^[0-9a-f]{40}$/mu.test(merging.stdout.trim())) {
    const target = merging.stdout.trim();
    const isMainlineSync = spawn('git', ['merge-base', '--is-ancestor', target, 'origin/main'], { cwd: root }).status === 0;
    return isMainlineSync ? target : git(['rev-parse', 'HEAD'], root).trim();
  }
  const head = spawn('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root });
  if (head.status !== 0) return EMPTY_TREE;
  const remote = spawn('git', ['merge-base', 'HEAD', 'origin/main'], { cwd: root });
  if (remote.status === 0 && /^[0-9a-f]{40}$/mu.test(remote.stdout.trim())) return remote.stdout.trim();
  const branch = spawn('git', ['merge-base', 'HEAD', 'main'], { cwd: root });
  if (branch.status === 0 && /^[0-9a-f]{40}$/mu.test(branch.stdout.trim())) return branch.stdout.trim();
  return git(['rev-parse', 'HEAD'], root).trim();
}

function stagedEntries(root: string): Array<{ status: string; path: string }> {
  const fields = git(['diff', '--cached', '--name-status', '--find-renames', '-z'], root).split('\0');
  const entries: Array<{ status: string; path: string }> = [];
  for (let i = 0; fields[i];) {
    const status = fields[i++] ?? '';
    const previous = fields[i++] ?? '';
    const path = status.startsWith('R') ? (fields[i++] ?? previous) : previous;
    entries.push({ status, path });
  }
  return entries;
}

function checkMergeIntegrity(root: string, violations: Violation[]): void {
  if (git(['ls-files', '-u', '-z'], root).length > 0) {
    violations.push({
      id: 'merge/unresolved',
      location: 'index',
      message: '索引中仍存在未合并的冲突路径',
      fix: '手动解决冲突文件后重新 git add 对应文件再提交',
    });
  }
  const diff = git(['diff', '--cached', '--no-color', '--unified=0', '--diff-filter=ACMR'], root);
  const opens = new Set<string>();
  const closes = new Set<string>();
  let current = '';
  for (const line of diff.split(/\r?\n/u)) {
    const header = /^\+\+\+ b\/(.+)$/u.exec(line);
    if (header) current = header[1] ?? '';
    else if (/^\+<{7}(?:\s|$)/u.test(line)) opens.add(current);
    else if (/^\+>{7}(?:\s|$)/u.test(line)) closes.add(current);
  }
  for (const path of opens) {
    if (!closes.has(path)) continue;
    violations.push({
      id: 'merge/conflict-markers',
      location: path,
      message: '暂存文件同时包含 <<<<<<< 与 >>>>>>> 冲突标记',
      fix: '清除残留冲突标记并确认最终内容后重新 git add',
    });
  }
}

function indexFile(path: string, root: string): string {
  return git(['show', `:${path}`], root);
}

function isSensitivePath(path: string): boolean {
  return /(?:^|\/)\.env(?:\..+)?$|\.(?:pem|key|p12|pfx)$|(?:^|\/)(?:credentials|secrets?)\.(?:json|ya?ml|txt)$/iu.test(path);
}

const FALLBACK_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk[-_](?:live|proj|ant|svcacct)[-_][A-Za-z0-9_-]{20,}\b/u,
  /\bsk-[A-Za-z0-9]{32,}\b/u,
  /\b(?:github_pat_[A-Za-z0-9_]{40,}|gh[pousr]_[A-Za-z0-9]{36,})\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u,
];

function runFallbackSecretScan(root: string, entries: readonly { status: string; path: string }[], violations: Violation[]): void {
  const files = entries.filter((entry) => entry.status !== 'D').map((entry) => entry.path);
  if (!files.length) return;
  const diff = git(['diff', '--cached', '--no-color', '--unified=0', '--diff-filter=ACMR', '--', ...files], root);
  let currentFile = '';
  let lineNumber = 0;
  const found: string[] = [];
  for (const line of diff.split(/\r?\n/u)) {
    const header = /^\+\+\+ b\/(.+)$/u.exec(line);
    if (header) {
      currentFile = header[1] ?? '';
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      lineNumber = Number(hunk[1]);
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const body = line.slice(1);
    for (const pattern of FALLBACK_SECRET_PATTERNS) {
      if (pattern.test(body)) {
        found.push(`${currentFile}:${lineNumber} ${pattern.source.slice(0, 18)}...`);
        break;
      }
    }
    lineNumber += 1;
  }
  if (found.length > 0) {
    violations.push({
      id: 'secret/gitleaks',
      location: 'index',
      message: `暂存改动命中内置密钥特征兜底扫描（${found.slice(0, 3).join('；')}）`,
      fix: '移除暂存的密钥/Cookie 内容后重新 git add；若是真实凭据已泄露请立即轮换；本地安装 gitleaks 可做全量规则扫描',
    });
  }
}

function runGitleaks(root: string, entries: readonly { status: string; path: string }[], violations: Violation[]): void {
  const version = spawn('gitleaks', ['version']);
  if (version.error || version.status !== 0) {
    runFallbackSecretScan(root, entries, violations);
    return;
  }
  const reportDir = mkdtempSync(join(tmpdir(), 'dsh-gitleaks-'));
  const reportPath = join(reportDir, 'gitleaks.json');
  const result = spawn(
    'gitleaks',
    [
      'git',
      '--staged',
      '--redact=100',
      '--no-banner',
      '--ignore-gitleaks-allow',
      '--report-format=json',
      `--report-path=${reportPath}`,
      '.',
    ],
    { cwd: root },
  );
  if (result.status !== 0) {
    let summary = 'gitleaks 非零退出';
    try {
      const rows = JSON.parse(readFileSync(reportPath, 'utf8')) as Array<{
        File?: string;
        StartLine?: number;
        RuleID?: string;
        Description?: string;
      }>;
      if (rows.length)
        summary = rows
          .slice(0, 3)
          .map((r) => `${r.File ?? '?'}:${r.StartLine ?? '?'} ${r.Description || r.RuleID || 'leak'}`)
          .join('；');
    } catch {
      void 0;
    }
    rmSync(reportDir, { recursive: true, force: true });
    violations.push({
      id: 'secret/gitleaks',
      location: 'index',
      message: `暂存改动命中密钥扫描规则（${summary}）`,
      fix: '移除暂存的密钥/Cookie 内容后重新 git add；若是真实凭据已泄露请立即轮换（可用 gitleaks git --staged --redact 复现）',
    });
  } else {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

function checkRuleAndSecretFiles(root: string, entries: readonly { status: string; path: string }[], violations: Violation[]): void {
  for (const { status, path } of entries) {
    if (status === 'D') continue;
    if (isSensitivePath(path)) {
      violations.push({
        id: 'secret/file-name',
        location: path,
        message: '敏感配置或密钥文件不得提交入库',
        fix: `执行 git restore --staged -- ${path} 取消暂存，改用环境变量或 DSH 凭据引用，并确认 .gitignore 覆盖该文件`,
      });
      continue;
    }
    const looksRule =
      /\.md$/iu.test(path) ||
      /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)(?:\..+)?$/iu.test(path) ||
      /(?:^|\/)(?:\.cursorrules|\.cursor\/rules\/)/iu.test(path);
    if (!looksRule) continue;
    const content = indexFile(path, root);
    const ruleIssues = instructionFileProblems(path);
    const found = ruleIssues.length ? ruleIssues : ruleDocumentProblems(path, content);
    for (const item of found) {
      const [location = path, rest] = item.includes('；修法：') ? item.split('；修法：', 2) : [item, ''];
      const parts = location.split(' ');
      violations.push({
        id: 'rules/document',
        location: parts[0] ?? path,
        message: parts.slice(1).join(' '),
        fix: rest || '按提示修改后重新 git add',
      });
    }
  }
}

function withIndexSnapshot(root: string, run: (snapshot: string) => void): void {
  const snapshot = mkdtempSync(join(tmpdir(), 'dsh-precommit-index-'));
  const junction = join(snapshot, 'node_modules');
  try {
    execFileSync('git', ['checkout-index', '-a', '--prefix=' + snapshot.replaceAll('\\', '/') + '/'], {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (existsSync(join(root, 'node_modules'))) symlinkDir(join(root, 'node_modules'), junction);
    run(snapshot);
  } finally {
    if (existsSync(junction)) {
      try {
        rmdirSync(junction);
      } catch {
        void 0;
      }
    }
    if (snapshot.startsWith(tmpdir()) && snapshot.includes('dsh-precommit-index-')) rmSync(snapshot, { recursive: true, force: true });
  }
}

function symlinkDir(target: string, link: string): void {
  symlinkSync(target, link, 'junction');
}

function checkGeneratedAndFormat(
  root: string,
  entries: readonly { status: string; path: string }[],
  violations: Violation[],
  details: string[],
): void {
  const stagedPaths = new Set(entries.filter((entry) => entry.status !== 'D').map((entry) => entry.path));
  const touched = new Set(entries.map((entry) => entry.path));
  const groups = GENERATION_GROUPS.filter(
    (group) => group.targets.some((t) => touched.has(t)) || group.sources.some((s) => touched.has(s)),
  );
  const prettierFiles = [...stagedPaths].filter((p) => /\.(?:tsx?|json|md|ya?ml|css)$/iu.test(p) && p !== 'pnpm-lock.yaml');
  if (!groups.length && !prettierFiles.length) return;
  withIndexSnapshot(root, (snapshot) => {
    for (const group of groups) {
      const scriptPath = join(snapshot, 'scripts', group.script);
      if (!existsSync(scriptPath)) {
        details.push(`[${group.id}] snapshot missing ${scriptPath}`);
        violations.push({
          id: group.id,
          location: `scripts/${group.script}`,
          message: '暂存快照缺少生成脚本（可能已删除该脚本但生成源仍在）',
          fix: `恢复 scripts/${group.script} 或同步移除对应生成目标，并运行 pnpm docs:generate 后 git add`,
        });
        continue;
      }
      const result = spawn(process.execPath, [scriptPath, ...group.args], { cwd: snapshot });
      if (result.status !== 0) {
        details.push(`[${group.id}] ${result.stderr.slice(-4000)}`);
        violations.push({
          id: group.id,
          location: group.targets[0],
          message: '生成检查在暂存快照中执行失败（可能源配置、标题标记或依赖版本与快照不一致）',
          fix: `先运行 pnpm install --frozen-lockfile 确认依赖与锁文件一致，再运行 pnpm docs:generate 并 git add ${group.targets.join(' ')}`,
        });
        continue;
      }
      for (const target of group.targets) {
        if (!stagedPaths.has(target) && !group.sources.some((s) => stagedPaths.has(s))) continue;
        const expected = readFileSync(join(snapshot, target), 'utf8');
        if (expected !== indexFile(target, root)) {
          violations.push({
            id: group.id,
            location: target,
            message: stagedPaths.has(target)
              ? '暂存的生成文件内容与源头不一致（疑似手改生成区块或漏跑生成器）'
              : '生成源已暂存但对应生成文件未同步暂存或内容不一致',
            fix: `不要直接手改该生成内容；如需调整请修改对应源头配置/脚本，然后运行 pnpm docs:generate 并 git add ${target}`,
          });
        }
      }
    }
    if (prettierFiles.length) {
      const prettierBin = require.resolve('prettier/bin/prettier.cjs');
      const prettierArgs = [prettierBin, '--check'];
      if (existsSync(join(root, '.prettierignore'))) prettierArgs.push('--ignore-path', join(root, '.prettierignore'));
      const result = spawn(process.execPath, [...prettierArgs, ...prettierFiles], {
        cwd: snapshot,
      });
      if (result.status !== 0) {
        details.push('[format/prettier]\n' + (result.stdout + result.stderr).slice(-6000));
        const failedFiles = (result.stdout + result.stderr)
          .split('\n')
          .map((line) => /^\[warn\]\s+(.+\.[\w]+)\s*$/u.exec(line.trim())?.[1])
          .filter((file): file is string => Boolean(file));
        const shown = failedFiles.length ? failedFiles : prettierFiles;
        violations.push({
          id: 'format/prettier',
          location: shown.slice(0, 3).join(', ') + (shown.length > 3 ? ' 等' : ''),
          message: `${shown.length} 个暂存文件格式与 Prettier 不一致`,
          fix: `运行 pnpm exec prettier --write ${shown.slice(0, 5).join(' ')} 后重新 git add（完整失败清单见日志）`,
        });
      }
    }
  });
}

function checkQualityAndBudget(root: string, violations: Violation[], details: string[]): void {
  const base = resolveBase(root);
  const qualityScript = fileURLToPath(new URL('./pr-review/quality.ts', import.meta.url));
  const quality = existsSync(qualityScript)
    ? spawn(process.execPath, [qualityScript, 'check'], {
        cwd: root,
        env: { ...process.env, DSH_QUALITY_STAGED: '1', DSH_QUALITY_BASE: base },
      })
    : { status: 0, stdout: '', stderr: '' };
  if (quality.status !== 0) {
    details.push('[quality/incremental]\n' + quality.stdout + quality.stderr);
    const lines = quality.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.includes('；') && !l.startsWith('{'));
    for (const line of lines.slice(0, 12)) {
      const [head = line, fix = '按增量质量规则修改后重新暂存'] = line.split('；', 2);
      const [location = 'src', ...rest] = head.split(' ');
      violations.push({ id: 'quality/incremental', location, message: rest.join(' '), fix });
    }
    if (!lines.length) {
      violations.push({
        id: 'quality/incremental',
        location: 'src/',
        message: '增量质量检查未通过（解析或运行异常，详见日志）',
        fix: '打开详情日志查看 scripts/pr-review/quality.ts 报错并修复对应文件后重新 git add',
      });
    }
  }
  const numstat = git(['diff', '--cached', '--numstat', '-z', '--find-renames', base], root).split('\0');
  let sourceChanged = 0;
  let totalAdded = 0;
  let totalNonGenerated = 0;
  for (let i = 0; i < numstat.length - 1;) {
    const record = numstat[i++] ?? '';
    if (!record) continue;
    const firstTab = record.indexOf('\t');
    const secondTab = record.indexOf('\t', firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const added = record.slice(0, firstTab);
    const deleted = record.slice(firstTab + 1, secondTab);
    let path = record.slice(secondTab + 1);
    if (!path) {
      i++;
      path = numstat[i++] ?? '';
    }
    const add = added === '-' ? 0 : Number(added);
    const del = deleted === '-' ? 0 : Number(deleted);
    if (!LOCK_AND_GENERATED.has(path)) {
      totalAdded += add;
      totalNonGenerated += add + del;
    }
    if (/^src\/(?!.*\.d\.ts$).*\.tsx?$/u.test(path)) sourceChanged += add;
  }
  if (sourceChanged > MAX_SOURCE_LINES) {
    violations.push({
      id: 'budget/source-lines',
      location: 'src/',
      message: `业务源码新增行 ${sourceChanged} 超过单次 ${MAX_SOURCE_LINES} 行预算`,
      fix: '将功能拆成多个可独立验收、各自包含测试与文档的垂直 PR 分批合入，不把半成品合入主干',
    });
  }
  if (totalNonGenerated > MAX_TOTAL_LINES && totalAdded > 0) {
    violations.push({
      id: 'budget/total-lines',
      location: 'repo',
      message: `非生成非锁文件变更 ${totalNonGenerated} 行超过总量预算 ${MAX_TOTAL_LINES} 行`,
      fix: '按职责或模块拆分为多个独立完整 PR（纯删除清理任务不受此条限制）',
    });
  }
}

function redactText(text: string): string {
  return text
    .replace(/(gh[pousr]_[A-Za-z0-9_]{20,}|sk_live_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})/gu, '[REDACTED]')
    .replace(/(Authorization:\s*Bearer\s+)[^\s"']+/giu, '$1[REDACTED]')
    .replace(/([A-Za-z]:\\Users\\[^\\\s]+\\)/giu, '<home>/');
}

export function runPreCommit(root = process.cwd()): number {
  const rootDir = git(['rev-parse', '--show-toplevel'], root).trim();
  const entries = stagedEntries(rootDir);
  const violations: Violation[] = [];
  const details: string[] = [];
  checkMergeIntegrity(rootDir, violations);
  checkRuleAndSecretFiles(rootDir, entries, violations);
  runGitleaks(rootDir, entries, violations);
  checkGeneratedAndFormat(rootDir, entries, violations, details);
  checkQualityAndBudget(rootDir, violations, details);
  if (!violations.length) {
    console.log(`pre-commit: PASS（检查暂存文件 ${entries.length} 个，生成/质量/密钥/规则门禁全部通过）`);
    return 0;
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-precommit-'));
  const logPath = join(dir, 'violations.log');
  const body = [
    ...violations.map((v) => `${withFix(`${v.id} ${v.location}`, v.message, v.fix)}\n`),
    ...details.map((d) => redactText(d) + '\n'),
  ].join('\n');
  writeFileSync(logPath, body, 'utf8');
  const first = violations[0];
  console.error(
    `pre-commit: FAIL（${violations.length} 项）${first?.id ?? ''} ${first?.location ?? ''}：${first?.message ?? ''}；修法：${first?.fix ?? ''}；全部明细：${logPath}`,
  );
  return 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === '--install') installHooks(false);
  else if (mode === '--auto-install') installHooks(true);
  else if (mode === undefined || mode === '--staged') process.exitCode = runPreCommit();
  else {
    console.error('用法：node scripts/pre-commit.ts [--install|--auto-install|--staged]');
    process.exitCode = 2;
  }
}
