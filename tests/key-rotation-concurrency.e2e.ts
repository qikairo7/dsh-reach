import assert from 'node:assert/strict';
import { test } from 'e2e';
import type { FixtureRule } from './agent-eval/types.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const KEYS = ['fixture-key-alpha', 'fixture-key-beta'] as const;
const BASE_ENV = 'DSH_E2E_KEY_ROTATION_CONCURRENCY';
const SEARCH_URL = 'https://api.tavily.com/search';
const BASE_TIME = 1_800_000_000_000;
const LONG_RETRY_SECONDS = 600;
const SHORT_RETRY_SECONDS = 30;
const LONG_REST_MS = LONG_RETRY_SECONDS * 1000;
const SHORT_REST_MS = SHORT_RETRY_SECONDS * 1000;
const ACCOUNT_GUARD_MS = 300_000;
const POST_FAILURE_ADVANCE_MS = Math.max(SHORT_REST_MS, ACCOUNT_GUARD_MS) + 1_000;
const SUCCESS = {
  results: [{ url: 'https://example.org/rotation-result', title: 'Concurrency Rotation Result', content: 'usable rotation result' }],
};
const PLUGIN_CONFIG = {
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: true,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  tavilyApiKeyEnv: BASE_ENV,
  tavilyBaseURL: 'https://api.tavily.com',
  tavilyNetworkMode: 'host',
  tavilyIncludeAnswer: false,
  searchMode: 'fast',
  fastPrimaryProvider: 'tavily',
  fastMaxFallbacks: 0,
  searchCacheTtlMs: 1,
  breakerFailureThreshold: 100,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

function successRule(query?: string): FixtureRule {
  return {
    url: SEARCH_URL,
    method: 'POST',
    ...(query === undefined ? {} : { bodyIncludes: JSON.stringify(query) }),
    body: SUCCESS,
  };
}

function failureRule(query: string, retryAfterSeconds: number, beforeResponse?: () => Promise<void>): FixtureRule {
  return {
    url: SEARCH_URL,
    method: 'POST',
    bodyIncludes: JSON.stringify(query),
    status: 429,
    headers: { 'retry-after': String(retryAfterSeconds) },
    maxUses: 1,
    ...(beforeResponse === undefined ? {} : { beforeResponse }),
    body: { error: 'fixture rate limit' },
  };
}

function requestedKeys(requests: readonly { readonly headers: Headers }[], start: number): number[] {
  return requests.slice(start).map((request) => KEYS.findIndex((key) => request.headers.get('authorization') === 'Bearer ' + key));
}

function assertSearchSucceeded(output: string): void {
  assert.ok(!output.startsWith('Error:'), output);
  assert.ok(output.includes('Concurrency Rotation Result'), output);
}

function search(
  execute: (name: 'web_search' | 'web_fetch', input: Record<string, unknown>) => Promise<string>,
  query: string,
): Promise<string> {
  return execute('web_search', { queries: [query], maxResults: 1 });
}

test.describe('密钥轮换并发交错', { platforms: ['node'], tags: ['integration', 'search'] }, () => {
  test('B 写入更长的新冷却后，A 的较短旧失败不会缩短冷却且到期后复用 Key', async () => {
    const previous = Object.fromEntries([BASE_ENV, BASE_ENV + '_2'].map((key) => [key, process.env[key]]));
    const previousState = process.env.DSH_REACH_STATE_DIR;
    process.env[BASE_ENV] = KEYS[0];
    process.env[BASE_ENV + '_2'] = KEYS[1];
    delete process.env.DSH_REACH_STATE_DIR;
    const originalNow = Date.now;
    let now = BASE_TIME;
    Date.now = () => now;
    const aEntered = Promise.withResolvers<void>();
    const releaseA = Promise.withResolvers<void>();
    const queryA = 'rotation-concurrency/newer-rest/request-a';
    const queryB = 'rotation-concurrency/newer-rest/request-b';
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: PLUGIN_CONFIG,
          fixtures: [
            failureRule(queryA, SHORT_RETRY_SECONDS, async () => {
              aEntered.resolve();
              await releaseA.promise;
            }),
            successRule(queryA),
            failureRule(queryB, LONG_RETRY_SECONDS),
            successRule(queryB),
            successRule(),
          ],
        },
        async ({ execute, requests }) => {
          try {
            const pendingA = search(execute, queryA);
            await aEntered.promise;
            assert.deepEqual(requestedKeys(requests, 0), [0]);

            const beforeB = requests.length;
            const outputB = await search(execute, queryB);
            assertSearchSucceeded(outputB);
            assert.deepEqual(requestedKeys(requests, beforeB), [0, 1]);

            const beforeAFinish = requests.length;
            releaseA.resolve();
            const outputA = await pendingA;
            assertSearchSucceeded(outputA);
            assert.deepEqual(requestedKeys(requests, beforeAFinish), [1]);

            let beforeCheck = requests.length;
            assertSearchSucceeded(await search(execute, 'rotation-concurrency/newer-rest/check-now'));
            assert.deepEqual(requestedKeys(requests, beforeCheck), [1]);

            now += POST_FAILURE_ADVANCE_MS;
            beforeCheck = requests.length;
            assertSearchSucceeded(await search(execute, 'rotation-concurrency/newer-rest/check-after-short'));
            assert.deepEqual(requestedKeys(requests, beforeCheck), [1]);

            now += LONG_REST_MS - POST_FAILURE_ADVANCE_MS;
            beforeCheck = requests.length;
            assertSearchSucceeded(await search(execute, 'rotation-concurrency/newer-rest/check-after-long'));
            assert.deepEqual(requestedKeys(requests, beforeCheck), [0]);
          } finally {
            releaseA.resolve();
          }
        },
      );
    } finally {
      Date.now = originalNow;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (previousState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = previousState;
    }
  });

  test('B 写入恢复后，A 的旧失败不会覆盖恢复状态且恢复的 Key 可再次使用', async () => {
    const previous = Object.fromEntries([BASE_ENV, BASE_ENV + '_2'].map((key) => [key, process.env[key]]));
    const previousState = process.env.DSH_REACH_STATE_DIR;
    process.env[BASE_ENV] = KEYS[0];
    process.env[BASE_ENV + '_2'] = KEYS[1];
    delete process.env.DSH_REACH_STATE_DIR;
    const originalNow = Date.now;
    let now = BASE_TIME;
    Date.now = () => now;
    const aEntered = Promise.withResolvers<void>();
    const releaseA = Promise.withResolvers<void>();
    const querySeed = 'rotation-concurrency/recovery/seed';
    const queryA = 'rotation-concurrency/recovery/request-a';
    const queryB = 'rotation-concurrency/recovery/request-b';
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: PLUGIN_CONFIG,
          fixtures: [
            failureRule(querySeed, LONG_RETRY_SECONDS),
            successRule(querySeed),
            failureRule(queryA, LONG_RETRY_SECONDS, async () => {
              aEntered.resolve();
              await releaseA.promise;
            }),
            successRule(queryA),
            successRule(queryB),
            successRule(),
          ],
        },
        async ({ execute, requests }) => {
          try {
            const beforeSeed = requests.length;
            assertSearchSucceeded(await search(execute, querySeed));
            assert.deepEqual(requestedKeys(requests, beforeSeed), [0, 1]);

            now += LONG_REST_MS;
            const pendingA = search(execute, queryA);
            await aEntered.promise;
            assert.deepEqual(requestedKeys(requests, beforeSeed + 2), [0]);

            const beforeB = requests.length;
            assertSearchSucceeded(await search(execute, queryB));
            assert.deepEqual(requestedKeys(requests, beforeB), [0]);

            const beforeAFinish = requests.length;
            releaseA.resolve();
            assertSearchSucceeded(await pendingA);
            assert.deepEqual(requestedKeys(requests, beforeAFinish), [1]);

            now += ACCOUNT_GUARD_MS + 1_000;
            const beforeReuse = requests.length;
            assertSearchSucceeded(await search(execute, 'rotation-concurrency/recovery/reuse'));
            assert.deepEqual(requestedKeys(requests, beforeReuse), [0]);
          } finally {
            releaseA.resolve();
          }
        },
      );
    } finally {
      Date.now = originalNow;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (previousState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = previousState;
    }
  });
});
