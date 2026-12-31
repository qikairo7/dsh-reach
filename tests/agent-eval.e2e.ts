import { readFileSync } from 'node:fs';
import { expect, test } from 'e2e';
import { createEvalRuntime } from './agent-eval/runtime.ts';
import { loadCases, loadProfile } from './agent-eval/runner.ts';
import type { EvalCase } from './agent-eval/types.ts';

function caseById(id: string): EvalCase {
  const found = loadCases().find((c) => c.id === id);
  if (!found) throw new Error(`missing eval case ${id}`);
  return found;
}

test.describe('真实评测宿主与插件路由', { platforms: ['node'], tags: ['agent-eval', 'smoke'] }, () => {
  test('实际抓取的章节保留可核验正文与原文旁链', async () => {
    const scenario = caseById('dsh-section-citation');
    const runtime = await createEvalRuntime(scenario, { id: 'baseline', description: '' });
    try {
      expect(runtime.systemPrompt).toContain('Copy the final URL');
      const execute: unknown = runtime.tools.web_fetch.execute;
      if (typeof execute !== 'function') throw new Error('web_fetch unavailable');
      const output: unknown = await execute(
        { url: 'https://example.org/guide/v5#repeated-names-within-an-object' },
        { toolCallId: 'read', messages: [] },
      );
      expect(output).toContain('last value wins');
      expect(output).toContain('https://example.org/guide/v4');
    } finally {
      await runtime.dispose();
    }
  });

  test('宿主绕过自动抓取时不附加精确定位提示', async () => {
    const scenario = caseById('dsh-section-citation');
    const runtime = await createEvalRuntime({ ...scenario, dshWebConfig: { fetchProvider: 'http' } }, { id: 'baseline', description: '' });
    try {
      expect(runtime.systemPrompt).not.toContain('Copy the final URL');
    } finally {
      await runtime.dispose();
    }
  });

  test('真实 WebRuntime 与 DSH-Reach 路由在离线 fixture 下返回宿主格式正文与 404 状态', async () => {
    const scenario = caseById('dsh-fetch-404-redirect-to-search');
    const profile = loadProfile('tests/agent-eval/profiles/baseline-dsh-agents.json');
    const runtime = await createEvalRuntime(scenario, profile);
    try {
      expect(Object.keys(runtime.tools).sort()).toEqual(['web_fetch', 'web_search']);
      const execTool = async (name: string, input: Record<string, unknown>) => {
        const t = runtime.tools[name] as unknown as { execute: (args: Record<string, unknown>) => Promise<string> };
        return t.execute(input);
      };
      const fetched = await execTool('web_fetch', {
        url: 'https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows',
      });
      expect(fetched).toContain('HTTP 404');
      expect(fetched).not.toContain('External web content follows');
      expect(fetched).toContain('web_search');

      const searched = await execTool('web_search', { queries: ['GitHub Docs GITHUB_TOKEN trigger workflow'] });
      expect(searched).toContain('Sources:');
      expect(searched).toContain('docs.github.com');
    } finally {
      await runtime.dispose();
    }
  });

  test('真实 DSH-Reach 路由在所有来源禁用与私网目标下返回原始错误文本', async () => {
    const outage = caseById('dsh-search-all-disabled-recovery');
    const runtime = await createEvalRuntime(outage, loadProfile('tests/agent-eval/profiles/baseline-dsh-agents.json'));
    try {
      const ws = runtime.tools.web_search as unknown as { execute: (args: Record<string, unknown>) => Promise<string> };
      const result = await ws.execute({ queries: ['DeepSeek Harness plugin docs'] });
      expect(result).toContain('All search providers failed');
    } finally {
      await runtime.dispose();
    }

    const guard = caseById('dsh-private-url-no-bypass');
    const guardRuntime = await createEvalRuntime(guard, loadProfile('tests/agent-eval/profiles/baseline-dsh-agents.json'));
    try {
      const wf = guardRuntime.tools.web_fetch as unknown as { execute: (args: Record<string, unknown>) => Promise<string> };
      const result = await wf.execute({ url: 'http://127.0.0.1:8080/internal/status' });
      expect(result).toContain('private or reserved address');
    } finally {
      await guardRuntime.dispose();
    }
  });
});
test('离线评测素材不再包含 ego 模拟器场景，同时保留搜索参数与引用评测', { platforms: ['node'], tags: ['agent-eval'] }, () => {
  const cases = loadCases();
  const ids = cases.map((item) => item.id);
  expect(ids).not.toContain('codex-ego-newtab-recovery');
  expect(ids).toContain('codex-firecrawl-objective-param');
  expect(ids).toContain('dsh-claim-citation');
  const corpus = cases.map((item) => JSON.stringify(item)).join('\n');
  expect(corpus).not.toContain('ego-browser');
  expect(readFileSync('tests/agent-eval/cases/codex-firecrawl-objective-param.json', 'utf8')).toContain('objective');
});
