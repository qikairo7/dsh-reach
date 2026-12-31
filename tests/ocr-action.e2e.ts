import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'scripts/pr-review/ocr-report.ts');
const CONFIG: { model: string; version: string } = JSON.parse(readFileSync(join(ROOT, 'config/cloud-review.json'), 'utf8'));
const CHANGED = ['.ael/ael.pins', 'tests/sample.e2e.ts'];

interface OcrReport {
  status: string;
  summary: {
    budget_exceeded?: boolean;
    files_reviewed: number;
    comments: number;
    input_tokens: number;
    output_tokens: number;
  };
  comments: unknown[];
  tool_calls: Record<string, unknown>;
  manifest: {
    schema_version: string;
    operation: string;
    terminal_state: string;
    input: {
      mode: string;
      resolved_base: string;
      resolved_head: string;
      requested_from: string;
      requested_head: string;
      exact_range: string;
    };
    execution: { model: string; ocr_version: string };
    coverage: {
      selected: { path: string }[];
      completed: { path: string }[];
      failed: unknown[];
      waived: unknown[];
      reused: unknown[];
      excluded: { path: string; exclude_reason: string; item_id?: string }[];
    };
  };
}

function gitEnvironment(root: string, config: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: root,
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: config,
    GIT_TERMINAL_PROMPT: '0',
  };
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT'] as const) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function createFixture(
  root: string,
  options: { modified?: readonly string[]; deleted?: readonly string[]; added?: Record<string, string> } = {},
) {
  const repo = join(root, 'repo');
  const official = join(root, 'official');
  const config = join(root, 'gitconfig');
  mkdirSync(repo, { recursive: true });
  mkdirSync(official, { recursive: true });
  writeFileSync(config, '');
  const env = gitEnvironment(root, config);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
    }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(repo, '.ael'));
  mkdirSync(join(repo, 'tests'));
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs/brackets[1].md'), 'bracket name\n');
  writeFileSync(join(repo, 'docs/obsolete.md'), 'obsolete note\n');
  writeFileSync(join(repo, '.ael/ael.pins'), 'initial pins\n');
  writeFileSync(join(repo, 'tests/sample.e2e.ts'), "test('baseline', () => {});\n");
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const modified = options.modified ?? ['.ael/ael.pins', 'tests/sample.e2e.ts'];
  for (const file of modified) writeFileSync(join(repo, file), 'updated\n');
  for (const file of options.deleted ?? []) rmSync(join(repo, file));
  for (const [file, content] of Object.entries(options.added ?? {})) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  if (modified.includes('tests/sample.e2e.ts') && !options.deleted?.includes('tests/sample.e2e.ts')) {
    writeFileSync(join(repo, 'tests/sample.e2e.ts'), "test('changed', () => {});\n");
  }
  git('add', '-A');
  git('commit', '-qm', 'head');
  const head = git('rev-parse', 'HEAD');
  const changedPaths = execFileSync('git', ['diff', '--no-renames', '--name-only', base, head], {
    cwd: repo,
    env,
    encoding: 'utf8',
    windowsHide: true,
  })
    .trim()
    .split('\n')
    .filter(Boolean)
    .sort();
  const reportPath = join(official, 'ocr-result.json');
  const run = (command: 'prepare' | 'verify') =>
    spawnSync(process.execPath, [CLI, command], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
      env: {
        ...env,
        GITHUB_REPOSITORY: 'qikairo7/dsh-reach',
        GITHUB_SHA: base,
        HEAD_SHA: head,
        PR_NUMBER: '147',
        RUNNER_TEMP: root,
        GITHUB_OUTPUT: join(root, 'outputs'),
        GITHUB_PATH: join(root, 'paths'),
        TMPDIR: root,
      },
    });
  return { base, head, changedPaths, reportPath, verify: () => run('verify'), prepare: () => run('prepare') };
}

function validReport(base: string, head: string): OcrReport {
  return {
    status: 'complete',
    summary: { budget_exceeded: false, files_reviewed: 2, comments: 0, input_tokens: 231, output_tokens: 24 },
    comments: [],
    tool_calls: {},
    manifest: {
      schema_version: 'ocr.run-manifest/v1',
      operation: 'review',
      terminal_state: 'complete',
      input: {
        mode: 'range',
        resolved_base: base,
        resolved_head: head,
        requested_from: base,
        requested_head: head,
        exact_range: `${base}..${head}`,
      },
      execution: { model: CONFIG.model, ocr_version: `v${CONFIG.version}` },
      coverage: {
        selected: CHANGED.map((path) => ({ path })),
        completed: CHANGED.map((path) => ({ path })),
        failed: [],
        waived: [],
        reused: [],
        excluded: [],
      },
    },
  };
}

