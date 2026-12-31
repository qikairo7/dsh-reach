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
      excluded: unknown[];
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

function createFixture(root: string, options: { deleted?: readonly string[] } = {}) {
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
  writeFileSync(join(repo, '.ael/ael.pins'), 'initial pins\n');
  writeFileSync(join(repo, 'tests/sample.e2e.ts'), "test('baseline', () => {});\n");
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, '.ael/ael.pins'), 'updated pins\n');
  writeFileSync(join(repo, 'tests/sample.e2e.ts'), "test('changed', () => {});\n");
  for (const file of options.deleted ?? []) rmSync(join(repo, file), { force: true });
  git('add', '-A');
  git('commit', '-qm', 'head');
  const head = git('rev-parse', 'HEAD');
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
      },
    });
  return { base, head, reportPath, verify: () => run('verify'), prepare: () => run('prepare') };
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

  test('按官方契约接受 deleted 排除（含全删无选中文件）但拒绝其他排除理由', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-deleted-'));
    try {
      const fixture = createFixture(root, { deleted: ['.ael/ael.pins'] });
      const report = validReport(fixture.base, fixture.head);
      report.manifest.coverage.selected = [{ path: 'tests/sample.e2e.ts' }];
      report.manifest.coverage.completed = [{ path: 'tests/sample.e2e.ts' }];
      report.summary.files_reviewed = 1;
      (report.manifest.coverage.excluded as unknown[]).push({
        path: '.ael/ael.pins',
        exclude_reason: 'deleted',
      });
      writeFileSync(fixture.reportPath, JSON.stringify(report));
      const deletedOk = fixture.verify();
      expect(deletedOk.status, deletedOk.stderr).toBe(0);

      (report.manifest.coverage.excluded as unknown[]).push({
        path: '.ael/ael.pins',
        exclude_reason: 'too_large',
      });
      writeFileSync(fixture.reportPath, JSON.stringify(report));
      expect(fixture.verify().status).toBe(1);

      const bothDeleted = createFixture(join(root, 'all'), { deleted: CHANGED });
      const allDeleted = validReport(bothDeleted.base, bothDeleted.head);
      allDeleted.status = 'skipped';
      allDeleted.manifest.terminal_state = 'skipped';
      allDeleted.summary.files_reviewed = 0;
      allDeleted.manifest.coverage.selected = [];
      allDeleted.manifest.coverage.completed = [];
      allDeleted.manifest.coverage.excluded = CHANGED.map((path) => ({ path, exclude_reason: 'deleted' }));
      writeFileSync(bothDeleted.reportPath, JSON.stringify(allDeleted));
      const skippedOk = bothDeleted.verify();
      expect(skippedOk.status, skippedOk.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('拒绝把存活文件伪装成已删除排除或借删除放宽评论与覆盖范围', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-deleted-forge-'));
    try {
      const mixed = createFixture(join(root, 'mixed'), { deleted: ['.ael/ael.pins'] });
      const survivingDeleted: OcrReport = validReport(mixed.base, mixed.head);
      survivingDeleted.manifest.coverage.selected = [{ path: 'tests/sample.e2e.ts' }];
      survivingDeleted.manifest.coverage.completed = [{ path: 'tests/sample.e2e.ts' }];
      survivingDeleted.summary.files_reviewed = 1;
      survivingDeleted.manifest.coverage.excluded = [{ path: '.ael/ael.pins', exclude_reason: 'deleted' }];
      writeFileSync(mixed.reportPath, JSON.stringify(survivingDeleted));
      expect(mixed.verify().status).toBe(0);

      const forge = (label: string, mutate: (report: OcrReport) => void) => {
        const report = JSON.parse(JSON.stringify(survivingDeleted)) as OcrReport;
        mutate(report);
        writeFileSync(mixed.reportPath, JSON.stringify(report));
        const result = mixed.verify();
        expect(result.status, label).toBe(1);
        expect(result.stderr, label).toContain('Incomplete OCR coverage');
      };
      forge('把仍存活源码伪装成 deleted 排除', (report) => {
        report.manifest.coverage.selected = [];
        report.manifest.coverage.completed = [];
        report.summary.files_reviewed = 0;
        report.manifest.coverage.excluded = [
          { path: '.ael/ael.pins', exclude_reason: 'deleted' },
          { path: 'tests/sample.e2e.ts', exclude_reason: 'deleted' },
        ];
        report.status = 'skipped';
        report.manifest.terminal_state = 'skipped';
      });
      forge('把不在 diff 中的路径标为 deleted', (report) => {
        report.manifest.coverage.excluded.push({ path: 'package.json', exclude_reason: 'deleted' });
      });
      forge('把凭据排除伪装成 deleted', (report) => {
        report.manifest.coverage.excluded = [{ path: '.ael/ael.pins', exclude_reason: 'secret_exclude' }];
      });
      forge('对被排除删除的文件发表评论', (report) => {
        report.summary.comments = 1;
        report.comments = [{ path: '.ael/ael.pins', content: 'reviewed deleted file' }];
      });
      forge('重复的 deleted 排除项', (report) => {
        report.manifest.coverage.excluded.push({ path: '.ael/ael.pins', exclude_reason: 'deleted' });
      });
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
});
