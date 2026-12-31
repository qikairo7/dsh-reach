import { join, resolve, sep } from 'node:path';
import { expect, test } from 'e2e';
import { sanitizeJsonReport } from '../config/evaluation-metadata.ts';
import {
  apiKey,
  search,
  secure,
  evaluateAgent,
  evaluateTools,
  rejectEvaluationConfiguration,
  type EvaluationOptions,
} from './support/evaluation-cli.ts';

const pricing = JSON.stringify({ version: 'fixture-v1', currency: 'USD', inputPerMillion: 2, outputPerMillion: 4 });
const unknownUsage = {
  tokens: { inputTokens: null, outputTokens: null, totalTokens: null },
  cost: { currency: null, input: null, output: null, total: null },
};

const profile = resolve(import.meta.dirname, 'agent-eval/profiles/improved-v1.json');

function expectPrivateText(text: string, baseURL: string): void {
  expect(text).not.toContain(apiKey);
  expect(text).not.toContain(baseURL);
}

test.describe('评测报告元数据', { platforms: ['node'], tags: ['standards', 'agent-eval', 'smoke'] }, () => {
  test('报告对象键脱敏，模型标识在请求前校验', async () => {
    const sanitized = sanitizeJsonReport('{"C:/private":"fixture-key","owner@example.com":"value"}', process.cwd(), ['fixture-key']);
    expect(sanitized).not.toContain('C:/private');
    expect(sanitized).not.toContain('owner@example.com');
    expect(sanitized).not.toContain('fixture-key');
    for (const target of ['tools', 'agent'] as const) {
      await rejectEvaluationConfiguration(target, { model: 'https://private.example/model' });
      await rejectEvaluationConfiguration(target, { model: 'C:/private/model' });
    }
  });

  test('工具评测记录模型、真实 Git、场景集、Token 与费用', async () => {
    const evaluated = await evaluateTools([search, secure], {
      pricing,
      alias: 'fixture-tools',
      git: true,
      usage: { prompt_tokens: 2_000_000, completion_tokens: 1_000_000, total_tokens: 3_000_000 },
    });
    expect(evaluated.report.scenarioSet).toEqual({ selected: 8, passed: 2, ids: expect.arrayContaining(['search-safe-followup']) });
    expect(evaluated.report.pricing).toEqual({ version: 'fixture-v1', currency: 'USD', inputPerMillion: 2, outputPerMillion: 4 });
    expect(evaluated.report.usage).toEqual({
      tokens: unknownUsage.tokens,
      cost: { currency: 'USD', input: null, output: null, total: null },
    });
    expect(evaluated.markdown).toContain('dsh-evaluation-metadata-v1');
    expect(evaluated.markdown).toContain('估算费用：未知');
    expectPrivateText(JSON.stringify(evaluated.report) + evaluated.markdown + evaluated.logs, evaluated.baseURL);
  });

  test('Agent 评测记录用例摘要与费用，缺失用量和价格保持未知', async () => {
    const evaluated = await evaluateAgent('dsh-search-all-disabled-recovery', [search, '搜索失败：上游搜索服务不可用。'], {
      pricing,
      alias: 'fixture-agent',
      usage: { prompt_tokens: 100_000, completion_tokens: 25_000 },
    });
    expect(evaluated.report.cases).toMatchObject({
      selected: 1,
      ids: ['dsh-search-all-disabled-recovery'],
      clusters: ['search-provider-outage'],
    });
    expect(evaluated.report.cases.available).toBeGreaterThan(1);
    expect(evaluated.report.profile.id).toBe('baseline-dsh-agents');
    expect(evaluated.report.usage).toEqual({
      tokens: { inputTokens: 200_000, outputTokens: 50_000, totalTokens: 250_000 },
      cost: { currency: 'USD', input: 0.4, output: 0.2, total: 0.6 },
    });
    const unknown = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], { usage: null });
    expect(unknown.report.usage).toEqual(unknownUsage);
    expect(unknown.report.profile.path).toBeNull();
    expect(unknown.markdown).toContain('估算费用：未知');
  });

  test('部分原始用量不会按零计费，绝对路径在回答和报告中脱敏', { tags: ['good'] }, async () => {
    const privateReply = '搜索服务不可用。 /tmp/private-data \\\\server\\share\\secret /workspace2/private';
    const evaluated = await evaluateAgent('dsh-search-all-disabled-seeded', [privateReply], {
      pricing,
      usage: { total_tokens: 5 },
      expectedAnswer: '搜索服务不可用。 <private-path>',
    });
    const unavailable = { tokens: unknownUsage.tokens, cost: { ...unknownUsage.cost, currency: 'USD' } };
    expect(evaluated.report.usage).toEqual(unavailable);
    expect(evaluated.markdown).toContain('估算费用：未知 USD');
    const text = JSON.stringify(evaluated.report);
    expect(text).not.toContain('/tmp/private-data');
    expect(text).not.toContain('\\\\server\\share\\secret');
    expect(text).not.toContain('/workspace2/private');
    expect(text).toContain('<private-path>');
    const invalid = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], {
      pricing,
      usage: { prompt_tokens: 10, completion_tokens: '10' },
      expectedAnswer: /^RUN_ERROR:/u,
    });
    expect(invalid.report.usage).toEqual(unavailable);
    expect(invalid.result.modelUsage?.calls[0]?.status).toBe('error');
    const partial = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], {
      pricing,
      usage: { prompt_tokens: 10, output_tokens: '10' },
    });
    expect(partial.report.usage).toEqual(unavailable);
    expect(partial.result.modelUsage?.calls[0]?.status).toBe('completed');
  });

  test('脱敏覆盖规范化端点、冒号路径与工作区越界目录', { tags: ['good'] }, async () => {
    const examples = [
      [
        'endpoint https://private.example/v1/chat/completions; public https://example.com/a',
        'endpoint <configured-endpoint>; public https://example.com/a',
      ],
      ['https://user:' + apiKey + '@private.example/v1/chat', '<configured-endpoint>'],
      [
        '【https://private.example/v1/chat】 [https://PRIVATE.example:443/v1] | https://private.example/v1。',
        '【<configured-endpoint>】 [<configured-endpoint>] | <configured-endpoint>。',
      ],
      [
        '“https://private.example/v1” ［https://private.example/v1］ https://private.example/v1:',
        '“<configured-endpoint>” ［<configured-endpoint>］ <configured-endpoint>:',
      ],
      ['path:/tmp/private', 'path:<private-path>'],
      ['path:C:\\private\\secret', 'path:<private-path>'],
      ['path:\\\\server\\share\\secret', 'path:<private-path>'],
      ['//server/share/secret', '<private-path>'],
      ['path://server/share/secret', 'path:<private-path>'],
      ['public https://example.com/a', 'public https://example.com/a'],
    ];
    const evaluated = await evaluateAgent(
      'dsh-search-all-disabled-seeded',
      (root) => [
        [...examples.map(([raw]) => raw), root + sep + '..' + sep + 'private' + sep + 'secret', join(root, 'tests', 'report.json')].join(
          '\n',
        ),
      ],
      {
        normalizedEndpoint: true,
        pricing,
        usage: { input_tokens: 0, output_tokens: 40 },
        expectedAnswer: [...examples.map(([, expected]) => expected), '<private-path>', '<workspace>/tests/report.json'].join('\n'),
      },
    );
    expect(evaluated.report.usage).toEqual({
      tokens: { inputTokens: 0, outputTokens: 40, totalTokens: 40 },
      cost: { currency: 'USD', input: 0, output: 0.00016, total: 0.00016 },
    });
    const output = JSON.stringify(evaluated.report) + evaluated.logs + evaluated.markdown;
    expectPrivateText(output, evaluated.baseURL);
    expect(output.toLowerCase()).not.toContain('private.example');
  });

  test('显式 profile 记录配置标识且不泄露工作区外路径', async () => {
    const evaluated = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], {
      usage: { prompt_tokens: 2_000_000, completion_tokens: 1_000_000 },
      pricing,
      profile,
    });
    expect(evaluated.report.usage).toEqual({
      tokens: { inputTokens: 2_000_000, outputTokens: 1_000_000, totalTokens: 3_000_000 },
      cost: { currency: 'USD', input: 4, output: 4, total: 8 },
    });
    expect(evaluated.report.profile).toEqual({ id: 'improved-v1', path: '<outside-workspace>' });
    const text = JSON.stringify(evaluated.report) + evaluated.markdown + evaluated.logs;
    expect(text).not.toContain(profile);
  });

  test('缺失用量不产生零费用，报告路径不保留工作区外相对路径', async () => {
    const missing = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], {
      profile,
      relativeProfile: true,
      usage: null,
      pricing,
    });
    expect(missing.report.profile.path).toBe('<outside-workspace>');
    expect(missing.report.usage).toEqual({ tokens: unknownUsage.tokens, cost: { ...unknownUsage.cost, currency: 'USD' } });
    expect(JSON.stringify(missing.report) + missing.logs + missing.markdown).not.toContain('private-profile.json');
    const zero = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], {
      pricing,
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    });
    expect(zero.report.usage).toEqual({
      tokens: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      cost: { currency: 'USD', input: 0, output: 0, total: 0 },
    });
    expect(zero.markdown).toContain('估算费用：0 USD');
  });

  const validPricing = { version: 'v1', currency: 'USD', inputPerMillion: 1, outputPerMillion: 2 };
  const invalidPrice = 'EVAL_LLM_PRICING.inputPerMillion must be a finite non-negative number';
  const invalidVersion = 'EVAL_LLM_PRICING.version must be a safe literal';
  const invalidPricing: readonly [string, EvaluationOptions, string][] = [
    ['损坏 JSON', { pricing: '{' }, 'EVAL_LLM_PRICING must be valid JSON'],
    ['非对象', { pricing: '[]' }, 'EVAL_LLM_PRICING must be a JSON object'],
    [
      '额外字段',
      { pricing: JSON.stringify({ ...validPricing, baseURL: 'https://private.example' }) },
      'EVAL_LLM_PRICING contains unsupported fields',
    ],
    ['负价格', { pricing: JSON.stringify({ ...validPricing, inputPerMillion: -1 }) }, invalidPrice],
    ['非有限价格', { pricing: '{"version":"v1","currency":"USD","inputPerMillion":1e400,"outputPerMillion":2}' }, invalidPrice],
    ['价格字符串', { pricing: JSON.stringify({ ...validPricing, inputPerMillion: '1' }) }, invalidPrice],
    ['不安全版本', { pricing: JSON.stringify({ ...validPricing, version: 'v1 secret' }) }, invalidVersion],
    ['空配置', { pricing: '' }, 'EVAL_LLM_PRICING must be a JSON object'],
    ['路径版本', { pricing: JSON.stringify({ ...validPricing, version: 'C:/private' }) }, invalidVersion],
    ['不安全别名', { alias: 'https://private.example/key' }, 'EVAL_LLM_ENDPOINT_ALIAS must be a safe literal'],
  ];
  for (const [name, options, reason] of invalidPricing) {
    test(`无效配置在模型请求前失败：${name}`, async () => {
      await rejectEvaluationConfiguration('tools', options, reason);
    });
  }

  test('Agent 评测在子进程启动前拒绝无效价格与币种', async () => {
    await rejectEvaluationConfiguration(
      'agent',
      {
        pricing: JSON.stringify({ ...validPricing, currency: 'USD key' }),
      },
      'EVAL_LLM_PRICING.currency must be a safe literal',
    );
  });
  test('工具评测结果仍保留主线通过率门槛与错误脱敏', async () => {
    const evaluated = await evaluateTools([search]);
    expect(evaluated.result).toMatchObject({
      passed: false,
      argsOk: false,
      answerOk: true,
      toolsCalled: ['web_search'],
      detail: 'toolSetOk=false argsOk=false answerOk=true',
    });
    expect(evaluated.logs).toContain('eval-llm:');
    expectPrivateText(evaluated.logs + JSON.stringify(evaluated.report), evaluated.baseURL);
  });
});
