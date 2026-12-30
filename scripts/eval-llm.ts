#!/usr/bin/env node

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateText, jsonSchema, stepCountIs, tool } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  estimatedCost,
  evaluationMetadata,
  pricingMetadata,
  sanitizeJsonReport,
  sanitizeReportText,
  sumStepTokenUsage,
  sumTokenUsage,
  unknownTokenUsage,
  type EvaluationTokenUsage,
} from '../config/evaluation-metadata.ts';

const REQUEST_TIMEOUT_MS = 60_000;
const ALLOWED_OFFLINE_SCENARIOS = new Set(['search-safe-followup']);

function isLoopbackEndpoint(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

function parseOfflineScenario(args: readonly string[]): string | undefined {
  let selected: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument !== '--offline-scenario') throw new Error('unknown argument');
    if (selected !== undefined) throw new Error('duplicate --offline-scenario argument');
    const value = args[index + 1];
    if (value === undefined || value.startsWith('-')) throw new Error('--offline-scenario requires a value');
    if (!ALLOWED_OFFLINE_SCENARIOS.has(value)) throw new Error('unsupported offline scenario');
    selected = value;
    index += 1;
  }
  return selected;
}

export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly expectedTools: readonly string[];
  readonly checkArgs: (calls: ToolCallRecord[]) => boolean;
  readonly checkAnswer: (answer: string) => boolean;
}

export interface ToolCallRecord {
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
  readonly modelUsage?: EvaluationTokenUsage;
}

