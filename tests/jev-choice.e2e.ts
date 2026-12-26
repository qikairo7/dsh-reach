import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from 'e2e';

function probe(source: string, apiKey = 'offline-test-key') {
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: resolve(import.meta.dirname, '..'),
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, TYPESAFE_AI_API_KEY: apiKey },
  });
  return JSON.parse(output.trim().split('\n').at(-1) ?? '');
}

test.describe('Jev Choice 复核原因分类', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('仅传既有汇总计数与固定 Choice 问题，返回所选原因', () => {
    const result = probe(`
      const requests = [];
      globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        requests.push({ url: String(url), body });
        return Response.json({
          model: body.model,
          answers: {
            reviewReason: {
              type: 'choice',
              choice: 'empty_catches',
              probabilities: {
                forwarding_wrappers: 0.05,
                empty_catches: 0.8,
                test_coverage_shift: 0.05,
                trailing_bare_returns: 0.02,
                broad_source_churn: 0.03,
                unclear_from_counts: 0.05,
              },
              confidence: 0.8,
            },
          },
          usage: { input_tokens: 40, output_tokens: 12 },
        });
      };
      const { classifyReviewReason } = await import('./scripts/pr-review/jev.ts');
      const signals = {
        files: 3, sourceAdded: 120, sourceDeleted: 10, testsAdded: 0, testsDeleted: 4,
        functions: 5, forwarders: 1, emptyCatches: 3, trailingBareReturns: 0,
        extraCount: 99,
      };
      const classified = await classifyReviewReason(signals);
      console.log(JSON.stringify({ classified, requests }));
    `);
    expect(result.requests).toHaveLength(1);
    const [{ url, body }] = result.requests;
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(body.model).toBe('jev-1.16.0');
    expect(body.state).toEqual({
      files: 3,
      sourceAdded: 120,
      sourceDeleted: 10,
      testsAdded: 0,
      testsDeleted: 4,
      functions: 5,
      forwarders: 1,
      emptyCatches: 3,
      trailingBareReturns: 0,
    });
    expect(Object.keys(body.questions)).toHaveLength(1);
    const question = Object.values(body.questions)[0] as { type: string; instructions: string; criteria: Record<string, string> };
    expect(String(question.type)).toBe('choice');
    expect(typeof question.instructions).toBe('string');
    expect(Object.keys(question.criteria)).toContain('empty_catches');
    expect(result.classified).toEqual({ reason: 'empty_catches', confidence: 0.8, model: 'jev-1.16.0' });
  });

  test('干净通过不触发分类，否决或低置信度触发且分类失败保持阻断', () => {
    const result = probe(`
      const requests = [];
      let failChoice = false;
      globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        requests.push(body);
        if (body.questions.reviewReason) {
          if (failChoice) return Response.json({ error: 'boom' }, { status: 503 });
          return Response.json({
            model: body.model,
            answers: {
              reviewReason: {
                type: 'choice',
                choice: 'forwarding_wrappers',
                probabilities: {
                  forwarding_wrappers: 0.9,
                  empty_catches: 0.02,
                  test_coverage_shift: 0.02,
                  trailing_bare_returns: 0.02,
                  broad_source_churn: 0.02,
                  unclear_from_counts: 0.02,
                },
              },
            },
          });
        }
        const score = Number(process.env.TEST_GRADE);
        return Response.json({
          model: body.model,
          answers: {
            quality: { type: 'score', score, probabilities: { 0: Number(score === 0), 1: Number(score === 1), 2: Number(score === 2) } },
            remove: { type: 'noul', noul: score === 2 ? 1 : 0 },
          },
        });
      };
      const { judge } = await import('./scripts/pr-review/jev.ts');
      const signals = { files: 2, sourceAdded: 30, sourceDeleted: 2, testsAdded: 0, testsDeleted: 0, functions: 4, forwarders: 4, emptyCatches: 0, trailingBareReturns: 2 };
      process.env.TEST_GRADE = '2';
      const clean = await judge(signals);
      const afterClean = requests.length;
      process.env.TEST_GRADE = '0';
      const veto = await judge(signals);
      failChoice = true;
      const failure = await judge(signals);
      console.log(JSON.stringify({ clean, afterClean, veto, failure, totalRequests: requests.length }));
    `);
    expect(result.clean).toMatchObject({ score: 2, confidence: 1, remove: true, probability: 1 });
    expect(result.afterClean).toBe(1);
    expect(result.veto.score).toBe(0);
    expect(result.veto.confidence).toBe(1);
    expect(result.veto.remove).toBe(false);
    expect(result.veto.reviewReason).toEqual({ reason: 'forwarding_wrappers', confidence: 0.9, model: 'jev-1.16.0' });
    expect(result.failure).toMatchObject({ score: 0, confidence: 1, remove: false, reviewReason: null });
    expect(result.totalRequests).toBe(5);
  });

  test('缺少凭据时分类拒绝且不发出网络请求', () => {
    const result = probe(
      `
      let calls = 0;
      globalThis.fetch = async () => { calls++; throw new Error('network must not run'); };
      const { classifyReviewReason } = await import('./scripts/pr-review/jev.ts');
      let message = '';
      try { await classifyReviewReason({ files: 1, emptyCatches: 1 }); } catch (error) { message = error.message; }
      console.log(JSON.stringify({ calls, message }));
    `,
      '',
    );
    expect(result.calls).toBe(0);
    expect(result.message).toContain('Missing Jev credentials');
  });
});
