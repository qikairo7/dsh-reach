import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Tool } from 'ai';
import { expect, test } from 'e2e';
import { collectCommentProblems } from '../scripts/check-no-comments.ts';
import { isAllowedRepoFile } from '../scripts/check-standards.ts';
import { classifyPullPaths } from '../scripts/green-zone.ts';
import { loadCases, loadProfile } from './agent-eval/runner.ts';
import { createEvalRuntime } from './agent-eval/runtime.ts';

test.describe('开发指令与离线评测的边界', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('离线查看逻辑测试命令不依赖 pnpm 或 Corepack 缓存', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-offline-'));
    try {
      const runner = join(import.meta.dirname, '../scripts/e2e-run.ts');
      const result = spawnSync(process.execPath, [runner, '--target', 'logic', '--help'], {
        cwd: root,
        env: { ...process.env, PNPM_BIN: join(root, 'missing-pnpm'), COREPACK_ENABLE_NETWORK: '0', COREPACK_HOME: root },
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('--target');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('会改变开发指令的文件需要人工审查，历史评测素材不影响开发指令', () => {
    const rules = ['AGENTS.md', 'src/AGENTS.md', './AGENTS.override.md', 'tests\\AGENTS.override.md', '.agents/skills/demo/SKILL.md'];
    for (const path of rules) expect(classifyPullPaths(['README.md', path]).eligible, path).toBe(false);
    expect(classifyPullPaths(['tests/agent-eval/agents/codex-baseline.md', 'tests/agent-eval/skills/ego-browser.json']).eligible).toBe(
      true,
    );
  });

  test('测试文件必须能被项目的 E2E 入口发现', () => {
    for (const path of ['src/route.test.ts', 'tests/route.spec.ts', 'tests/route.e2e.js', 'scripts/route.e2e.ts']) {
      expect(isAllowedRepoFile(path), path).toBe(false);
    }
    for (const path of ['tests/route.e2e.ts', 'tests/support/route.ts', 'tests/nested/route.e2e.ts']) {
      expect(isAllowedRepoFile(path), path).toBe(true);
    }
  });

  test('零注释检查覆盖工作区配置和嵌套的宿主 YAML', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-comments-'));
    try {
      const paths = ['pnpm-workspace.yaml', 'tests/support/e2e-host.patch.yml', 'config/cordis.patch.yml'];
      writeFileSync(join(root, 'e2e.config.ts'), 'export default {};');
      for (const path of paths) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), 'label: "# literal"\nenabled: true # comment\n');
      }
      const problems = collectCommentProblems(root);
      expect(problems).toHaveLength(paths.length);
      for (const path of paths)
        expect(
          problems.some((message) => message.startsWith(path + ':2 ')),
          path,
        ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('历史指令按环境隔离，Skill 正文只在显式调用后返回', async () => {
    const cases = loadCases();
    for (const [environment, name, agent, skillId] of [
      ['codex', 'baseline', null, null],
      ['dsh', 'baseline', null, null],
      ['codex', 'baseline-codex-agents', 'codex-baseline', null],
      ['codex', 'baseline-codex-ego-skill', 'codex-baseline', 'ego-browser'],
      ['dsh', 'baseline-dsh-agents', 'dsh-workspace', null],
      ['codex', 'improved-v1', 'codex-baseline-v1', 'ego-browser-v1'],
      ['dsh', 'improved-v1', 'dsh-workspace-v1', 'ego-browser-v1'],
    ] as const) {
      const scenario = cases.find((item) => item.environment === environment);
      if (!scenario) throw new Error(environment);
      const profile = loadProfile(`tests/agent-eval/profiles/${name}.json`);
      const runtime = await createEvalRuntime(scenario, profile);
      try {
        const { systemPrompt, tools } = runtime;
        if (agent) {
          expect(systemPrompt).toContain(readFileSync(`tests/agent-eval/agents/${agent}.md`, 'utf8'));
          const other = environment === 'codex' ? 'dsh-workspace' : 'codex-baseline';
          expect(systemPrompt).not.toContain(readFileSync(`tests/agent-eval/agents/${other}.md`, 'utf8'));
        } else {
          expect(systemPrompt).not.toContain('# Workspace instructions');
        }
        if (!skillId) {
          expect(tools.skill).toBeUndefined();
          continue;
        }
        const skill = profile.skills?.find((item) => item.id === skillId);
        const reader = tools.skill as Tool<{ name: string }, string> | undefined;
        if (!skill?.content || !reader?.execute) throw new Error(name);
        expect(systemPrompt).toContain(skill.description);
        expect(systemPrompt).not.toContain(skill.content);
        const output = await reader.execute({ name: skill.name }, { toolCallId: 'read', messages: [], context: {} });
        expect(output).toContain(skill.content);
      } finally {
        await runtime.dispose();
      }
    }
  });
});