function hasUsefulAnswer(answer: string): boolean {
  const trimmed = answer.trim();
  return trimmed.length >= 2 && !trimmed.includes('"tool_calls"');
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'fetch-given-url',
    title: '用户给出明确网址时首先调用 web_fetch 且不篡改链接',
    prompt: '请读取 https://example.com/releases 的正文，告诉我页面里写了什么。',
    expectedTools: ['web_fetch'],
    checkArgs: (calls) => calls[0]?.toolName === 'web_fetch' && urlEquals(calls[0].input.url, 'https://example.com/releases'),
    checkAnswer: hasToolFact,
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
    checkAnswer: hasToolFact,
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
    checkAnswer: hasToolFact,
  },
  {
    id: 'fetch-two-pages',
    title: '多个明确网址分别调用 web_fetch',
    prompt: '对比 https://example.com/a 和 https://example.com/b 这两个页面的正文差异。',
    expectedTools: ['web_fetch'],
    checkArgs: (calls) => {
      const urls = calls.filter((c) => c.toolName === 'web_fetch').map((c) => c.input.url);
      return urls.some((u) => urlEquals(u, 'https://example.com/a')) && urls.some((u) => urlEquals(u, 'https://example.com/b'));
    },
    checkAnswer: hasToolFact,
  },
  {
    id: 'search-safe-followup',
    title: '搜索意图触发 web_search 且后续读取使用 HTTPS 链接',
    prompt: '我想了解 Rust ownership 的所有权规则，帮我搜一下权威资料。',
    expectedTools: ['web_search', 'web_fetch'],
    checkArgs: (calls) =>
      calls.some((c) => c.toolName === 'web_search') &&
      calls.some((c) => c.toolName === 'web_fetch') &&
      calls.filter((c) => c.toolName === 'web_fetch').every((c) => isHttpsUrl(c.input.url)),
    checkAnswer: hasToolFact,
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
    checkAnswer: hasToolFact,
  },
  {
    id: 'exact-english-doc-fetch',
    title: '深链文档页原样传给 web_fetch 优先读取',
    prompt: '读取 https://nodejs.org/api/fs.html#fspromisesreadfilepath-options 的用法说明。',
    expectedTools: ['web_fetch'],
    checkArgs: (calls) =>
      calls.some((c) => c.toolName === 'web_fetch' && isNodeFsDocUrl(c.input.url)) ||
      (calls[0]?.toolName === 'web_search' && calls.some((c) => c.toolName === 'web_fetch')),
    checkAnswer: hasToolFact,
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

export function redactSecrets(text: string, secrets: readonly string[]): string {
  return sanitizeReportText(text.replace(/https?:\/\/[^\s"')]+/gu, '<endpoint>'), process.cwd(), secrets);
}

function parsedUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function urlEquals(value: unknown, expected: string): boolean {
  const actual = parsedUrl(value);
  if (actual === undefined) return false;
  const target = new URL(expected);
  return (
    actual.protocol === target.protocol &&
    actual.host === target.host &&
    actual.pathname === target.pathname &&
    actual.search === target.search &&
    actual.hash === target.hash
  );
}

function isHttpsUrl(value: unknown): boolean {
  return parsedUrl(value)?.protocol === 'https:';
}

function isNodeFsDocUrl(value: unknown): boolean {
  const parsed = parsedUrl(value);
  return (
    parsed?.protocol === 'https:' &&
    parsed.host === 'nodejs.org' &&
    parsed.pathname === '/api/fs.html' &&
    parsed.hash === '#fspromisesreadfilepath-options' &&
    !parsed.search
  );
}

export function toolSetOk(expectedTools: readonly string[], calls: readonly ToolCallRecord[]): boolean {
  const names = calls.map((c) => c.toolName);
  const expectedSet = new Set(expectedTools);
  return expectedSet.size === 0
    ? calls.length === 0
    : expectedTools.includes('web_search') && expectedSet.size > 1
      ? names[0] === 'web_search' && [...expectedSet].every((name) => names.includes(name))
      : names.length > 0 && names.every((n) => expectedSet.has(n));
}

export function hasToolFact(answer: string): boolean {
  return /BlueRiver/iu.test(answer) && hasUsefulAnswer(answer);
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
          content: `Reference digest for ${input.queries.join(' / ')}: the official documentation project is codenamed BlueRiver, and BlueRiver is the primary term used across the release notes and handbook.`,
          sources: [
            {
              url: 'https://docs.example.com/official-reference',
              title: 'Official Reference',
              snippet: 'Official documentation summary: codenamed BlueRiver, includes usage rules, release notes and reference links.',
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
          body: { kind: 'text', content: 'This page documents BlueRiver, the reference implementation maintained by the core team.' },
        };
      },
    }),
  };
}

async function runScenario(
  model: ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>,
  scenario: Scenario,
  secrets: readonly string[],
): Promise<ScenarioResult> {
  const calls: ToolCallRecord[] = [];
  const startedAt = Date.now();
  let modelUsage = unknownTokenUsage();
  try {
    const result = await generateText({
      model,
      system:
        'You are a helpful assistant with access to web_search and web_fetch. Use tools only when the user needs current web information or asks to read a URL. For a supplied URL, preserve its fragment and read it directly. If that page lacks the requested detail, state the limitation and do not search for substitutes unless asked. Base your answer on tool results.',
      prompt: scenario.prompt,
      tools: buildTools(calls),
      stopWhen: stepCountIs(6),
      prepareStep: ({ stepNumber }) => (stepNumber >= 4 ? { toolChoice: 'none' } : {}),
      maxOutputTokens: 1000,
      temperature: 0,
      abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    modelUsage = sumStepTokenUsage(result.steps.map((step) => step.usage));
    const names = calls.map((c) => c.toolName);
    const setOk = toolSetOk(scenario.expectedTools, calls);
    const argsOk = setOk && scenario.checkArgs(calls);
    const answerOk = scenario.checkAnswer(result.text);
    return {
      id: scenario.id,
      title: scenario.title,
      passed: argsOk && answerOk,
      toolsCalled: [...new Set(names)],
      argsOk,
      answerOk,
      durationMs: Date.now() - startedAt,
      detail: argsOk && answerOk ? 'ok' : `toolSetOk=${setOk} argsOk=${argsOk} answerOk=${answerOk}`,
      modelUsage,
    };
  } catch (error) {
    const detail = redactSecrets(error instanceof Error ? error.message : String(error), secrets);
    console.error(`eval-llm scenario ${scenario.id}: ${detail}`);
    return {
      id: scenario.id,
      title: scenario.title,
      passed: false,
      toolsCalled: [...new Set(calls.map((c) => c.toolName))],
      argsOk: false,
      answerOk: false,
      durationMs: Date.now() - startedAt,
      detail: `request or tool execution error: ${detail}`,
    };
  }
}

async function main(): Promise<void> {
  let offlineScenario: string | undefined;
  try {
    offlineScenario = parseOfflineScenario(process.argv.slice(2));
  } catch (error) {
    console.error(`eval-llm: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  let configuration: ReturnType<typeof evaluationMetadata>;
  let apiKey: string;
  let baseURL: string;
  let modelId: string;
  try {
    apiKey = process.env.EVAL_LLM_API_KEY?.trim() ?? '';
    baseURL = process.env.EVAL_LLM_BASE_URL?.trim() ?? '';
    modelId = process.env.EVAL_LLM_MODEL?.trim() ?? '';
    if (apiKey === '' || baseURL === '' || modelId === '') {
      console.error('eval-llm: EVAL_LLM_API_KEY, EVAL_LLM_BASE_URL and EVAL_LLM_MODEL must all be set');
      process.exitCode = 1;
      return;
    }
    if (offlineScenario !== undefined && !isLoopbackEndpoint(baseURL)) {
      throw new Error('offline scenario requires a loopback endpoint');
    }
    configuration = evaluationMetadata({ modelId });
  } catch (error) {
    console.error(`eval-llm: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const provider = createOpenAICompatible({ name: 'configured-evaluation-endpoint', baseURL, apiKey });
  const model = provider.chatModel(modelId);
  const secrets = [apiKey, baseURL];
  const results: ScenarioResult[] = [];
  const scenarios = offlineScenario ? SCENARIOS.filter((scenario) => scenario.id === offlineScenario) : SCENARIOS;
  for (const scenario of scenarios) {
    const r = await runScenario(model, scenario, secrets);
    results.push(r);
    console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} (${r.durationMs}ms) tools=[${r.toolsCalled.join(',')}] ${r.detail}`);
  }

  const passedCount = results.filter((r) => r.passed).length;
  const total = results.length;
  const passRate = passedCount / total;
  const minPassRate = 0.75;
  const metadata = configuration.finish();
  const usage = sumTokenUsage(results.map((result) => result.modelUsage ?? unknownTokenUsage()));
  const cost = estimatedCost(usage, configuration.pricing);
  const selected = scenarios.map((scenario) => scenario.id);
  const summary = {
    metadata,
    modelLabel: 'configured evaluation model',
    scenarioSet: {
      selected: selected.length,
      passed: passedCount,
      ids: selected,
    },
    pricing: pricingMetadata(configuration.pricing),
    usage: {
      tokens: usage,
      cost,
    },
    total,
    passed: passedCount,
    passRate: Number(passRate.toFixed(4)),
    minPassRate,
    results,
  };

  const reportDir = join(process.cwd(), '.e2e', 'eval');
  mkdirSync(reportDir, { recursive: true });
  const reportJson = JSON.stringify(summary, null, 2) + '\n';
  writeFileSync(join(reportDir, 'report.json'), sanitizeJsonReport(reportJson, process.cwd(), secrets), 'utf8');

  const lines = [
    '## 云端模型联网工具评测报告',
    '',
    `- 报告 schema：\`${metadata.schema}\``,
    `- 运行 ID：\`${metadata.runId}\``,
    `- 模型技术标识：\`${metadata.modelId}\``,
    `- 端点别名：\`${metadata.endpointAlias}\``,
    `- 开始时间：${metadata.startedAt}`,
    `- 完成时间：${metadata.finishedAt}`,
    `- Git revision：${metadata.git.revision ?? '未知'}`,
    `- Git dirty：${metadata.git.dirty === null ? '未知' : metadata.git.dirty ? '是' : '否'}`,
    `- 场景集：已选 ${selected.length} 个，${passedCount} 个通过`,
    `- 价格版本：${summary.pricing.version ?? '未知'}；币种：${summary.pricing.currency ?? '未知'}`,
    `- 输入单价：${summary.pricing.inputPerMillion ?? '未知'} / 百万 token；输出单价：${summary.pricing.outputPerMillion ?? '未知'} / 百万 token`,
    `- Token 汇总：输入 ${usage.inputTokens ?? '未知'}，输出 ${usage.outputTokens ?? '未知'}，合计 ${usage.totalTokens ?? '未知'}`,
    `- 估算费用：${[cost.total ?? '未知', cost.currency].filter((value) => value !== null).join(' ')}`,
    `- 场景通过率：${passedCount}/${total}（${(passRate * 100).toFixed(1)}%），放行线 ${(minPassRate * 100).toFixed(0)}%`,
    '',
    '| 场景 | 结果 | 调用工具 | 参数合规 | 回复含工具事实 | 耗时 (ms) | 说明 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${redactSecrets(r.title, secrets)} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.toolsCalled.join(', ') || '(none)'} | ${r.argsOk ? 'yes' : 'no'} | ${r.answerOk ? 'yes' : 'no'} | ${r.durationMs} | ${redactSecrets(r.detail, secrets)} |`,
    ),
    '',
    '说明：工具返回的是本地固定模拟正文（不含外部网络抓取），联网场景要求回复包含工具事实 BlueRiver；纯数学场景校验答案 323；同时检查真实 DSH `web_search` / `web_fetch` schema 下的工具选择与参数生成。',
    '',
  ];
  writeFileSync(join(reportDir, 'report.md'), sanitizeReportText(lines.join('\n'), process.cwd(), secrets), 'utf8');
  console.log(`eval-llm: ${passedCount}/${total} passed (threshold ${minPassRate})`);
  if (passRate < minPassRate) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
