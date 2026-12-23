import assert from 'node:assert/strict';

import type { WebFetchRequest, WebFetchResult } from '@deepseek-ai/dsh-web/types';

import { ProviderRunner, ProviderSkipError } from '../../../src/providerRunner.ts';
import type { AttemptGuard, RunnerSettings } from '../../../src/providerRunner.ts';
import { withRecordingFetch } from '../../../scripts/gates-lib.ts';
import { installDnsGuard } from '../../lib/network-guard.ts';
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

  const prompts: [string, string, string][] = [
    ['offline-shell-spa', '<main>Please enable JavaScript to continue.</main>', 'text/html'],
    ['inline-script', '<div id="root"></div><script>' + 'const x=1;'.repeat(420) + '</script>', 'text/html'],
    [
      'inline-script-loading',
      '<div id="root">Loading...</div><script>const leaked = "INLINE_SCRIPT_SOURCE";' + 'const x=1;'.repeat(420) + '</script>',
      'text/html',
    ],
    ['cn-shell', '<div>请启用 JavaScript 后继续。</div>', 'text/html'],
    ['markdown-shell', '# Please enable JavaScript to continue using this application.', 'text/markdown'],
  ];
  for (const [label, content, type] of prompts) {
    for (const allowServices of [false, true]) {
      await collect(String(label) + ' cloud=' + String(allowServices), async () => {
        const fetchPage = mountAuto(baseConfig({ anysearchFetchEnabled: allowServices, firecrawlFetchEnabled: allowServices }));
        const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
          responder: (raw) => (hostKind(raw) === 'direct' ? new Response(content, { headers: { 'content-type': type } }) : successFor(raw)),
        });
        assert.deepEqual(countCalls(calls), { direct: 1, anysearch: allowServices ? 1 : 0, firecrawl: 0, unexpected: 0 });
        if (allowServices) {
          const readable = requireSuccess(value, 'shell must fall back to readable content').body.content;
          assert.match(readable, /SYNTHETIC_ARTICLE_BODY/u);
          assert.doesNotMatch(readable, /INLINE_SCRIPT_SOURCE/u, 'shell fallback must not leak inline script source');
        } else {
          const failure = requireFailure(value, 'a prompt is not a successful read');
          assert.equal(failure.code, 'WEB_INVALID_RESPONSE');
          assert.doesNotMatch(failure.message, /INLINE_SCRIPT_SOURCE/u, 'shell rejection must not echo inline script source');
        }
      });
    }
  }

  for (const [label, content] of [
    ['offline-login-wall', '<div id="root">Sign in to continue</div><script src="/login.js"></script>'],
    ['offline-captcha', '<div id="root">请先完成人机验证</div><script src="/check.js"></script>'],
    ['js-challenge', '<p>Enable JavaScript and cookies to continue.</p>'],
    ['login-cn', '<h1>请登录后查看</h1>'],
  ]) {
    await collect(String(label), async () => {
      const fetchPage = mountAuto(baseConfig());
      const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
        responder: (raw) =>
          hostKind(raw) === 'direct' ? new Response(content, { headers: { 'content-type': 'text/html' } }) : successFor(raw),
      });
      assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 0, firecrawl: 0, unexpected: 0 });
      assert.equal(requireFailure(value, 'access wall must stop').code, 'WEB_BLOCKED_URL');
    });
  }

  const normalArticles: readonly (readonly [string, string, RegExp])[] = [
    [
      'normal English article mentioning access denied',
      '<article><h1>Authorization failures</h1><p>A service may return access denied when a caller lacks a required role. This article explains policy evaluation, auditing, and recovery.</p><p>' +
        'Detailed explanation of request authorization. '.repeat(25) +
        '</p></article>',
      /Authorization failures/u,
    ],
    [
      'normal Chinese article discussing captcha and restricted access',
      '<article><h1>验证码系统设计与访问受限页面</h1><p>本文讨论验证码验证流程、访问受限提示和正常文档的访问控制设计。</p><p>' +
        '这里继续说明系统架构、接口边界、失败恢复和审计记录。'.repeat(25) +
        '</p></article>',
      /验证码系统设计/u,
    ],
    [
      'long article discussing login phrases',
      '<article><h1>Understanding login walls</h1><p>' +
        'Article introduction. '.repeat(100) +
        'The phrase Sign in to continue is one example of a login wall, while Authentication required appears in error documentation. ' +
        'Detailed analysis. '.repeat(250) +
        '</p></article>',
      /Understanding login walls/u,
    ],
    [
      'long article quoting a login phrase in a blockquote',
      '<article><h1>Authentication guide</h1><blockquote>Sign in to continue</blockquote><p>' +
        'Detailed explanation of login flows, session boundaries, and account recovery. '.repeat(100) +
        '</p></article>',
      /Authentication guide/u,
    ],
  ];
  for (const [label, content, expected] of normalArticles) {
    await collect(label, async () => {
      const fetchPage = mountAuto(baseConfig());
      const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
        responder: (raw) =>
          hostKind(raw) === 'direct' ? new Response(content, { headers: { 'content-type': 'text/html' } }) : successFor(raw),
      });
      assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 0, firecrawl: 0, unexpected: 0 });
      assert.match(requireSuccess(value, 'normal article must stay usable').body.content, expected);
    });
  }

  await collect('github 200 login wall stops before markdown cleanup and cloud fallback', async () => {
    const fetchPage = mountAuto(baseConfig());
    const githubTarget = 'https://github.com/example/repo';
    const dnsLookups: string[] = [];
    const restoreDns = installDnsGuard(dnsLookups, async (hostname) => {
      if (hostname === 'github.com') return [{ address: '93.184.216.34', family: 4 }];
      throw new Error('Unexpected hostname in GitHub login wall DNS fixture');
    });
    try {
      const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: githubTarget })), {
        responder: (raw) => {
          const hostname = new URL(raw).hostname;
          if (hostname === 'github.com') {
            return new Response('<html><body><nav>Sign in</nav><main><p>Sign in to continue</p></main></body></html>', {
              headers: { 'content-type': 'text/html' },
            });
          }
          if (hostname === 'api.anysearch.com') {
            return jsonResponse({ code: 0, data: { url: githubTarget, title: 'Synthetic title', content: strongBody } });
          }
          return successFor(raw);
        },
      });
      assert.ok(
        dnsLookups.some((hostname) => hostname === 'github.com'),
        'GitHub login wall must use the public DNS fixture',
      );
      const failure = requireFailure(value, 'GitHub login wall must not be returned or sent to cloud');
      assert.equal(failure.code, 'WEB_BLOCKED_URL');
      assert.equal(failure.message, 'HTTP fetch stopped at a challenge or login page; cloud fallback was not attempted');
      assert.deepEqual(
        calls.map((call) => new URL(call.url).hostname),
        ['github.com'],
        'GitHub login wall must make no cloud request',
      );
    } finally {
      restoreDns();
    }
  });

  for (const url of ['http://127.0.0.1:8080/admin', 'http://192.168.1.10/status']) {
    await collect('offline-private ' + url, async () => {
      const fetchPage = mountAuto(baseConfig());
      const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url })), { responder: successFor });
      assert.equal(calls.length, 0);
      assert.equal(requireFailure(value, 'non-public address must stop').code, 'WEB_PRIVATE_URL');
    });
  }

  await collect('article about a script prompt is a usable document', async () => {
    const fetchPage = mountAuto(baseConfig());
    const article =
      '<article><h1>Browser diagnostics</h1><p>The message “Please enable JavaScript to continue” is shown when scripts are disabled.</p><pre>navigator.javaEnabled()</pre></article>';
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: (raw) =>
        hostKind(raw) === 'direct' ? new Response(article, { headers: { 'content-type': 'text/html' } }) : successFor(raw),
    });
    assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 0, firecrawl: 0, unexpected: 0 });
    assert.match(requireSuccess(value, 'preserve a real article').body.content, /Browser diagnostics/u);
  });

  await collect('cloud markdown shell falls back without reporting success', async () => {
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: (raw) =>
        hostKind(raw) === 'anysearch'
          ? jsonResponse({ code: 0, data: { url: directTarget, content: 'Please enable JavaScript to continue using this application.' } })
          : successFor(raw),
    });
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 1, firecrawl: 1, unexpected: 0 });
    assert.match(requireSuccess(value, 'second cloud must provide content').body.content, /SYNTHETIC_ARTICLE_BODY/u);
  });

  await collect('cloud repeated markdown shell falls back without reporting success', async () => {
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false }));
    const repeatedShell = 'Please enable JavaScript to continue using this application. '.repeat(500);
    assert.ok(repeatedShell.length > 20_000, 'the repeated shell fixture must exceed the previous scan cap');
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: (raw) =>
        hostKind(raw) === 'anysearch' ? jsonResponse({ code: 0, data: { url: directTarget, content: repeatedShell } }) : successFor(raw),
    });
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 1, firecrawl: 1, unexpected: 0 });
    assert.match(requireSuccess(value, 'second cloud must provide content').body.content, /SYNTHETIC_ARTICLE_BODY/u);
  });

  await collect('long cloud login wall stops while long prose article stays usable', async () => {
    const wallPage = mountAuto(baseConfig({ httpEnabled: false }));
    const longWall = 'Please sign in to continue. Authentication required. '.repeat(140);
    const wallRun = await withRecordingFetch(() => settle(() => wallPage({ url: directTarget })), {
      responder: (raw) =>
        hostKind(raw) === 'anysearch' ? jsonResponse({ code: 0, data: { url: directTarget, content: longWall } }) : successFor(raw),
    });
    const wallFailure = requireFailure(wallRun.value, 'a long explicit login wall must stop');
    assert.equal(wallFailure.code, 'WEB_BLOCKED_URL');
    assert.match(wallFailure.message, /challenge or login page/u);
    assert.deepEqual(countCalls(wallRun.calls), { direct: 0, anysearch: 1, firecrawl: 0, unexpected: 0 });

    const articlePage = mountAuto(baseConfig({ httpEnabled: false }));
    const longArticle = [
      'Understanding login walls',
      'Article introduction. '.repeat(100),
      'The phrase Sign in to continue is one example of a login wall, while Authentication required appears in error documentation. ',
      'Detailed analysis. '.repeat(250),
    ].join(' ');
    const articleRun = await withRecordingFetch(() => settle(() => articlePage({ url: directTarget })), {
      responder: (raw) =>
        hostKind(raw) === 'anysearch'
          ? jsonResponse({ code: 0, data: { url: directTarget, title: 'Synthetic title', content: longArticle } })
          : successFor(raw),
    });
    assert.deepEqual(countCalls(articleRun.calls), { direct: 0, anysearch: 1, firecrawl: 0, unexpected: 0 });
    assert.match(
      requireSuccess(articleRun.value, 'a long article mentioning login phrases must stay usable').body.content,
      /Understanding login walls/u,
    );
  });

  for (const suffix of ['?page=2', '?token=sample', '?sig=offline-fixture&expires=1', '#part', '?', '#']) {
    for (const allowServices of [false, true]) {
      for (const direct of ['success', 'failure', 'disabled']) {
        await collect(`direct-only ${suffix} cloud=${allowServices} direct=${direct}`, async () => {
          const url = directTarget + suffix;
          const fetchPage = mountAuto(
            baseConfig({ anysearchFetchEnabled: allowServices, firecrawlFetchEnabled: allowServices, httpEnabled: direct !== 'disabled' }),
          );
          const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url })), {
            responder: (raw) => {
              if (hostKind(raw) !== 'direct') return successFor(raw);
              return new Response(strongBody, { status: direct === 'success' ? 200 : 503 });
            },
          });
          assert.deepEqual(countCalls(calls), { direct: direct === 'disabled' ? 0 : 1, anysearch: 0, firecrawl: 0, unexpected: 0 });
          if (direct === 'success') {
            assert.match(requireSuccess(value, 'direct must still work').body.content, /SYNTHETIC_ARTICLE_BODY/u);
          } else {
            const failure = requireFailure(value, 'direct-only target must fail without a usable direct response');
            if (allowServices) assert.equal(failure.code, 'WEB_BLOCKED_URL');
          }
        });
      }
    }
  }

  await collect('public-fallback-remains-available', async () => {
    const fetchPage = mountAuto(baseConfig());
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: (raw) => (hostKind(raw) === 'direct' ? new Response(null, { status: 503 }) : successFor(raw)),
    });
    assert.deepEqual(countCalls(calls), { direct: 1, anysearch: 1, firecrawl: 0, unexpected: 0 });
    assert.equal(calls[1]?.body?.url, directTarget);
    assert.equal(requireSuccess(value, 'public fallback must work').url, directTarget);
  });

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

  for (const keyed of [false, true])
    await collect(`actual-failures-keep-id-status-and-safe-hint-${keyed ? 'account' : 'anonymous'}`, async () => {
      const secretTarget = `https://93.184.216.34/${syntheticKey}/article`;
      const fetchPage = mountAuto(
        baseConfig(),
        keyed ? { resolve: async () => ({ value: syntheticKey, source: 'synthetic' }) } : emptyCredentials,
      );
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
      if (keyed)
        assert.doesNotMatch(
          failure.message,
          /VPN or proxy|anonymous/iu,
          'a keyed error must not be diagnosed using an anonymous response body',
        );
      else assert.match(failure.message, /VPN or proxy/iu, 'explicit Firecrawl VPN or proxy hint is preserved');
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
    [
      'direct-200-restricted-stops-cloud',
      () => new Response('拒绝访问。请稍后再试。', { status: 200, headers: { 'content-type': 'text/plain' } }),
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
    const fetchPage = mountAuto(baseConfig({ anysearchFetchEnabled: false, firecrawlFetchEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: redirectTarget })), {
      responder: (raw) => (hostKind(raw) === 'direct' ? redirectTo(redirectTarget) : successFor(raw)),
    });
    const failure = requireFailure(value, 'direct redirect failure must remain');
    assert.equal(failure.code, 'WEB_REDIRECT_BLOCKED', 'cloud disabled keeps direct redirect code');
    assert.equal(failure.message, 'HTTP fetch exceeded 5 redirects', 'cloud disabled keeps direct redirect message');
    assert.deepEqual(countCalls(calls), { direct: 6, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'cloud disabled makes no cloud call');
  });

  await collect('cloud-and-http-disabled-unchanged', async () => {
    const fetchPage = mountAuto(baseConfig({ anysearchFetchEnabled: false, firecrawlFetchEnabled: false, httpEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: successFor,
    });
    const failure = requireFailure(value, 'all fetch paths disabled must fail');
    assert.equal(failure.code, 'WEB_PROVIDER_UNAVAILABLE', 'both disabled keeps unavailable code');
    assert.equal(failure.message, 'No fetch provider is enabled; enable HTTP or a fetch service', 'both disabled keeps message');
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'both disabled makes no call');
  });

  await collect('disabled-services-report-unavailable', async () => {
    const fetchPage = mountAuto(baseConfig({ httpEnabled: false, anysearchEnabled: false, firecrawlEnabled: false }));
    const { calls, value } = await withRecordingFetch(() => settle(() => fetchPage({ url: directTarget })), {
      responder: successFor,
    });
    const failure = requireFailure(value, 'no cloud candidates must fail');
    assert.equal(failure.code, 'WEB_PROVIDER_UNAVAILABLE', 'no candidates keeps unavailable code');
    assert.equal(
      failure.message,
      'No fetch provider is enabled; enable HTTP or a fetch service',
      'disabled services are reported as unavailable',
    );
    assert.deepEqual(countCalls(calls), { direct: 0, anysearch: 0, firecrawl: 0, unexpected: 0 }, 'no candidates makes no call');
  });

  assert.deepEqual(failures, [], `云端错误归因与零调用安全文案失败: ${failures.join(' | ')}`);
}
