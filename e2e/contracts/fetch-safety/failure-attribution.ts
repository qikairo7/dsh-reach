import assert from 'node:assert/strict';

import type { WebFetchRequest, WebFetchResult } from '@deepseek-ai/dsh-web/types';

import { ProviderRunner, ProviderSkipError } from '../../../src/providerRunner.ts';
import type { AttemptGuard, RunnerSettings } from '../../../src/providerRunner.ts';
import { withRecordingFetch } from '../../../scripts/gates-lib.ts';
import { mountPlugin, type PluginCredentialFixture } from '../helpers/apply-host.ts';
import { caughtError, type CaughtError } from './harness.ts';

const directTarget = 'https://93.184.216.34/start';
const redirectTarget = 'https://93.184.216.34/redirect/7';
const signatureTarget = `${redirectTarget}?signature=`;
const strongMarker = 'SYNTHETIC_ARTICLE_BODY';
const strongBody = `${strongMarker}. Synthetic article with enough visible text to pass the cloud page check.`;
const weakBody = 'Short weak page.';
const reflectedSecret = 'SYNTHETIC_UPSTREAM_BODY_TASK33';
const syntheticKey = 'SYNTHETIC_CREDENTIAL_TASK33';
const emptyCredentials: PluginCredentialFixture = { resolve: async () => undefined };

type CallCounts = {
  direct: number;
  anysearch: number;
  firecrawl: number;
  unexpected: number;
};

type SettleOutcome = { readonly ok: true; readonly value: WebFetchResult } | { readonly ok: false; readonly error: CaughtError };

function absentRef(label: string): string {
  return `SYNTHETIC_ABSENT_TASK33_${label}`;
}

function baseConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fetchViaHostProxy: true,
    fetchMode: 'clean',
    cloudFetchEnabled: true,
    httpEnabled: true,
    requestTimeoutMs: 3_000,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 300_000,
    anysearchEnabled: true,
    anysearchFetchEnabled: true,
    anysearchApiKeyEnv: absentRef('ANYSEARCH'),
    firecrawlEnabled: true,
    firecrawlFetchEnabled: true,
    firecrawlApiKeyEnv: absentRef('FIRECRAWL'),
    tinyfishEnabled: true,
    tinyfishFetchEnabled: true,
    tinyfishApiKeyEnv: absentRef('TINYFISH'),
    cleanExtractProviders: 'anysearch,firecrawl',
    cleanFetchOrder: 'http,anysearch,firecrawl',
    fetchOrder: 'http,anysearch,firecrawl',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function redirectTo(target: string): Response {
  return new Response(null, { status: 302, headers: { location: target } });
}

function hostKind(raw: string): keyof CallCounts {
  const hostname = new URL(raw).hostname;
  if (hostname === '93.184.216.34') return 'direct';
  if (hostname === 'api.anysearch.com') return 'anysearch';
  if (hostname === 'api.firecrawl.dev') return 'firecrawl';
  return 'unexpected';
}

function countCalls(calls: readonly { readonly url: string }[]): CallCounts {
  const counts: CallCounts = { direct: 0, anysearch: 0, firecrawl: 0, unexpected: 0 };
  for (const call of calls) counts[hostKind(call.url)] += 1;
  return counts;
}

function successFor(raw: string): Response {
  const kind = hostKind(raw);
  if (kind === 'anysearch') {
    return jsonResponse({ code: 0, data: { url: directTarget, title: 'Synthetic title', content: strongBody } });
  }
  if (kind === 'firecrawl') {
    return jsonResponse({
      success: true,
      data: { markdown: strongBody, metadata: { url: directTarget, statusCode: 200 } },
    });
  }
  throw new Error('unexpected cloud request');
}

function mountAuto(config: Record<string, unknown>, credentials: PluginCredentialFixture = emptyCredentials) {
  const { fetch } = mountPlugin({ config, credentials });
  const auto = fetch.get('auto');
  assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider must be registered');
  return auto.fetch.bind(auto);
}

async function settle(run: () => Promise<WebFetchResult>): Promise<SettleOutcome> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error: caughtError(error) };
  }
}

function requireFailure(outcome: SettleOutcome, label: string) {
  assert.ok(!outcome.ok, label);
  return outcome.error;
}

function requireSuccess(outcome: SettleOutcome, label: string) {
  assert.ok(outcome.ok, label);
  return outcome.value;
}

