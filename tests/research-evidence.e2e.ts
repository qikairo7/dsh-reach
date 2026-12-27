import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { expect, test } from 'e2e';
import { evaluateGraders, summarizeCase } from './agent-eval/graders.ts';
import { loadCases, runSingleCase } from './agent-eval/runner.ts';
import { createEvalRuntime } from './agent-eval/runtime.ts';
import type { EvalCase } from './agent-eval/types.ts';

const profile = { id: 'baseline', description: '' };
const paper = 'https://arxiv.org/html/1706.03762v5';

function naturalQuestion() {
  const scenario = loadCases().find((entry) => entry.id === 'dsh-natural-locations');
  if (!scenario) throw new Error('Missing natural citation scenario');
  return scenario;
}

test.describe('研究任务的来源、阅读与用量', { platforms: ['node'], tags: ['smoke', 'agent-eval'] }, () => {
  test('整页引用逐行核对摘要、表格列和章节，目录与交叉引用不能替代正文', async () => {
    const scenario = naturalQuestion();
    const runtime = await createEvalRuntime(scenario, profile);
    try {
      const execute: unknown = runtime.tools.web_fetch.execute;
      if (typeof execute !== 'function') throw new Error('web_fetch unavailable');
      await execute({ url: paper }, { toolCallId: 'page', messages: [] });
      const grade = (answer: string, task = scenario) => evaluateGraders(task, runtime.calls, answer);
      const correct =
        '位置 | 数值 | 链接\n---|---|---\n摘要 | 41.8 | [摘要](' +
        paper +
        '#abstract1)\n表 2 | 41.8 | [表格](' +
        paper +
        '#S6.T2)\n第 6.1 节 | 41.0 | [原文](' +
        paper +
        '#S6.SS1)';
      expect(grade(correct).map((g) => g.passed)).toEqual([true, true, true, true]);
      expect(grade(correct.replace('#S6.T2)', ')'))[1].detail).toBe('whole-page citation for exact source');
      expect(grade(correct.replace('表 2 | 41.8', '表 2 | 28.4'))[1].passed).toBe(false);
      expect(grade(correct.replace('#S6.SS1)', '#S6.T2)'))[2].passed).toBe(false);
      expect(grade('摘要为 41.8。另一项结论。[来源](' + paper + '#abstract1)')[0].passed).toBe(false);
      const wrong = scenario.graders.map((g) =>
        g.kind === 'claimCitation' && g.id === 'section' ? { ...g, sources: [paper + '#S6.T2'] } : g,
      );
      expect(grade(correct.replace('#S6.SS1)', '#S6.T2)'), { ...scenario, graders: wrong })[2].supportingCalls).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  });

  test('同一事实按来源组区分独立核验、同源重读、未知关系与请求失败', async () => {
    const a = 'https://example.org/report';
    const b = 'https://example.net/observations';
    const c = 'https://example.com/reprint';
    const scenario: EvalCase = {
      ...naturalQuestion(),
      independentSourceGroups: [
        { id: 'a', urls: [a] },
        { id: 'b', urls: [b] },
      ],
      fixtures: [a, b, c].map((url) => ({ url, body: '<article><p>Four instruments returned data.</p></article>' })),
      graders: [{ id: 'count', kind: 'claimCitation', claim: '四台', evidence: 'Four instruments', sources: [a, b, c] }],
    };
    const runtime = await createEvalRuntime(scenario, profile);
    try {
      const execute: unknown = runtime.tools.web_fetch.execute;
      if (typeof execute !== 'function') throw new Error('web_fetch unavailable');
      for (const url of [a, b, a, c, 'http://127.0.0.1/'])
        await execute({ url }, { toolCallId: String(runtime.calls.length), messages: [] });
      const answer = '四台。[来源](' + a + ')';
      const grades = evaluateGraders(scenario, runtime.calls, answer);
      const result = summarizeCase(scenario, grades, runtime.calls, answer, 0);
      expect(result.readingSummary?.counts).toEqual({ added: 1, independent: 1, repeated: 1, unknown: 1, invalid: 1, unmatched: 0 });
      expect(result.readingSummary?.calls[2].repeated).toEqual(['count']);
      expect(JSON.stringify(result.readingSummary)).not.toContain('https://');
    } finally {
      await runtime.dispose();
    }
  });

  test('评测通过 SDK 记录主回答与补充回答的输入总量和单步峰值，缺失值不能计零', async () => {
    for (const missing of [false, true]) {
      let requests = 0;
      const provider = createOpenAICompatible({
        name: 'offline',
        baseURL: 'https://example.org/v1',
        apiKey: 'offline',
        fetch: async () => {
          const first = ++requests === 1;
          return Response.json({
            id: 'response',
            object: 'chat.completion',
            created: 1,
            model: 'offline',
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: first ? '' : '回答' } }],
            usage:
              !first && missing
                ? undefined
                : { prompt_tokens: first ? 20 : 38, completion_tokens: first ? 4 : 8, total_tokens: first ? 24 : 46 },
          });
        },
      });
      const result = await runSingleCase(provider.chatModel('offline'), naturalQuestion(), profile);
      expect(result.answer).toBe('回答');
      expect(result.modelUsage?.calls.map((item) => item.kind)).toEqual(['main', 'summary']);
      expect(result.modelUsage?.total.inputTokens).toBe(missing ? null : 58);
      expect(result.modelUsage?.peak.inputTokens).toBe(missing ? null : 38);
      expect(result.modelUsage?.total.outputTokens).toBe(missing ? null : 12);
    }
  });
});
