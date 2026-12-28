import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'e2e';

const cli = resolve(import.meta.dirname, '../scripts/pr-review/quality.ts');

interface DecisionRequest {
  readonly url: string;
  readonly body: {
    readonly model: string;
    readonly state: Record<string, number>;
    readonly questions: Record<string, { readonly type: string; readonly criteria?: Record<string, string> }>;
  };
}

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'jev-choice-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
  git('init', '-q', '--template=');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(cwd, 'src'));
  const file = join(cwd, 'src', 'example.ts');
  const log = join(cwd, 'requests.jsonl');
  writeFileSync(file, 'export const initial = 1;\n');
  const commit = () => {
    git('add', 'src');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'snapshot');
    return git('rev-parse', 'HEAD');
  };
  const base = commit();
  writeFileSync(
    file,
    'export function forward(value: string) {\n  return call(value);\n}\nexport function removeRedundantReturn() {\n  sendEvent();\n  return;\n}\n',
  );
  const head = commit();
  writeFileSync(
    join(cwd, '.git', 'decision.mjs'),
    [
      "import { appendFileSync } from 'node:fs';",
      'globalThis.fetch = async (url, options) => {',
      '  if (!process.env.TYPESAFE_AI_API_KEY) process.exit(79);',
      '  const body = JSON.parse(options.body);',
      '  appendFileSync(process.env.REQUEST_LOG, JSON.stringify({ url: String(url), body }) + "\\n");',
      '  const score = Number(process.env.SCORE);',
      '  const answers = {};',
      '  if (body.questions.quality) {',
      "    answers.quality = { type: 'score', score, probabilities: { 0: Number(score === 0), 1: Number(score === 1), 2: Number(score === 2) } };",
      "    answers.remove = { type: 'noul', noul: Number(process.env.REMOVE) };",
      '  }',
      '  if (body.questions.reviewReason) {',
      "    if (process.env.CHOICE_FAILURE === '1') return Response.json({ error: 'fixture unavailable' }, { status: 503 });",
      '    answers.reviewReason = {',
      "      type: 'choice',",
      '      choice: process.env.CHOICE,',
      "      probabilities: Object.fromEntries(['forwarding_wrappers', 'empty_catches', 'test_coverage_shift', 'trailing_bare_returns', 'broad_source_churn', 'unclear_from_counts'].map((name) => [name, name === process.env.CHOICE ? Number(process.env.CHOICE_CONFIDENCE) : (1 - Number(process.env.CHOICE_CONFIDENCE)) / 5])),",
      '    };',
      '  }',
      '  return Response.json({ model: body.model, answers });',
      '};',
    ].join('\n'),
  );
  function run(
    mode: 'review' | 'gate',
    options: { score: number; remove: number; choice?: string; confidence?: number; failure?: boolean },
  ) {
    writeFileSync(log, '');
    const result = spawnSync(process.execPath, ['--import', './.git/decision.mjs', cli, mode, base, head], {
      cwd,
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        TYPESAFE_AI_API_KEY: 'fixture-only',
        SCORE: String(options.score),
        REMOVE: String(options.remove),
        CHOICE: options.choice ?? 'forwarding_wrappers',
        CHOICE_CONFIDENCE: String(options.confidence ?? 0.8),
        CHOICE_FAILURE: options.failure === true ? '1' : '0',
        REQUEST_LOG: log,
      },
    });
    if (result.error) throw result.error;
    const lines = result.stdout.trim().split('\n').filter(Boolean);
    const requests = readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as DecisionRequest);
    return {
      status: result.status,
      stderr: result.stderr,
      signals: (JSON.parse(lines[0] ?? '{}') as { signals?: Record<string, number> }).signals ?? {},
      decision: JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>,
      requests,
    };
  }
  return {
    run,
    [Symbol.dispose]() {
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

test(
  'Jev Choice 真实质量审查 CLI 仅发送汇总计数与固定 Choice 问题并输出所选原因',
  { platforms: ['node'], tags: ['smoke', 'green-zone'] },
  () => {
    using repo = fixture();
    const result = repo.run('review', { score: 0, remove: 0, choice: 'empty_catches', confidence: 0.8 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests.length, 2);
    const [decisionRequest, choiceRequest] = result.requests;
    assert.equal(decisionRequest?.url, 'https://api.typesafe.ai/v1/systemone');
    assert.equal(decisionRequest?.body.model, 'jev-1.16.0');
    assert.deepEqual(decisionRequest?.body.state, result.signals);
    assert.deepEqual(Object.keys(decisionRequest?.body.questions ?? {}).sort(), ['quality', 'remove']);
    assert.equal(choiceRequest?.body.model, 'jev-1.16.0');
    assert.deepEqual(choiceRequest?.body.state, result.signals);
    assert.deepEqual(Object.keys(choiceRequest?.body.questions ?? {}), ['reviewReason']);
    const question = choiceRequest?.body.questions.reviewReason;
    assert.equal(question?.type, 'choice');
    assert.ok(question?.criteria !== undefined && Object.hasOwn(question.criteria, 'empty_catches'));
    assert.deepEqual(result.decision.reviewReason, { reason: 'empty_catches', confidence: 0.8, model: 'jev-1.16.0' });
  },
);

test(
  'Jev Choice 真实审查放行干净变更，否决和分类失败均保持阻断且不伪造原因',
  { platforms: ['node'], tags: ['smoke', 'green-zone'] },
  () => {
    using repo = fixture();
    const clean = repo.run('gate', { score: 2, remove: 0 });
    assert.equal(clean.status, 0, clean.stderr);
    assert.partialDeepStrictEqual(clean.decision, { score: 2, confidence: 1, remove: false, probability: 0 });
    assert.equal(Object.hasOwn(clean.decision, 'reviewReason'), false);
    assert.equal(clean.requests.length, 1);

    const veto = repo.run('gate', { score: 0, remove: 0, choice: 'forwarding_wrappers', confidence: 0.9 });
    assert.equal(veto.status, 1);
    assert.match(veto.stderr, /Jev veto/u);
    assert.partialDeepStrictEqual(veto.decision, {
      score: 0,
      confidence: 1,
      remove: false,
      reviewReason: { reason: 'forwarding_wrappers', confidence: 0.9, model: 'jev-1.16.0' },
    });
    assert.equal(veto.requests.length, 2);

    const failure = repo.run('gate', { score: 0, remove: 0, failure: true });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /Jev veto/u);
    assert.partialDeepStrictEqual(failure.decision, { score: 0, confidence: 1, remove: false, reviewReason: null });
    assert.equal(failure.requests.length, 2);
    assert.equal(clean.requests.length + veto.requests.length + failure.requests.length, 5);
  },
);
