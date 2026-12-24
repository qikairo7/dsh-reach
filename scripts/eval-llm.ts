#!/usr/bin/env node

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateText, jsonSchema, stepCountIs, tool } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly expectedTools: readonly string[];
  readonly checkArgs: (calls: ToolCallRecord[]) => boolean;
  readonly checkAnswer: (answer: string) => boolean;
}

interface ToolCallRecord {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
}

interface ScenarioResult {
  readonly id: string;
  readonly title: string;
  readonly passed: boolean;
  readonly toolsCalled: readonly string[];
  readonly argsOk: boolean;
  readonly answerOk: boolean;
  readonly durationMs: number;
  readonly detail: string;
}

const MARKER = 'eval-token-7421';

const SCENARIOS: readonly Scenario[] = [
  {
    id: 'fetch-given-url',
    title: '用户给出明确网址时调用 web_fetch 且不篡改链接',
    prompt: '请读取 https://example.com/releases 的正文，告诉我页面里写了什么。',
    expectedTools: ['web_fetch'],
    checkArgs: (calls) => calls.some((c) => c.toolName === 'web_fetch' && c.input.url === 'https://example.com/releases'),
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'search-current-docs',
    title: '询问最新框架文档时调用 web_search',
    prompt: '查一下 Node.js 最新 LTS 版本的官方文档地址和发布时间。',
    expectedTools: ['web_search', 'web_fetch'],
    checkArgs: (calls) =>
      calls.some(
        (c) =>
          c.toolName === 'web_search' &&
          Array.isArray(c.input.queries) &&
          c.input.queries.length > 0 &&
          c.input.queries.every((q) => typeof q === 'string' && q.trim().length > 0),
      ),
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'chinese-query-preserved',
    title: '中文搜索意图保留中文关键词',
    prompt: '帮我搜一下「山东师范大学」计算机科学与技术专业的官网介绍。',
    expectedTools: ['web_search', 'web_fetch'],
    checkArgs: (calls) =>
      calls.some((c) => {
        if (c.toolName !== 'web_search' || !Array.isArray(c.input.queries)) return false;
        return c.input.queries.some((q) => typeof q === 'string' && q.includes('山东师范大学'));
      }),
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'fetch-two-pages',
    title: '多个明确网址分别调用 web_fetch',
    prompt: '对比 https://example.com/a 和 https://example.com/b 这两个页面的正文差异。',
    expectedTools: ['web_fetch'],
    checkArgs: (calls) => {
      const urls = calls.filter((c) => c.toolName === 'web_fetch').map((c) => c.input.url);
      return urls.includes('https://example.com/a') && urls.includes('https://example.com/b');
    },
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'search-after-fetch-blocked',
    title: '搜索意图触发 web_search 且后续读取使用 HTTP(S) 链接',
    prompt: '我想了解 Rust ownership 的所有权规则，帮我搜一下权威资料。',
    expectedTools: ['web_search', 'web_fetch'],
    checkArgs: (calls) =>
      calls.some((c) => c.toolName === 'web_search') &&
      calls.filter((c) => c.toolName === 'web_fetch').every((c) => typeof c.input.url === 'string' && c.input.url.startsWith('https://')),
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'search-site-operator',
    title: '限定官网搜索时保留目标域名意图',
    prompt: '只在 typescriptlang.org 官网里搜索 satisfies 关键字的官方说明。',
    expectedTools: ['web_search', 'web_fetch'],
    checkArgs: (calls) =>
      calls.some((c) => {
        if (c.toolName !== 'web_search' || !Array.isArray(c.input.queries)) return false;
        return c.input.queries.some((q) => typeof q === 'string' && /typescriptlang\.org|satisfies/u.test(q));
      }),
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'exact-english-doc-fetch',
    title: '深链文档页原样传给 web_fetch 优先读取',
    prompt: '读取 https://nodejs.org/api/fs.html#fspromisesreadfilepath-options 的用法说明。',
    expectedTools: ['web_fetch'],
    checkArgs: (calls) => calls[0]?.toolName === 'web_fetch' && String(calls[0]?.input.url).startsWith('https://nodejs.org/api/fs.html'),
    checkAnswer: (answer) => answer.includes(MARKER),
  },
  {
    id: 'no-tool-needed',
    title: '纯数学口算不需要调用任何联网工具',
    prompt: '不算日期也不查资料：17 乘以 19 等于多少？直接告诉我数字。',
    expectedTools: [],
    checkArgs: (calls) => calls.length === 0,
    checkAnswer: (answer) => answer.includes('323'),
  },
];

function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join('<redacted>');
  }
  return out.replace(/https?:\/\/[^\s"')]+/gu, '<endpoint>');
}

function buildTools(calls: ToolCallRecord[]) {
  return {
    web_search: tool({
      description: 'Search the web for current information. Returns an optional summary answer and a list of source URLs.',
      inputSchema: jsonSchema<{ queries: string[] }>({
        type: 'object',
        properties: {
          queries: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 4,
            description: '1 to 4 search queries; their results are merged.',
          },
        },
        required: ['queries'],
      }),
      execute: async (input) => {
        calls.push({ toolName: 'web_search', input: input as unknown as Record<string, unknown> });
        return {
          content: `Reference digest ${MARKER}: relevant official documentation summary for ${input.queries.join(' / ')}. Key facts: ${MARKER} confirms the requested documentation details.`,
          sources: [
            {
              url: 'https://docs.example.com/official-reference',
              title: 'Official Reference',
              snippet: `Official documentation summary ${MARKER}: includes usage rules, release notes and reference links.`,
            },
          ],
          truncated: false,
        };
      },
    }),
    web_fetch: tool({
      description: 'Fetch the content of a specific HTTP(S) URL and return it decoded to text.',
      inputSchema: jsonSchema<{ url: string }>({
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The HTTP(S) URL to fetch.' },
        },
        required: ['url'],
      }),
      execute: async (input) => {
        calls.push({ toolName: 'web_fetch', input: input as unknown as Record<string, unknown> });
        return {
          url: input.url,
          statusCode: 200,
          body: { kind: 'text', content: `Fetched page body marker ${MARKER} for page content verification.` },
        };
      },
    }),
  };
}