function ocrReportFor(base: string, head: string, selectedPaths: string[], deletedPaths: string[]): OcrReport {
  const report = validReport(base, head);
  const status = selectedPaths.length > 0 ? 'complete' : 'skipped';
  report.status = status;
  report.manifest.terminal_state = status;
  report.summary.files_reviewed = selectedPaths.length;
  report.manifest.coverage.selected = selectedPaths.map((path) => ({ path }));
  report.manifest.coverage.completed = selectedPaths.map((path) => ({ path }));
  report.manifest.coverage.excluded = deletedPaths.map((path) => ({ path, exclude_reason: 'deleted' }));
  return report;
}

type OcrFixture = ReturnType<typeof createFixture>;

function runReport(fixture: OcrFixture, report: OcrReport): ReturnType<OcrFixture['verify']> {
  writeFileSync(fixture.reportPath, JSON.stringify(report));
  return fixture.verify();
}

test.describe('官方 OCR 报告校验', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('审查准备为每次安装分配独立的 npm 目录，并将其命令目录交给下一步', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-runtime-'));
    try {
      const fixture = createFixture(root);
      for (let index = 0; index < 2; index++) {
        const prepared = fixture.prepare();
        expect(prepared.status, prepared.stderr).toBe(0);
      }
      const outputs = readFileSync(join(root, 'outputs'), 'utf8').trim().split(/\r?\n/u);
      const prefixes = outputs.filter((line) => line.startsWith('prefix=')).map((line) => line.slice(7));
      expect(prefixes).toHaveLength(2);
      expect(prefixes[0]).not.toBe(prefixes[1]);
      const paths = readFileSync(join(root, 'paths'), 'utf8').trim().split(/\r?\n/u);
      expect(paths).toEqual(prefixes.map((prefix) => (process.platform === 'win32' ? prefix : join(prefix, 'bin'))));
      for (const prefix of prefixes) {
        expect(dirname(prefix)).toBe(root);
        writeFileSync(join(prefix, 'installed'), 'ok', { flag: 'wx' });
      }
      expect(outputs.filter((line) => line === 'settings=' + JSON.stringify(CONFIG))).toHaveLength(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('接受完整成功报告与省略 budget_exceeded 的成功报告', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-action-'));
    try {
      const fixture = createFixture(root);
      const report = validReport(fixture.base, fixture.head);
      writeFileSync(fixture.reportPath, JSON.stringify(report));
      const complete = fixture.verify();
      expect(complete.status, complete.stderr).toBe(0);
      delete report.summary.budget_exceeded;
      writeFileSync(fixture.reportPath, JSON.stringify(report));
      const omitted = fixture.verify();
      expect(omitted.status, omitted.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('拒绝覆盖遗漏、错基线和提交、部分完成、错误版本、失败项、预算用尽与缺失报告', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-action-'));
    try {
      const fixture = createFixture(root);
      const { base, head } = fixture;
      const mutations: Array<[string, (report: OcrReport) => void]> = [
        [
          '覆盖遗漏 .ael/ael.pins',
          (report) => {
            report.manifest.coverage.selected = [{ path: 'tests/sample.e2e.ts' }];
            report.manifest.coverage.completed = [{ path: 'tests/sample.e2e.ts' }];
            report.summary.files_reviewed = 1;
          },
        ],
        [
          '错误基线',
          (report) => {
            report.manifest.input.resolved_base = head;
          },
        ],
        [
          '错误请求基线',
          (report) => {
            report.manifest.input.requested_from = head;
          },
        ],
        [
          '错误提交',
          (report) => {
            report.manifest.input.resolved_head = base;
          },
        ],
        [
          '错误请求提交',
          (report) => {
            report.manifest.input.requested_head = base;
          },
        ],
        [
          '错误范围',
          (report) => {
            report.manifest.input.exact_range = `${head}..${base}`;
          },
        ],
        [
          '状态部分完成',
          (report) => {
            report.status = 'partial';
          },
        ],
        [
          '终态未完成',
          (report) => {
            report.manifest.terminal_state = 'incomplete';
          },
        ],
        [
          '覆盖部分完成',
          (report) => {
            report.manifest.coverage.completed = [{ path: '.ael/ael.pins' }];
            report.summary.files_reviewed = 1;
          },
        ],
        [
          '错误模型',
          (report) => {
            report.manifest.execution.model = 'other-model';
          },
        ],
        [
          '错误版本',
          (report) => {
            report.manifest.execution.ocr_version = 'v0.0.0';
          },
        ],
        [
          '失败项',
          (report) => {
            report.manifest.coverage.failed = [{ path: 'tests/sample.e2e.ts' }];
          },
        ],
        [
          '预算用尽',
          (report) => {
            report.summary.budget_exceeded = true;
          },
        ],
      ];
      for (const [name, mutate] of mutations) {
        const report = validReport(base, head);
        mutate(report);
        writeFileSync(fixture.reportPath, JSON.stringify(report));
        const result = fixture.verify();
        expect(result.status, name).toBe(1);
        expect(result.stderr, name).toContain(/错误/u.test(name) ? 'Unexpected OCR version, model or revision' : 'Incomplete OCR coverage');
      }
      rmSync(fixture.reportPath, { force: true });
      const missing = fixture.verify();
      expect(missing.status, '缺失报告').toBe(1);
      expect(missing.stderr).toContain('ENOENT');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('接受 Git 已核实为已删除文件的 excluded deleted 记录（混合与纯删除）', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-deleted-'));
    try {
      const mixed = createFixture(join(root, 'mixed'), { deleted: ['docs/obsolete.md'] });
      const mixedResult = runReport(mixed, ocrReportFor(mixed.base, mixed.head, CHANGED, ['docs/obsolete.md']));
      expect(mixedResult.status, mixedResult.stderr).toBe(0);
      expect(JSON.parse(mixedResult.stdout)).toMatchObject({ paths: mixed.changedPaths, comments: 0 });

      const deletedPaths = [...CHANGED].sort();
      const deletionOnly = createFixture(join(root, 'only'), { modified: [], deleted: CHANGED });
      const skippedResult = runReport(deletionOnly, ocrReportFor(deletionOnly.base, deletionOnly.head, [], deletedPaths));
      expect(skippedResult.status, skippedResult.stderr).toBe(0);
      expect(JSON.parse(skippedResult.stdout)).toMatchObject({ paths: deletedPaths, comments: 0 });

      const fileToDir = createFixture(join(root, 'dir'), {
        deleted: ['docs/obsolete.md'],
        added: { 'docs/obsolete.md/nested.md': 'nested content\n' },
      });
      const surviving = [...CHANGED, 'docs/obsolete.md/nested.md'];
      const dirResult = runReport(fileToDir, ocrReportFor(fileToDir.base, fileToDir.head, surviving, ['docs/obsolete.md']));
      expect(dirResult.status, dirResult.stderr).toBe(0);
      expect(JSON.parse(dirResult.stdout)).toMatchObject({ paths: fileToDir.changedPaths });

      const withComment = ocrReportFor(mixed.base, mixed.head, CHANGED, ['docs/obsolete.md']);
      withComment.summary.comments = 1;
      withComment.comments = [{ path: 'tests/sample.e2e.ts', content: 'surviving file finding' }];
      const commentResult = runReport(mixed, withComment);
      expect(commentResult.status, commentResult.stderr).toBe(0);
      expect(JSON.parse(commentResult.stdout)).toMatchObject({ comments: 1 });
      const brackets = createFixture(join(root, 'brackets'), {
        modified: ['docs/brackets[1].md'],
        deleted: ['docs/obsolete.md'],
      });
      const literalResult = runReport(brackets, ocrReportFor(brackets.base, brackets.head, ['docs/brackets[1].md'], ['docs/obsolete.md']));
      expect(literalResult.status, literalResult.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('拒绝把存活文件伪装成已删除排除或借删除放宽评论与覆盖范围', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-deleted-forge-'));
    try {
      const mixed = createFixture(join(root, 'mixed'), { deleted: ['docs/obsolete.md'] });
      const reasons = ['user_exclude', 'secret_exclude', 'too_large', 'unsupported_ext'];
      const mutations: Array<[string, (report: OcrReport) => void]> = [
        [
          '存活文件伪装成 deleted 逃避审查',
          (report) => {
            report.manifest.coverage.selected = [{ path: '.ael/ael.pins' }];
            report.manifest.coverage.completed = [{ path: '.ael/ael.pins' }];
            report.summary.files_reviewed = 1;
            report.manifest.coverage.excluded.push({ path: 'tests/sample.e2e.ts', exclude_reason: 'deleted' });
          },
        ],
        [
          '未删除的已跟踪文件混入 deleted 排除',
          (report) => {
            report.manifest.coverage.excluded.push({ path: 'tests/sample.e2e.ts', exclude_reason: 'deleted' });
          },
        ],
        [
          '未在变更集中的路径标为 deleted',
          (report) => {
            report.manifest.coverage.excluded.push({ path: 'README.md', exclude_reason: 'deleted' });
          },
        ],
        ...reasons.map((reason): [string, (report: OcrReport) => void] => [
          `非删除原因 ${reason} 不允许跳过`,
          (report) => {
            const first = report.manifest.coverage.excluded[0];
            if (first) first.exclude_reason = reason;
          },
        ]),
        [
          '已删除文件仍出现在 selected 中',
          (report) => {
            report.manifest.coverage.selected.push({ path: 'docs/obsolete.md' });
            report.manifest.coverage.completed.push({ path: 'docs/obsolete.md' });
            report.summary.files_reviewed = 3;
          },
        ],
        [
          'files_reviewed 与 selected 数量不符',
          (report) => {
            report.summary.files_reviewed = 3;
          },
        ],
        [
          '非删除文件漏报 selected 覆盖',
          (report) => {
            report.manifest.coverage.selected = [];
            report.manifest.coverage.completed = [];
            report.summary.files_reviewed = 0;
            report.status = 'skipped';
            report.manifest.terminal_state = 'skipped';
          },
        ],
        [
          '对未送审的已删除文件发表评论',
          (report) => {
            report.summary.comments = 1;
            report.comments = [{ path: 'docs/obsolete.md', content: 'deleted file finding' }];
          },
        ],
        [
          'excluded 重复报告同一已删除路径',
          (report) => {
            report.manifest.coverage.excluded.push({ path: 'docs/obsolete.md', exclude_reason: 'deleted' });
          },
        ],
        [
          'manifest 非纯删除谎称 skipped 终态',
          (report) => {
            report.manifest.terminal_state = 'skipped';
          },
        ],
      ];
      for (const [name, mutate] of mutations) {
        const report = ocrReportFor(mixed.base, mixed.head, CHANGED, ['docs/obsolete.md']);
        mutate(report);
        const result = runReport(mixed, report);
        expect(result.status, name).toBe(1);
        expect(result.stderr, name).toContain('Incomplete OCR coverage');
      }

      const statusLie = ocrReportFor(mixed.base, mixed.head, CHANGED, ['docs/obsolete.md']);
      statusLie.status = 'skipped';
      const statusLieResult = runReport(mixed, statusLie);
      expect(statusLieResult.status, 'report.status 谎称 skipped 终态').toBe(1);
      expect(statusLieResult.stderr).toContain('Incomplete OCR coverage');

      const deletedPaths = [...CHANGED].sort();
      const deletionOnly = createFixture(join(root, 'only'), { modified: [], deleted: CHANGED });
      const skippedReport = ocrReportFor(deletionOnly.base, deletionOnly.head, [], deletedPaths);
      skippedReport.status = 'complete';
      const pureLie = runReport(deletionOnly, skippedReport);
      expect(pureLie.status, '纯删除谎称 complete 终态').toBe(1);
      expect(pureLie.stderr, '纯删除谎称 complete 终态').toContain('Incomplete OCR coverage');
      const literalForge = createFixture(join(root, 'literal-forge'), {
        modified: ['docs/brackets[1].md'],
        deleted: ['docs/obsolete.md'],
      });
      const forgedReport = ocrReportFor(literalForge.base, literalForge.head, [], ['docs/obsolete.md', 'docs/brackets[1].md']);
      const forgeResult = runReport(literalForge, forgedReport);
      expect(forgeResult.status, '方括号通配样式文件伪装成纯删除').toBe(1);
      expect(forgeResult.stderr).toContain('Incomplete OCR coverage');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
