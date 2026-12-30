import { join, resolve, sep } from 'node:path';
import { expect, test } from 'e2e';
import {
  estimatedCost,
  sanitizeJsonReport,
  sanitizeReportText,
  tokenUsageFromStep,
  workspaceRelativePath,
} from '../config/evaluation-metadata.ts';
import {
  evaluateAgent,
  evaluateTools,
  fetchPage,
  rejectEvaluationConfiguration,
  type EvaluationOptions,
} from './support/evaluation-cli.ts';

const search = { name: 'web_search', input: { queries: ['Rust ownership'] } };
const secure = fetchPage('https://example.com');
const pricing = JSON.stringify({ version: 'fixture-v1', currency: 'USD', inputPerMillion: 2, outputPerMillion: 4 });
const unknownUsage = {
  tokens: { inputTokens: null, outputTokens: null, totalTokens: null },
  cost: { currency: null, input: null, output: null, total: null },
};

function expectPrivateText(text: string, baseURL: string): void {
  expect(text).not.toContain('offline-evaluation-key');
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
    expect(evaluated.report.metadata).toMatchObject({
      schema: 'dsh-evaluation-metadata-v1',
      modelId: 'offline',
      endpointAlias: 'fixture-tools',
    });
    expect(evaluated.report.metadata.runId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(evaluated.report.metadata.git.revision).toMatch(/^[a-f0-9]{40}$/u);
    expect(evaluated.report.metadata.git.dirty).toBe(false);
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
    expect(evaluated.report.metadata).toMatchObject({ modelId: 'offline', endpointAlias: 'fixture-agent' });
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
    expect(unknown.markdown).toContain('估算费用：未知');
  });

  test('部分原始用量不会按零计费，绝对路径在回答和报告中脱敏', async () => {
    expect(tokenUsageFromStep({ raw: { total_tokens: 5 } })).toEqual(unknownUsage.tokens);
    expect(tokenUsageFromStep({ raw: { prompt_tokens: 2_000_000, completion_tokens: 1_000_000 } })).toEqual({
      inputTokens: 2_000_000,
      outputTokens: 1_000_000,
      totalTokens: 3_000_000,
    });
    expect(tokenUsageFromStep({ raw: { prompt_tokens: 10, completion_tokens: '10' } })).toEqual(unknownUsage.tokens);
    const privateReply = '搜索服务不可用。 /tmp/private-data \\\\server\\share\\secret /workspace2/private';
    const evaluated = await evaluateAgent('dsh-search-all-disabled-seeded', [privateReply], {
      usage: null,
      expectedAnswer: '搜索服务不可用。 <private-path>',
    });
    const text = JSON.stringify(evaluated.report);
    expect(text).not.toContain('/tmp/private-data');
    expect(text).not.toContain('\\\\server\\share\\secret');
    expect(text).not.toContain('/workspace2/private');
    expect(text).toContain('<private-path>');
  });

  test('脱敏覆盖规范化端点、冒号路径与工作区越界目录', () => {
    const root = resolve('workspace-root');
    const endpoint = 'https://PRIVATE.example:443/v1/';
    expect(sanitizeReportText('endpoint https://private.example/v1/chat/completions; public https://example.com/a', root, [endpoint])).toBe(
      'endpoint <configured-endpoint>; public https://example.com/a',
    );
    expect(
      sanitizeReportText('https://user:evaluation-key@private.example/v1/chat', root, [
        'evaluation-key',
        'https://user:evaluation-key@private.example/v1',
      ]),
    ).toBe('<configured-endpoint>');
    expect(
      sanitizeReportText('【https://private.example/v1/chat】 [https://PRIVATE.example:443/v1] | https://private.example/v1。', root, [
        endpoint,
      ]),
    ).toBe('【<configured-endpoint>】 [<configured-endpoint>] | <configured-endpoint>。');
    expect(
      sanitizeReportText('“https://private.example/v1” ［https://private.example/v1］ https://private.example/v1:', root, [endpoint]),
    ).toBe('“<configured-endpoint>” ［<configured-endpoint>］ <configured-endpoint>:');
    expect(sanitizeReportText('path:/tmp/private', root)).toBe('path:<private-path>');
    expect(sanitizeReportText('path:C:\\private\\secret', root)).toBe('path:<private-path>');
    expect(sanitizeReportText('path:\\\\server\\share\\secret', root)).toBe('path:<private-path>');
    expect(sanitizeReportText('//server/share/secret', root)).toBe('<private-path>');
    expect(sanitizeReportText('path://server/share/secret', root)).toBe('path:<private-path>');
    expect(sanitizeReportText('public https://example.com/a', root)).toBe('public https://example.com/a');
    expect(sanitizeReportText(root + sep + '..' + sep + 'private' + sep + 'secret', root)).toBe('<private-path>');
    expect(sanitizeReportText(join(root, 'tests', 'report.json'), root)).toBe('<workspace>/tests/report.json');
  });

  test('显式 profile 记录配置标识且不泄露工作区外路径', async () => {
    const profile = resolve(import.meta.dirname, 'agent-eval/profiles/improved-v1.json');
    const evaluated = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], {
      usage: null,
      profile,
    });
    expect(evaluated.report.profile).toEqual({ id: 'improved-v1', path: '<outside-workspace>' });
    const text = JSON.stringify(evaluated.report) + evaluated.markdown + evaluated.logs;
    expect(text).not.toContain(profile);
  });

  test('缺失用量不产生零费用，报告路径不保留工作区外相对路径', async () => {
    expect(estimatedCost(unknownUsage.tokens, null)).toEqual(unknownUsage.cost);
    const missing = await evaluateAgent('dsh-search-all-disabled-seeded', ['搜索服务不可用。'], { usage: null });
    expect(missing.report.usage.tokens).toEqual(unknownUsage.tokens);
    expect(missing.report.usage.cost).toEqual(unknownUsage.cost);
    expect(missing.report.metadata.git).toEqual({ revision: null, dirty: null });
    expect(missing.report.profile.path).toBeNull();
    expect(workspaceRelativePath('../secret', '/repo')).toBe('<outside-workspace>');
  });

  const invalidPricing: readonly [string, EvaluationOptions][] = [
    ['损坏 JSON', { pricing: '{' }],
    ['非对象', { pricing: '[]' }],
    [
      '额外字段',
      {
        pricing: JSON.stringify({
          version: 'v1',
          currency: 'USD',
          inputPerMillion: 1,
          outputPerMillion: 2,
          baseURL: 'https://private.example',
        }),
      },
    ],
    ['负价格', { pricing: JSON.stringify({ version: 'v1', currency: 'USD', inputPerMillion: -1, outputPerMillion: 2 }) }],
    ['非有限价格', { pricing: '{"version":"v1","currency":"USD","inputPerMillion":1e400,"outputPerMillion":2}' }],
    ['价格字符串', { pricing: JSON.stringify({ version: 'v1', currency: 'USD', inputPerMillion: '1', outputPerMillion: 2 }) }],
    ['不安全版本', { pricing: JSON.stringify({ version: 'v1 secret', currency: 'USD', inputPerMillion: 1, outputPerMillion: 2 }) }],
    ['空配置', { pricing: '' }],
    ['路径版本', { pricing: JSON.stringify({ version: 'C:/private', currency: 'USD', inputPerMillion: 1, outputPerMillion: 2 }) }],
    ['不安全别名', { alias: 'https://private.example/key' }],
  ];
  for (const [name, options] of invalidPricing) {
    test(`无效配置在模型请求前失败：${name}`, async () => {
      await rejectEvaluationConfiguration('tools', options);
    });
  }

  test('Agent 评测在子进程启动前拒绝无效价格与币种', async () => {
    await rejectEvaluationConfiguration('agent', {
      pricing: JSON.stringify({ version: 'v1', currency: 'USD key', inputPerMillion: 1, outputPerMillion: 2 }),
    });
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
