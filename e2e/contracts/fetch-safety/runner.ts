import assert from 'node:assert/strict';

import type { WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { ProviderRunner } from '../../../src/providerRunner.ts';
import type { RunnerSettings } from '../../../src/providerRunner.ts';
import { webError } from '../../../src/errors.ts';
import { caughtError, fakeProvider, type FakeProviderOptions } from './harness.ts';

type SearchRunnerOptions = ConstructorParameters<typeof ProviderRunner<WebSearchRequest, WebSearchResult>>[0];
type SearchRunnerProvider = SearchRunnerOptions['providers'][string];
type SearchCapability = Parameters<ProviderRunner<WebSearchRequest, WebSearchResult>['recordTrail']>[0];

interface Trail {
  capability: SearchCapability;
  tried: string[];
  answered: Array<string | undefined>;
}

const runnerSettings = (overrides: Record<string, unknown> = {}): RunnerSettings & Record<string, unknown> =>
  ({
    fallbackFailureClasses: ['quota', 'auth', 'bot-wall', 'transient', 'invalid-response', 'unknown'],
    breakerCooldownMs: 60_000,
    breakerFailureThreshold: 3,
    ...overrides,
  }) as RunnerSettings & Record<string, unknown>;

const searchProvider = (name: string, options: FakeProviderOptions = {}): SearchRunnerProvider => {
  const provider = fakeProvider(name, options);
  return {
    available: () => provider.available(),
    ready: () => provider.ready(),
    search: (request, signal) => provider.search(request, signal),
  };
};
const searchRequest = (): WebSearchRequest => ({ query: 'probe' });

async function reasonOf(runner: ProviderRunner<WebSearchRequest, WebSearchResult>, name: string): Promise<string> {
  const inspection = await runner.inspect(name, 'search');
  assert.ok(inspection.reason !== undefined, `${name} 必须给出跳过原因`);
  return inspection.reason;
}

export async function c343RunnerSkipsWeakResultsAndReasons() {
  const empty = new ProviderRunner({ settings: () => runnerSettings(), providers: {}, clock: Date.now });
  assert.deepEqual(empty.candidates('search'), [], '没有任何 provider 时候选为空');
  assert.equal(empty.available('search'), false, '候选为空时 available 必须是 false');
  assert.equal(await empty.ready('search'), false, '候选为空时 ready 必须是 false');

  const disabledProvider = searchProvider('disabled');
  const capabilityOff = searchProvider('capoff');
  const settings = () =>
    runnerSettings({
      disabled: { enabled: false },
      capoff: { searchEnabled: false },
    });
  const runner = new ProviderRunner({ settings, providers: { disabled: disabledProvider, capoff: capabilityOff }, clock: Date.now });
  assert.deepEqual(runner.candidates('search'), [], '被禁用与能力被关的都不进候选');
  assert.deepEqual(runner.candidates('search', ['ghost']), [], '候选名单里没有的 provider 不进候选');

  const noKey = searchProvider('nokey', { readyState: async () => false });
  const brokenReady = searchProvider('broken', {
    readyState: async () => {
      throw new Error('readiness exploded');
    },
  });
  const reasons = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { nokey: noKey, broken: brokenReady },
    clock: Date.now,
  });
  assert.match(await reasonOf(reasons, 'nokey'), /^nokey:.*credential/u);
  assert.match(await reasonOf(reasons, 'broken'), /^broken:.*readiness/u);
  assert.match(await reasonOf(reasons, 'ghost'), /^ghost:.*unavailable/u, '名单外的 provider 按不可用跳过');

  const capabilityRunner = new ProviderRunner({ settings, providers: { capoff: capabilityOff }, clock: Date.now });
  assert.match(await reasonOf(capabilityRunner, 'capoff'), /^capoff:.*capability/u);

  const brokenReady2 = searchProvider('broken2', {
    readyState: async () => {
      throw new Error('readiness exploded');
    },
  });
  const goodReady = searchProvider('good2');
  const readyRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { broken2: brokenReady2, good2: goodReady },
    clock: Date.now,
  });
  assert.equal(await readyRunner.ready('search'), true, '就绪检查抛错要跳过该家继续试下一家');
  const allBroken = new ProviderRunner({ settings: () => runnerSettings(), providers: { broken2: brokenReady2 }, clock: Date.now });
  assert.equal(await allBroken.ready('search'), false, '全都就绪失败时 ready 必须是 false');

  const flaky = searchProvider('flaky', { failWith: webError('flaky down', 'WEB_PROVIDER_ERROR') });
  const cooldownRunner = new ProviderRunner({
    settings: () => runnerSettings({ breakerFailureThreshold: 2 }),
    providers: { flaky },
    clock: Date.now,
  });
  for (let round = 0; round < 2; round += 1) {
    await assert.rejects(
      () => cooldownRunner.attempt('flaky', 'search', searchRequest()),
      (error) => caughtError(error).code === 'WEB_PROVIDER_ERROR',
    );
  }
  assert.match(await reasonOf(cooldownRunner, 'flaky'), /^flaky:.*cooling/u, '连续失败到阈值后进入冷却');

  const weak = { isWeak: (result: WebSearchResult) => (result?.sources?.length ?? 0) === 0, isFree: () => true, maxFallbacks: 1 };
  const calls: string[] = [];

  const emptyProvider = searchProvider('empty', { calls, result: { sources: [], truncated: false } });
  const solid = searchProvider('solid', { calls, result: { sources: [{ url: 'https://solid.example/' }], truncated: false } });
  const backfill = new ProviderRunner({ settings: () => runnerSettings(), providers: { empty: emptyProvider, solid }, clock: Date.now });
  const result = await backfill.run({ capability: 'search', order: ['empty', 'solid'], request: searchRequest(), weak });
  assert.deepEqual(calls, ['empty', 'solid'], '弱结果必须继续追下一家');
  assert.equal(result.sources[0].url, 'https://solid.example/', '最终交给非弱结果');

  const trail: Trail[] = [];
  const weakOnly = searchProvider('weakonly', { result: { sources: [], truncated: false } });
  const trailRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { weakonly: weakOnly },
    debug: (_message: string, details: Trail) => trail.push(details),
    clock: Date.now,
  });
  const weakResult = await trailRunner.run({ capability: 'search', order: ['weakonly'], request: searchRequest(), weak });
  assert.equal(weakResult.sources.length, 0, '全弱时把弱结果交回去，不报全网失败');
  assert.equal(trail.length, 1, '回填路径也要留一次 trail');
  assert.deepEqual(trail[0].answered, ['weakonly'], '弱结果回填的 trail 要记下给结果的 provider');

  const deadlineCalls: string[] = [];
  const slowWeak = searchProvider('slowweak', { calls: deadlineCalls, result: { sources: [], truncated: false } });
  const nextProvider = searchProvider('next', {
    calls: deadlineCalls,
    result: { sources: [{ url: 'https://next.example/' }], truncated: false },
    waitMs: 50,
  });
  const deadlineController = new AbortController();
  const deadlineRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { slowweak: slowWeak, next: nextProvider },
    clock: Date.now,
  });
  const backfilled = await deadlineRunner.run({
    capability: 'search',
    order: ['slowweak', 'next'],
    request: searchRequest(),
    weak,
    deadlineSignal: deadlineController.signal,
  });
  deadlineController.abort();
  assert.deepEqual(deadlineCalls, ['slowweak', 'next'], '两家都要试过');
  assert.equal(backfilled.sources[0].url, 'https://next.example/', '弱结果之后追到非弱结果，最终交给非弱结果');

  const deadlineCalls2: string[] = [];
  const weakController = new AbortController();
  const trail2: Trail[] = [];
  const abortingSearch = searchProvider('weakfirst', {
    calls: deadlineCalls2,
    searchImpl: async () => {
      weakController.abort(new DOMException('deadline hit', 'TimeoutError'));
      return { sources: [], truncated: false };
    },
  });

  const failing = searchProvider('failing', { failWith: webError('failing down', 'WEB_PROVIDER_ERROR') });
  const weakRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { weakfirst: abortingSearch, failing },
    debug: (_message: string, details: Trail) => trail2.push(details),
    clock: Date.now,
  });
  const rescued = await weakRunner.run({
    capability: 'search',
    order: ['weakfirst', 'failing'],
    request: searchRequest(),
    weak,
    deadlineSignal: weakController.signal,
  });
  assert.equal(rescued.sources.length, 0, '截止时间在第二次尝试期间到点时，手里的弱结果必须交回去');
  assert.deepEqual(
    trail2,
    [{ capability: 'search', tried: ['weakfirst', 'failing'], answered: ['weakfirst'] }],
    'trail 要走截止时间弱回填那一支',
  );
}