export async function c620CloudFetchAttributionAndZeroCallErrors() {
  const failures: string[] = [];
  const collect = async (label: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`${label}: ${detail.replace(/\s+/gu, ' ').trim()}`);
    }
  };

  await collect('signature-zero-cloud-safe-message', async () => {
    const fetchPage = mountAuto(baseConfig());
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: signatureTarget })), {
      responder: (raw) => (hostKind(raw) === 'direct' ? redirectTo(signatureTarget) : successFor(raw)),
    });
    const failure = requireFailure(value, 'signed URL must fail');
    assert.equal(failure.code, 'WEB_BLOCKED_URL', 'signed URL keeps safety code');
    assert.equal(failure.message, 'Cloud fetch blocked: URL contains credentials or a signature', 'signed URL keeps fixed safe message');
    assert.doesNotMatch(failure.message, /93\.184\.216\.34|https?:\/\/|\?signature=/iu, 'signed URL message must not expose target');
    assert.deepEqual(countCalls(calls), { direct: 6, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'signed URL must not call cloud');
  });

  await collect('private-zero-cloud-safe-message', async () => {
    const privateTarget = 'http://127.0.0.1/task33-private-secret';
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: privateTarget })), {
      responder: successFor,
    });
    const failure = requireFailure(value, 'private URL must fail');
    assert.equal(failure.code, 'WEB_PRIVATE_URL', 'private URL keeps private code');
    assert.equal(failure.message, 'cloud URL failed safety validation', 'private URL uses fixed non-target message');
    assert.doesNotMatch(failure.message, /127\.0\.0\.1|task33-private-secret|https?:\/\//iu, 'private URL message must not expose target');
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'private URL must not leave process');
  });

  await collect('all-candidates-not-ready-no-cloud-page', async () => {
    const fetchPage = mountAuto(
      baseConfig({
        cleanExtractProviders: 'tinyfish',
        cleanFetchOrder: 'http,tinyfish',
        fetchOrder: 'http,tinyfish',
        anysearchEnabled: false,
        firecrawlEnabled: false,
        tinyfishEnabled: true,
        tinyfishFetchEnabled: true,
      }),
    );
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: redirectTarget })), {
      responder: (raw) => (hostKind(raw) === 'direct' ? redirectTo(redirectTarget) : successFor(raw)),
    });
    const failure = requireFailure(value, 'all not-ready cloud candidates must fail');
    assert.equal(failure.code, 'WEB_PROVIDER_UNAVAILABLE', 'all not-ready keeps unavailable code');
    assert.equal(
      failure.message,
      'No ready cloud fetch providers; no page was sent for cloud extraction',
      'all not-ready must state no ready service and no cloud page',
    );
    assert.doesNotMatch(failure.message, /no request was sent/iu, 'six direct requests must not be described as no request');
    assert.doesNotMatch(
      failure.message,
      /no providers configured|All cloud fetch providers failed/iu,
      'all not-ready must not reuse configured summary',
    );
    assert.deepEqual(countCalls(calls), { direct: 6, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'not-ready cloud must not be called');
  });

  await collect('actual-failures-keep-id-status-and-safe-hint', async () => {
    const secretTarget = `https://93.184.216.34/${syntheticKey}/article`;
    const fetchPage = mountAuto(baseConfig(), { resolve: async () => ({ value: syntheticKey, source: 'synthetic' }) });
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: secretTarget })), {
      responder: (raw) => {
        const kind = hostKind(raw);
        if (kind === 'direct') {
          return new Response(`direct upstream ${reflectedSecret} ${syntheticKey}`, {
            status: 503,
            headers: { 'content-type': 'text/plain' },
          });
        }
        if (kind === 'anysearch') {
          return jsonResponse(
            {
              code: 500,
              message: `Synthetic HTTP 418 access denied suspected VPN or proxy ${reflectedSecret} ${syntheticKey}`,
            },
            500,
          );
        }
        if (kind === 'firecrawl') {
          return jsonResponse(
            {
              success: false,
              error: `Your IP address looks like a VPN or proxy; access denied ${reflectedSecret} ${syntheticKey}`,
            },
            403,
          );
        }
        throw new Error('unexpected cloud request');
      },
    });
    const failure = requireFailure(value, 'actual cloud failures must throw');
    assert.equal(failure.code, 'WEB_PROVIDER_ERROR', 'actual cloud failures keep provider error code');
    assert.match(failure.message, /^All cloud fetch providers failed \(/u, 'actual failures keep aggregate prefix');
    assert.match(failure.message, /anysearch: HTTP 500/u, 'actual failures keep AnySearch id and structured HTTP 500');
    assert.match(failure.message, /firecrawl: HTTP 403/u, 'actual failures keep Firecrawl id and structured HTTP 403');
    assert.match(failure.message, /VPN or proxy/iu, 'explicit Firecrawl VPN or proxy hint is preserved');
    assert.doesNotMatch(failure.message, /HTTP 418|access denied/iu, 'misleading upstream text must not drive status or safety hint');
    assert.doesNotMatch(
      failure.message,
      /93\.184\.216\.34|SYNTHETIC_UPSTREAM_BODY_TASK33|SYNTHETIC_CREDENTIAL_TASK33|https?:\/\//iu,
      'aggregate message must not echo target, raw body, or key',
    );
    assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 1, firecrawl: 1, unexpected: 0 }, 'each actual provider is called once');
  });

  await collect('safety-skips-do-not-pollute-breaker', async () => {
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false }));
    const { calls, value } = await withRecordingFetch(
      async () => {
        for (let round = 1; round <= 3; round += 1) {
          const skipped = requireFailure(await settle(() => fetchPage({ url: signatureTarget })), `signature skip ${round}`);
          assert.equal(skipped.code, 'WEB_BLOCKED_URL', `signature skip ${round} code`);
          assert.equal(skipped.message, 'Cloud fetch blocked: URL contains credentials or a signature', `signature skip ${round} message`);
        }
        return requireSuccess(await settle(() => fetchPage({ url: directTarget })), 'normal request after three safety skips');
      },
      { responder: successFor },
    );
    assert.equal(value.statusCode, 200, 'fourth normal request succeeds');
    assert.ok(value.body.content.includes(strongMarker), 'fourth normal request returns cloud body');
    assert.deepEqual(
      countCalls(calls),
      { direct: 0, anysearch: 1, firecrawl: 0, unexpected: 0 },
      'only fourth normal request calls first cloud',
    );
  });

  await collect('guard-skip-runs-fail-cleanup-without-health-failure', async () => {
    let begins = 0;
    let cleanupCalls = 0;
    let providerCalls = 0;
    const cleanupGuard: AttemptGuard<WebFetchRequest, WebFetchResult> = {
      begin: async () => ({ permit: { source: 'cleanup-probe' } }),
      fail: () => {
        cleanupCalls += 1;
      },
    };
    const skipGuard: AttemptGuard<WebFetchRequest, WebFetchResult> = {
      begin: async () => {
        begins += 1;
        return begins <= 3 ? { skip: 'synthetic guard skip' } : { permit: { source: 'release' } };
      },
    };
    const settings: RunnerSettings = {
      fallbackFailureClasses: ['quota', 'auth', 'bot-wall', 'transient', 'invalid-response', 'unknown'],
      breakerCooldownMs: 300_000,
      breakerFailureThreshold: 3,
    };
    const result: WebFetchResult = {
      url: directTarget,
      statusCode: 200,
      body: { kind: 'text', content: strongBody },
      truncated: false,
    };
    const runner = new ProviderRunner<WebFetchRequest, WebFetchResult>({
      settings: () => settings,
      providers: {
        anysearch: {
          available: () => true,
          ready: async () => true,
          fetch: async () => {
            providerCalls += 1;
            return result;
          },
        },
      },
      clock: Date.now,
      guards: [cleanupGuard, skipGuard],
    });
    for (let round = 1; round <= 3; round += 1) {
      await assert.rejects(
        () => runner.attempt('anysearch', 'fetch', { url: directTarget }),
        (error) => error instanceof ProviderSkipError,
        `guard skip ${round} must surface ProviderSkipError`,
      );
    }
    const released = await runner.attempt('anysearch', 'fetch', { url: directTarget });
    assert.equal(released.statusCode, 200, 'fourth attempt reaches provider');
    assert.equal(cleanupCalls, 3, 'fail cleanup runs for each acquired guard before skip');
    assert.equal(providerCalls, 1, 'three skips must not cool provider');
  });

  await collect('invalid-echo-four-rounds-cool-anysearch', async () => {
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false }));
    const { calls, value } = await withRecordingFetch(
      async (recorded) => {
        const rounds: CallCounts[] = [];
        for (let round = 1; round <= 4; round += 1) {
          const start = recorded.length;
          const outcome = await settle(() => fetchPage({ url: directTarget }));
          rounds.push(countCalls(recorded.slice(start)));
          if (round <= 3) {
            const failure = requireFailure(outcome, `invalid echo round ${round}`);
            assert.equal(failure.code, 'WEB_BLOCKED_URL', `invalid echo round ${round} keeps public code`);
            assert.doesNotMatch(
              failure.message,
              /93\.184\.216\.34|SYNTHETIC_UPSTREAM_BODY_TASK33|SYNTHETIC_CREDENTIAL_TASK33|https?:\/\//iu,
              `invalid echo round ${round} message must not expose target or secret`,
            );
          } else {
            const success = requireSuccess(outcome, 'fourth round falls back to Firecrawl');
            assert.equal(success.statusCode, 200, 'fourth round succeeds');
            assert.ok(success.body.content.includes(strongMarker), 'fourth round returns Firecrawl body');
          }
        }
        return rounds;
      },
      {
        responder: (raw) => {
          const kind = hostKind(raw);
          if (kind === 'anysearch') {
            return jsonResponse({
              code: 0,
              data: { url: 'https://93.184.216.34/other', title: 'Synthetic title', content: strongBody },
            });
          }
          return successFor(raw);
        },
      },
    );
    assert.deepEqual(
      value,
      [
        { direct: 0, anysearch: 1, firecrawl: 0, unexpected: 0 },
        { direct: 0, anysearch: 1, firecrawl: 0, unexpected: 0 },
        { direct: 0, anysearch: 1, firecrawl: 0, unexpected: 0 },
        { direct: 0, anysearch: 0, firecrawl: 1, unexpected: 0 },
      ],
      'AnySearch cools after three invalid echoes and Firecrawl handles the fourth round',
    );
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 3, firecrawl: 1, unexpected: 0 }, 'total invalid echo calls');
  });

  const directGateCases: readonly (readonly [string, () => Response])[] = [
    ['direct-403-stops-cloud', () => new Response('forbidden', { status: 403, headers: { 'content-type': 'text/plain' } })],
    [
      'direct-200-challenge-stops-cloud',
      () =>
        new Response('Verify that you are human. Enable JavaScript and cookies to continue.', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
    ],
  ];
  for (const [label, response] of directGateCases) {
    await collect(label, async () => {
      const fetchPage = mountAuto(baseConfig());
      const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
        responder: (raw) => (hostKind(raw) === 'direct' ? response() : successFor(raw)),
      });
      const failure = requireFailure(value, `${label} must stop`);
      assert.equal(failure.code, 'WEB_BLOCKED_URL', `${label} keeps blocked code`);
      assert.equal(
        failure.message,
        'HTTP fetch stopped at a challenge or login page; cloud fallback was not attempted',
        `${label} keeps direct access-gate message`,
      );
      assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 0, firecrawl: 0, unexpected: 0 }, `${label} makes no cloud call`);
    });
  }

  await collect('direct-weak-result-survives-cloud-safety-skip', async () => {
    const fetchPage = mountAuto(baseConfig());
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: signatureTarget })), {
      responder: (raw) =>
        hostKind(raw) === 'direct' ? new Response(weakBody, { status: 200, headers: { 'content-type': 'text/plain' } }) : successFor(raw),
    });
    const result = requireSuccess(value, 'direct weak page must still succeed');
    assert.equal(result.statusCode, 200, 'weak result status');
    assert.equal(result.body.content, weakBody, 'weak direct body is preserved');
    assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'weak direct path makes no cloud call');
  });

  await collect('cloud-disabled-direct-failure-unchanged', async () => {
    const fetchPage = mountAuto(baseConfig({ cloudFetchEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: redirectTarget })), {
      responder: (raw) => (hostKind(raw) === 'direct' ? redirectTo(redirectTarget) : successFor(raw)),
    });
    const failure = requireFailure(value, 'direct redirect failure must remain');
    assert.equal(failure.code, 'WEB_REDIRECT_BLOCKED', 'cloud disabled keeps direct redirect code');
    assert.equal(failure.message, 'HTTP fetch exceeded 5 redirects', 'cloud disabled keeps direct redirect message');
    assert.deepEqual(countCalls(calls), { direct: 6, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'cloud disabled makes no cloud call');
  });

  await collect('cloud-and-http-disabled-unchanged', async () => {
    const fetchPage = mountAuto(baseConfig({ cloudFetchEnabled: false, httpEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: successFor,
    });
    const failure = requireFailure(value, 'all fetch paths disabled must fail');
    assert.equal(failure.code, 'WEB_PROVIDER_UNAVAILABLE', 'both disabled keeps unavailable code');
    assert.equal(failure.message, 'No fetch provider is enabled; enable HTTP or set cloudFetchEnabled', 'both disabled keeps message');
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'both disabled makes no call');
  });

  await collect('no-cloud-candidates-keeps-old-summary', async () => {
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false, anysearchEnabled: false, firecrawlEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: successFor,
    });
    const failure = requireFailure(value, 'no cloud candidates must fail');
    assert.equal(failure.code, 'WEB_PROVIDER_UNAVAILABLE', 'no candidates keeps unavailable code');
    assert.equal(failure.message, 'All cloud fetch providers failed (no providers configured)', 'no candidates keeps configured summary');
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'no candidates makes no call');
  });

  assert.deepEqual(failures, [], `云端错误归因与零调用安全文案失败: ${failures.join(' | ')}`);
}
