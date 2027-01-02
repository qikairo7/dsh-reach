import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'e2e';
import type { FixtureRule } from './agent-eval/types.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const KEYS = ['fixture-key-alpha', 'fixture-key-beta'] as const;
const BASE_ENV = 'DSH_E2E_KEY_COOLDOWN_PROPERTY';
const SEARCH_URL = 'https://api.tavily.com/search';
const QUOTA_CONFIG = {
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
const SUCCESS = { results: [{ url: 'https://example.org/reference', title: 'Property Reference', content: 'usable result body' }] };
const ACTION = fc.record({
  kind: fc.constantFrom<'search' | 'advance'>('search', 'search', 'search', 'advance'),
  status: fc.constantFrom(200, 429, 402, 401, 500, 408),
  retryAfter: fc.constantFrom<number | undefined>(undefined, 1, 59, 300, 600, 3600),
  delta: fc.constantFrom(0, 1, 30_000, 59_999, 60_000, 299_999, 300_000, 300_001, 1_199_999, 1_200_000, 1_800_000, 3_600_000),
});
const MAX_REST_MS = 30 * 60_000;

function restMs(status: number, retryAfterSeconds: number | undefined): number {
  if (retryAfterSeconds !== undefined) return Math.min(Math.max(1, retryAfterSeconds) * 1000, MAX_REST_MS);
  if (status === 402) return 20 * 60_000;
  if (status === 429) return 30_000;
  return MAX_REST_MS;
}

function outcomeFixtures(token: string, action: { readonly status: number; readonly retryAfter?: number }): readonly FixtureRule[] {
  if (action.status === 200) return [{ url: SEARCH_URL, method: 'POST', bodyIncludes: token, body: SUCCESS }];
  const headers: Record<string, string> = {};
  if (action.retryAfter !== undefined) headers['retry-after'] = String(action.retryAfter);
  const rule = {
    url: SEARCH_URL,
    method: 'POST',
    bodyIncludes: token,
    status: action.status,
    maxUses: 1,
    headers,
    body: { error: 'fixture failure ' + action.status },
  };
  return [rule, { ...rule }];
}

test.describe('Key cooldown public properties', { platforms: ['node'], tags: ['property', 'integration'] }, () => {
  test('随机故障与时钟推进下，冷却边界、Key 隔离、瞬时失败和成功恢复符合策略', async () => {
    const previous = Object.fromEntries([BASE_ENV, BASE_ENV + '_2'].map((key) => [key, process.env[key]]));
    const previousState = process.env.DSH_REACH_STATE_DIR;
    process.env[BASE_ENV] = KEYS[0];
    process.env[BASE_ENV + '_2'] = KEYS[1];
    delete process.env.DSH_REACH_STATE_DIR;
    const originalNow = Date.now;
    try {
      await fc.assert(
        fc.asyncProperty(fc.array(ACTION, { minLength: 1, maxLength: 8 }), async (actions) => {
          let now = 1_800_000_000_000;
          Date.now = () => now;
          const until = [0, 0];
          const guardUntil = [0, 0];
          const stamp = [0, 0];
          const recovered = [false, false];
          let restStamp = 0;
          const expected: Array<{ readonly calls: readonly number[]; readonly success: boolean }> = [];
          const fixtures = actions.flatMap((action, index) =>
            action.kind === 'search' ? outcomeFixtures('property-query-' + index, action) : [],
          );
          for (const action of actions) {
            if (action.kind === 'advance') {
              now += action.delta;
              continue;
            }
            const ready = [0, 1].filter((key) => until[key] <= now && guardUntil[key] <= now);
            const startedStamp = restStamp;
            const calls: number[] = [];
            let success = false;
            for (const key of ready) {
              calls.push(key);
              if (action.status === 200) {
                if (stamp[key] > 0 && stamp[key] <= startedStamp) {
                  restStamp += 1;
                  until[key] = 0;
                  stamp[key] = restStamp;
                  recovered[key] = true;
                }
                success = true;
                break;
              }
              if (action.status === 500 || action.status === 408) break;
              if (action.status === 429 || action.status === 402) guardUntil[key] = now + 300_000;
              const candidate = now + restMs(action.status, action.retryAfter);
              const superseded = stamp[key] > startedStamp;
              const unchanged = superseded && ((until[key] > now && candidate < until[key]) || (until[key] <= now && recovered[key]));
              if (!unchanged) {
                restStamp += 1;
                until[key] = superseded && candidate < until[key] ? until[key] : candidate;
                stamp[key] = restStamp;
                recovered[key] = false;
              }
            }
            expected.push({ calls, success });
          }
          await withPublicToolRuntime({ pluginConfig: QUOTA_CONFIG, fixtures }, async ({ execute, requests }) => {
            let expectedIndex = 0;
            for (const [index, action] of actions.entries()) {
              if (action.kind === 'advance') {
                now += action.delta;
                continue;
              }
              const before = requests.length;
              const output = await execute('web_search', { queries: ['property-query-' + index], maxResults: 1 });
              const calls = requests
                .slice(before)
                .map((request) => KEYS.findIndex((key) => request.headers.get('authorization') === 'Bearer ' + key));
              const prediction = expected[expectedIndex];
              expectedIndex += 1;
              assert.ok(prediction);
              assert.deepEqual(calls, prediction.calls);
              assert.equal(!output.startsWith('Error:'), prediction.success, output);
            }
          });
        }),
        { numRuns: 24, seed: 20270101 },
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