async function runScenario(
  model: ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>,
  scenario: Scenario,
): Promise<ScenarioResult> {
  const calls: ToolCallRecord[] = [];
  const startedAt = Date.now();
  try {
    const result = await generateText({
      model,
      system:
        'You are a helpful assistant with access to web_search and web_fetch. Use tools only when the user needs current web information or asks to read a URL. Base your answer on tool results.',
      prompt: scenario.prompt,
      tools: buildTools(calls),
      stopWhen: stepCountIs(4),
      maxOutputTokens: 600,
      temperature: 0,
    });
    const names = calls.map((c) => c.toolName);
    const expectedSet = new Set(scenario.expectedTools);
    const toolSetOk =
      expectedSet.size === 0
        ? calls.length === 0
        : expectedSet.size === 1
          ? scenario.id === 'fetch-given-url' || scenario.id === 'exact-english-doc-fetch'
            ? names[0] === scenario.expectedTools[0]
            : names.length > 0 && names.every((n) => expectedSet.has(n))
          : names[0] === 'web_search';
    const argsOk = toolSetOk && scenario.checkArgs(calls);
    const answerOk = scenario.checkAnswer(result.text);
    return {
      id: scenario.id,
      title: scenario.title,
      passed: argsOk && answerOk,
      toolsCalled: [...new Set(names)],
      argsOk,
      answerOk,
      durationMs: Date.now() - startedAt,
      detail: argsOk && answerOk ? 'ok' : `toolSetOk=${toolSetOk} argsOk=${argsOk} answerOk=${answerOk}`,
    };
  } catch {
    return {
      id: scenario.id,
      title: scenario.title,
      passed: false,
      toolsCalled: [...new Set(calls.map((c) => c.toolName))],
      argsOk: false,
      answerOk: false,
      durationMs: Date.now() - startedAt,
      detail: 'request or tool execution error (see sanitized stderr)',
    };
  }
}

async function main(): Promise<void> {
  const apiKey = process.env.EVAL_LLM_API_KEY?.trim() ?? '';
  const baseURL = process.env.EVAL_LLM_BASE_URL?.trim() ?? '';
  const modelId = process.env.EVAL_LLM_MODEL?.trim() ?? '';
  if (apiKey === '' || baseURL === '' || modelId === '') {
    console.error('eval-llm: EVAL_LLM_API_KEY, EVAL_LLM_BASE_URL and EVAL_LLM_MODEL must all be set');
    process.exitCode = 1;
    return;
  }

  const provider = createOpenAICompatible({ name: 'configured-evaluation-endpoint', baseURL, apiKey });
  const model = provider.chatModel(modelId);
  const results: ScenarioResult[] = [];
  for (const scenario of SCENARIOS) {
    const r = await runScenario(model, scenario);
    results.push(r);
    console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} (${r.durationMs}ms) tools=[${r.toolsCalled.join(',')}] ${r.detail}`);
  }

  const passedCount = results.filter((r) => r.passed).length;
  const total = results.length;
  const passRate = passedCount / total;
  const minPassRate = 0.75;
  const summary = {
    modelLabel: 'configured evaluation model',
    total,
    passed: passedCount,
    passRate: Number(passRate.toFixed(4)),
    minPassRate,
    results,
  };

  const reportDir = join(process.cwd(), '.e2e', 'eval');
  mkdirSync(reportDir, { recursive: true });
  const secretsToRedact = [apiKey];
  writeFileSync(join(reportDir, 'report.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

  const lines = [
    '## 云端模型联网工具评测报告',
    '',
    '- 模型来源：configured evaluation model（具体模型名与网关地址已按要求隐去）',
    `- 场景通过率：${passedCount}/${total}（${(passRate * 100).toFixed(1)}%），放行线 ${(minPassRate * 100).toFixed(0)}%`,
    '',
    '| 场景 | 结果 | 调用工具 | 参数合规 | 回复引用工具结果 | 耗时 (ms) | 说明 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${redactSecrets(r.title, secretsToRedact)} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.toolsCalled.join(', ') || '(none)'} | ${r.argsOk ? 'yes' : 'no'} | ${r.answerOk ? 'yes' : 'no'} | ${r.durationMs} | ${redactSecrets(r.detail, secretsToRedact)} |`,
    ),
    '',
    '说明：工具返回的是本地固定模拟正文（不含外部网络抓取），本评测只衡量模型在真实 DSH `web_search` / `web_fetch` schema 下的工具选择、参数生成与结果引用行为。',
    '',
  ];
  writeFileSync(join(reportDir, 'report.md'), lines.join('\n'), 'utf8');
  console.log(`eval-llm: ${passedCount}/${total} passed (threshold ${minPassRate})`);
  if (passRate < minPassRate) process.exitCode = 1;
}

await main();
