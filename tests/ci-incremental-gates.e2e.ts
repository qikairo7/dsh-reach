import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const CI_SCRIPT = resolve(ROOT, 'scripts/e2e-ci.ts');
const envBase: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '',
  SystemRoot: process.env.SystemRoot,
  PATHEXT: process.env.PATHEXT,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(tmpdir(), 'nonexistent-global-gitconfig-dsh-ci-test'),
  GIT_TERMINAL_PROMPT: '0',
};

function runGit(cwd: string, ...args: string[]) {
  return execFileSync(
    'git',
    ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', env: envBase, timeout: 30_000, windowsHide: true },
  ).trim();
}

function put(root: string, rel: string, content: string) {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

test.describe('平时 CI 只跑真实增量与发版前全量', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('incremental 计划经 CLI 只挑直接改动测试、同名关联测试与少量核心冒烟，不把未关联测试全量执行', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ci-incremental-'));
    try {
      for (const name of ['alpha', 'beta']) {
        put(root, `tests/${name}.e2e.ts`, `import { test } from 'e2e';\ntest('${name}', () => {});\n`);
      }
      put(root, 'src/alpha.ts', 'export const alpha = 1;\n');
      runGit(root, 'init', '-q', '-b', 'main');
      runGit(root, 'add', '-A');
      runGit(root, 'commit', '-qm', 'base');
      const base = runGit(root, 'rev-parse', 'HEAD');
      put(root, 'src/alpha.ts', 'export const alpha = 2;\n');
      runGit(root, 'add', '-A');
      runGit(root, 'commit', '-qm', 'head');
      const head = runGit(root, 'rev-parse', 'HEAD');
      const preload = join(root, 'fake-list.mjs');
      writeFileSync(
        preload,
        [
          `process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS || '') + ' --import ' + ${JSON.stringify(pathToFileURL(preload).href)};`,
          'if (process.argv[1] && process.argv.includes("list") && process.argv.includes("--reporter")) {',
          '  const pairs = [',
          '    "tests/alpha.e2e.ts", "tests/beta.e2e.ts", "tests/host-selection.e2e.ts", "tests/providers.e2e.ts", "tests/unrelated.e2e.ts"',
          '  ].map((file, i) => ({ kind: "test", disposition: "run", file, target: "logic", titlePath: ["t" + i], source: { file, line: 1 } }));',
          '  process.stdout.write(JSON.stringify({ pairs }));',
          '  process.exit(0);',
          '}',
          '',
        ].join('\n'),
      );
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, CI_SCRIPT, 'plan'], {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
        env: {
          ...envBase,
          CI: 'true',
          PLAN: 'incremental',
          CHANGED_SINCE: base,
          TARGET_SHA: head,
          GITHUB_RUN_ID: '901',
          GITHUB_RUN_ATTEMPT: '1',
          PART_COUNT: '4',
          DESKTOP_PARTS: '2',
        },
      });
      expect(result.status, result.stderr).toBe(0);
      const parts = JSON.parse(result.stdout) as Array<{ files: string[] }>;
      const files = [...new Set(parts.flatMap((p) => p.files))].sort();
      expect(files).toEqual(['tests/alpha.e2e.ts', 'tests/host-selection.e2e.ts', 'tests/providers.e2e.ts']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('工作流只在发版 full=true 时启用全量，主线 push 与红线 PR 均走增量或逻辑检查', () => {
    const workflow = parse(readFileSync(join(ROOT, '.github/workflows/e2e-agent.yml'), 'utf8')) as {
      on: Record<string, unknown>;
      jobs: { partitions: { steps: Array<{ id?: string; run?: string }> } };
    };
    expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: { full: { type: 'boolean', default: false } } });
    const planRun = workflow.jobs.partitions.steps.find((s) => s.id === 'plan')?.run ?? '';
    expect(planRun).toContain('FULL_INPUT');
    expect(planRun).not.toContain('HAS_ALL_TESTS');
    expect(planRun.indexOf('plan=full')).toBeGreaterThan(planRun.indexOf('FULL_INPUT'));
    expect(planRun).toContain('EVENT_NAME" = pull_request');

    const decision = JSON.parse(
      execFileSync(process.execPath, [join(ROOT, 'scripts/green-zone.ts')], {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, PR_FILES_JSON: JSON.stringify(['src/credentials.ts', '.github/workflows/e2e-agent.yml']) },
      }),
    );
    expect(decision).toMatchObject({ eligible: false, e2e: 'incremental' });
  });

  test('发版前置核验拒绝只有增量绿的提交并在远端触发全量，全量失败时中止', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-release-prereq-'));
    const targetSha = 'a'.repeat(40);
    const statePath = join(root, 'state.json');
    const service = join(root, 'service.mjs');
    writeFileSync(
      service,
      [
        'import fs from "node:fs";',
        'import cp from "node:child_process";',
        'import { syncBuiltinESMExports } from "node:module";',
        'const orig = cp.execFileSync;',
        'cp.execFileSync = (cmd, args, opts) => {',
        '  if (cmd !== "gh") return orig(cmd, args, opts);',
        '  const a = args.map(String);',
        'const statePath = process.env.FAKE_STATE;',
        'const st = JSON.parse(fs.readFileSync(statePath, "utf8"));',
        'const save = () => fs.writeFileSync(statePath, JSON.stringify(st));',
        'const out = (v) => Buffer.from(JSON.stringify(v));',
        'if (a[0] === "workflow" && a[1] === "run") { st.dispatched.push(a.slice(2).join(" ")); save(); return ""; }',
        'if (a[0] !== "api") throw new Error("unexpected gh " + a.join(" "));',
        'const url = a[1];',
        'if (url.includes("/git/ref/heads/main")) return out({ object: { sha: process.env.TARGET_SHA } });',
        'if (url.includes("/actions/workflows/e2e-agent.yml/runs")) {',
        '  const runs = [{ id: 800, run_attempt: 1, status: "completed", conclusion: "success", event: "push", head_sha: process.env.TARGET_SHA, created_at: "2026-01-01T00:00:00.000Z" }];',
        '  if (st.dispatched.some(x => x.includes("e2e-agent.yml"))) runs.unshift({ id: 900, run_attempt: 1, status: "completed", conclusion: st.fullConclusion, event: "workflow_dispatch", head_sha: process.env.TARGET_SHA, created_at: new Date().toISOString() });',
        '  return out({ workflow_runs: runs });',
        '}',
        'if (url.includes("/actions/workflows/check.yml/runs")) {',
        '  return out({ workflow_runs: [{ id: 700, run_attempt: 1, status: "completed", conclusion: st.checkConclusion, event: "push", head_sha: process.env.TARGET_SHA, created_at: "2026-01-01T00:00:00.000Z" }] });',
        '}',
        'const jobMatch = /\\/actions\\/runs\\/(\\d+)\\/attempts\\/\\d+\\/jobs/.exec(url);',
        'if (jobMatch) {',
        '  const isFullRun = jobMatch[1] === "900";',
        '  return out({ jobs: [{ name: "agent-e2e", conclusion: "success", steps: [{ name: isFullRun ? "Full E2E verified" : "Run E2E with coverage gate", conclusion: "success" }] }] });',
        '}',
        'const runMatch = /\\/actions\\/runs\\/(\\d+)$/.exec(url);',
        'if (runMatch) {',
        '  const isFull = runMatch[1] === "900";',
        '  return out({ id: Number(runMatch[1]), status: "completed", conclusion: isFull ? st.fullConclusion : st.checkConclusion, run_attempt: 1, head_sha: process.env.TARGET_SHA });',
        '}',
        'throw new Error("unexpected api " + url);',
        '};',
        'syncBuiltinESMExports();',
        '',
      ].join('\n'),
      'utf8',
    );
    try {
      const invoke = (mutate: { fullConclusion?: string; checkConclusion?: string }) => {
        writeFileSync(
          statePath,
          JSON.stringify({ dispatched: [], fullConclusion: 'success', checkConclusion: 'success', ...mutate }),
          'utf8',
        );
        const res = spawnSync(
          process.execPath,
          ['--import', pathToFileURL(service).href, resolve(ROOT, 'scripts/release/prerequisites.ts')],
          {
            cwd: root,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 20_000,
            env: {
              ...envBase,
              GH_TOKEN: 'fixture',
              GITHUB_REPOSITORY: 'owner/repo',
              PUBLISH_TARGET_SHA: targetSha,
              FAKE_STATE: statePath,
              TARGET_SHA: targetSha,
            },
          },
        );
        const saved = JSON.parse(readFileSync(statePath, 'utf8')) as { dispatched: string[] };
        return { status: res.status, stderr: res.stderr, stdout: res.stdout, dispatched: saved.dispatched };
      };
      const auto = invoke({});
      expect(auto.status, `${auto.stderr}\n${auto.stdout}`).toBe(0);
      expect(auto.dispatched.some((line) => line.startsWith('e2e-agent.yml'))).toBe(true);
      expect(auto.dispatched.some((item) => item.includes('full=true'))).toBe(true);

      const failed = invoke({ fullConclusion: 'failure' });
      expect(failed.status).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
