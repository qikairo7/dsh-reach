import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

import { runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { KeyResolver } from '../../src/credentials.ts';
import { toWebError } from '../../src/errors.ts';
import { createProviders } from '../../src/index.ts';
import { FirecrawlProvider } from '../../src/providers/firecrawl.ts';
import {
  findNode,
  loadClientDefinition,
  openSettingsPage,
  selectBackend,
  settingsSection,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import { en, zh } from '../../src/client/locale.ts';
import { installDnsGuard } from '../lib/network-guard.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import { errorTexts } from './helpers/provider-fixtures.ts';
import { settingsHarness } from './provider-contract/lib.ts';

const VPN_PROXY_RESTRICTION_ERROR =
  "Unfortunately, your IP address looks like a VPN or proxy, so Firecrawl can't be used without an API key from here";

const VPN_PROXY_RESTRICTION_BODY = Object.freeze({
  success: false,
  error: VPN_PROXY_RESTRICTION_ERROR,
  signup_url: 'https://www.firecrawl.dev/',
});

function reasonKey(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || !('key' in value)) return undefined;
  return typeof value.key === 'string' ? value.key : undefined;
}

function localized(messages: Record<string, string>, key: string, params: Record<string, string | number>): string {
  let text = messages[key] ?? '';
  for (const [name, value] of Object.entries(params)) text = text.replace(`{${name}}`, String(value));
  return text;
}

async function verify(capability: 'search' | 'fetch') {
  const { routes } = mountPlugin({ config: {}, credentials: { resolve: async () => undefined } });
  const route = routes.get('/dsh-reach/health');
  assert.ok(route);
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify({ providerId: 'firecrawl', capability }))]), {
    method: 'POST',
    headers: {},
  });
  let payload = '';
  const restore = installDnsGuard([]);
  try {
    const { calls } = await withRecordingFetch(
      () =>
        route.handler(request, {
          writeHead: (status) => assert.equal(status, 200),
          end(body) {
            payload = body ?? '';
          },
        }),
      { responder: () => Response.json({ success: false, error: 'upstream-detail HTTP 429' }, { status: 403 }) },
    );
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, `https://api.firecrawl.dev/v2/${capability === 'search' ? 'search' : 'scrape'}`);
    assert.equal(new Headers(call.headers).has('authorization'), false);
    assert.deepEqual(
      call.body,
      capability === 'search'
        ? { query: 'DeepSeek Harness', limit: 1, sources: [{ type: 'web' }] }
        : { url: 'https://example.com/', formats: ['markdown'], onlyMainContent: true },
    );
  } finally {
    restore();
  }
  const result: unknown = JSON.parse(payload);
  assert.ok(result && typeof result === 'object' && 'message' in result && typeof result.message === 'string');
  assert.deepEqual(result, { ok: false, providerId: 'firecrawl', code: 'WEB_PROVIDER_ERROR', message: result.message });
  const page = await openSettingsPage({
    section: settingsSection({}),
    fetch: async (url, init) => {
      assert.equal(url, '/dsh-reach/health');
      assert.deepEqual(JSON.parse(String(init?.body)), { providerId: 'firecrawl', capability });
      return Response.json(result);
    },
  });
  const tree = await selectBackend(page, 'firecrawl');
  const button = findNode(tree, (entry) => entry.type === 'button' && textOf(entry) === `Verify ${capability}`);
  assert.ok(button?.props.onClick && !button.props.disabled);
  button.props.onClick();
  const message = findNode(await page.settle(), (entry) => entry.props.role === 'status' && textOf(entry).startsWith('Verify failed'));
  assert.ok(message);
  const english = textOf(message);
  assert.match(english, /upstream.*rejected.*anonymous.*HTTP 403/iu);
  assert.match(english, /if you use a VPN or proxy.*check Firecrawl routing rules.*another provider/iu);
  const reason = page.definition.humanizeVerifyError(result);
  assert.ok(reason && typeof reason === 'object' && 'key' in reason && typeof reason.key === 'string');
  const messages: Record<string, string> = zh;
  const chinese = messages[reason.key].replace('{status}', '403');
  assert.match(chinese, /上游.*拒绝.*匿名.*HTTP 403/u);
  assert.match(chinese, /如使用 VPN 或代理，请检查 Firecrawl 的分流规则，或改用其他来源。/u);
  assert.doesNotMatch(`${textOf(message)} ${chinese}`, /credential|key|密钥|凭据|upstream-detail/iu);
  assert.match(result.message, /anonymous.*HTTP 403/iu);
  assert.doesNotMatch(payload, /upstream-detail|429/u);
}

interface SpecificHttpFailure {
  readonly capability: 'search' | 'fetch';
  readonly status: 403 | 429;
  readonly upstreamBody: Record<string, unknown>;
  readonly expectedCode: 'WEB_PROVIDER_ERROR' | 'WEB_RATE_LIMITED';
  readonly expectedKey: string;
  readonly serverPattern: RegExp;
  readonly englishPattern: RegExp;
  readonly chinesePattern: RegExp;
  readonly forbidden: RegExp;
  readonly statusParam: string;
}

async function verifySpecificHttpFailure({
  capability,
  status,
  upstreamBody,
  expectedCode,
  expectedKey,
  serverPattern,
  englishPattern,
  chinesePattern,
  forbidden,
  statusParam,
}: SpecificHttpFailure) {
  const { routes } = mountPlugin({ config: {}, credentials: { resolve: async () => undefined } });
  const route = routes.get('/dsh-reach/health');
  assert.ok(route);
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify({ providerId: 'firecrawl', capability }))]), {
    method: 'POST',
    headers: {},
  });
  let payload = '';
  const restore = installDnsGuard([]);
  try {
    const { calls } = await withRecordingFetch(
      () =>
        route.handler(request, {
          writeHead: (status) => assert.equal(status, 200),
          end(body) {
            payload = body ?? '';
          },
        }),
      { responder: () => Response.json(upstreamBody, { status }) },
    );
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, `https://api.firecrawl.dev/v2/${capability === 'search' ? 'search' : 'scrape'}`);
    assert.equal(new Headers(call.headers).has('authorization'), false);
    assert.deepEqual(
      call.body,
      capability === 'search'
        ? { query: 'DeepSeek Harness', limit: 1, sources: [{ type: 'web' }] }
        : { url: 'https://example.com/', formats: ['markdown'], onlyMainContent: true },
    );
  } finally {
    restore();
  }
  const result: unknown = JSON.parse(payload);
  assert.ok(result && typeof result === 'object' && 'message' in result && typeof result.message === 'string');
  assert.deepEqual(result, { ok: false, providerId: 'firecrawl', code: expectedCode, message: result.message });
  assert.match(result.message, serverPattern);
  assert.doesNotMatch(result.message, forbidden);
  const page = await openSettingsPage({
    section: settingsSection({}),
    fetch: async (url, init) => {
      assert.equal(url, '/dsh-reach/health');
      assert.deepEqual(JSON.parse(String(init?.body)), { providerId: 'firecrawl', capability });
      return Response.json(result);
    },
  });
  const tree = await selectBackend(page, 'firecrawl');
  const button = findNode(tree, (entry) => entry.type === 'button' && textOf(entry) === `Verify ${capability}`);
  assert.ok(button?.props.onClick && !button.props.disabled);
  button.props.onClick();
  const message = findNode(await page.settle(), (entry) => entry.props.role === 'status' && textOf(entry).startsWith('Verify failed'));
  assert.ok(message);
  const english = textOf(message);
  assert.match(english, englishPattern);
  assert.doesNotMatch(english, forbidden);
  const reason = page.definition.humanizeVerifyError(result);
  const key = reasonKey(reason);
  assert.equal(key, expectedKey);
  const messages: Record<string, string> = zh;
  const chinese = localized(messages, key ?? '', { status: statusParam });
  assert.match(chinese, chinesePattern);
  assert.doesNotMatch(chinese, forbidden);
}

const verifyVpnProxyRestriction = (capability: 'search' | 'fetch') =>
  verifySpecificHttpFailure({
    capability,
    status: 403,
    upstreamBody: VPN_PROXY_RESTRICTION_BODY,
    expectedCode: 'WEB_PROVIDER_ERROR',
    expectedKey: 'verifyReasonAnonymousVpnProxyRejected',
    serverPattern: /rejected the anonymous request from a suspected VPN or proxy exit \(HTTP 403\)/iu,
    englishPattern: /Firecrawl rejected the anonymous request from a suspected VPN or proxy exit.*HTTP 403/iu,
    chinesePattern: /Firecrawl.*疑似.*VPN 或代理出口.*拒绝.*匿名.*HTTP 403/u,
    forbidden: /credential|api key|\bkey\b|密钥|凭据|Unfortunately|signup_url|upstream-detail/iu,
    statusParam: '403',
  });

const verifyRateLimited = (capability: 'search' | 'fetch') =>
  verifySpecificHttpFailure({
    capability,
    status: 429,
    upstreamBody: { success: false, error: 'upstream-detail api key signup_url' },
    expectedCode: 'WEB_RATE_LIMITED',
    expectedKey: 'verifyReasonRateLimited',
    serverPattern: /rate limited \(HTTP 429\)/iu,
    englishPattern: /Rate limited \(HTTP 429\)/iu,
    chinesePattern: /触发限流.*HTTP 429/u,
    forbidden: /upstream-detail|api key|signup_url|credential/iu,
    statusParam: '429',
  });

async function verifyTimeoutUi(capability: 'search' | 'fetch', code: 'WEB_PROVIDER_ERROR' | 'WEB_FETCH_TIMEOUT', message: string) {
  const result = { ok: false, providerId: 'firecrawl', code, message };
  const page = await openSettingsPage({
    section: settingsSection({}),
    fetch: async (url, init) => {
      assert.equal(url, '/dsh-reach/health');
      assert.deepEqual(JSON.parse(String(init?.body)), { providerId: 'firecrawl', capability });
      return Response.json(result);
    },
  });
  const tree = await selectBackend(page, 'firecrawl');
  const button = findNode(tree, (entry) => entry.type === 'button' && textOf(entry) === `Verify ${capability}`);
  assert.ok(button?.props.onClick && !button.props.disabled);
  button.props.onClick();
  const status = findNode(await page.settle(), (entry) => entry.props.role === 'status' && textOf(entry).startsWith('Verify failed'));
  assert.ok(status);
  const english = textOf(status);
  assert.match(english, /Verify failed: The request timed out after 15000 ms\./iu);
  assert.doesNotMatch(english, /aborted|WEB_|upstream-detail/iu);
  const reason = page.definition.humanizeVerifyError(result);
  const key = reasonKey(reason);
  assert.equal(key, 'verifyReasonTimeout');
  const messages: Record<string, string> = zh;
  assert.match(localized(messages, key ?? '', { ms: '15000' }), /请求在 15000 毫秒后超时/u);
}

async function firecrawlKeyWording() {
  assert.match(en.fFirecrawlApiKeyEnv, /optional/iu);
  assert.match(en.hFirecrawlApiKeyEnv, /saved key.*search, fetch and quota/iu);
  assert.match(en.hFirecrawlApiKeyEnv, /without a key.*anonymous/iu);
  assert.doesNotMatch(en.hFirecrawlApiKeyEnv, /only.*quota|never use this key/iu);
  assert.match(zh.fFirecrawlApiKeyEnv, /可选/u);
  assert.match(zh.hFirecrawlApiKeyEnv, /保存 Key 后.*搜索、抓取和查额度/u);
  assert.match(zh.hFirecrawlApiKeyEnv, /未配置时匿名/u);
  assert.doesNotMatch(zh.hFirecrawlApiKeyEnv, /仅用于|不会使用这个 Key/u);
  const page = await openSettingsPage({
    section: settingsSection({}),
    fetch: async () => Response.json({ ok: true }),
  });
  const tree = await selectBackend(page, 'firecrawl');
  const field = findNode(tree, (entry) => entry.props['data-field'] === 'firecrawlApiKeyEnv');
  assert.ok(field);
  const inputId = 'dsh-reach-firecrawlApiKeyEnv';
  const helpId = `${inputId}-help`;
  const helpLabel = en.fieldHelp.replace('{name}', en.fFirecrawlApiKeyEnv);
  const input = findNode(field, (entry) => entry.type === 'input' && entry.props.id === inputId);
  assert.ok(input);
  assert.ok(
    !String(input.props['aria-describedby'] ?? '')
      .split(/\s+/u)
      .includes(helpId),
  );
  const helpButton = findNode(field, (entry) => entry.type === 'button' && entry.props['aria-controls'] === helpId);
  assert.ok(helpButton);
  assert.equal(helpButton.props['aria-label'], helpLabel);
  assert.equal(helpButton.props['aria-expanded'], false);
  assert.equal(
    findNode(field, (entry) => entry.props.id === helpId),
    undefined,
  );
  const onClick = helpButton.props.onClick;
  assert.ok(onClick);
  onClick();
  const expandedTree = await page.settle();
  const expandedField = findNode(expandedTree, (entry) => entry.props['data-field'] === 'firecrawlApiKeyEnv');
  assert.ok(expandedField);
  const expandedButton = findNode(expandedField, (entry) => entry.type === 'button' && entry.props['aria-controls'] === helpId);
  assert.ok(expandedButton);
  assert.equal(expandedButton.props['aria-label'], helpLabel);
  assert.equal(expandedButton.props['aria-expanded'], true);
  const region = findNode(expandedField, (entry) => entry.props.id === helpId);
  assert.ok(region);
  assert.equal(region.props.role, 'region');
  assert.equal(region.props['aria-label'], helpLabel);
  assert.ok(textOf(region).includes(en.hFirecrawlApiKeyEnv));
  const expandedInput = findNode(expandedField, (entry) => entry.type === 'input' && entry.props.id === inputId);
  assert.ok(expandedInput);
  assert.ok(
    String(expandedInput.props['aria-describedby'] ?? '')
      .split(/\s+/u)
      .includes(helpId),
  );
}

async function firecrawlCredentialWhitespace() {
  const settings = settingsHarness({ firecrawl: { enabled: true, networkMode: 'host' } }).source;
  assert.equal(settings().firecrawl.networkMode, 'host');
  const restore = installDnsGuard([]);
  try {
    const { calls } = await withRecordingFetch(
      async () => {
        for (const apiKey of ['   ', '  fixture-key  ']) {
          const provider = new FirecrawlProvider({ settings, resolveKey: async () => undefined, apiKey });
          await provider.search({ query: 'credential whitespace' });
          await provider.fetch({ url: 'https://example.com/' });
        }
      },
      { responder: () => Response.json({ success: true, data: { web: [], markdown: 'test page' } }) },
    );
    assert.deepEqual(
      calls.map((call) => new Headers(call.headers).get('authorization')),
      [null, null, 'Bearer fixture-key', 'Bearer fixture-key'],
    );
  } finally {
    restore();
  }
}

async function keyedFirecrawl() {
  const settings = settingsHarness({ firecrawl: { enabled: true } }).source;
  assert.equal(settings().firecrawl.apiKeyEnv, 'FIRECRAWL_API_KEY');
  let resolveCalls = 0;
  const resolveKey: KeyResolver = Object.assign(
    async (reference: string | undefined) => {
      resolveCalls += 1;
      return reference === 'FIRECRAWL_API_KEY' ? 'synthetic-key' : undefined;
    },
    {
      all: async (reference: string | undefined) => {
        resolveCalls += 1;
        return reference === 'FIRECRAWL_API_KEY' ? ['synthetic-key'] : [];
      },
    },
  );
  const provider = createProviders({ settings, resolveKey }).firecrawl;
  const search = provider.search?.bind(provider);
  const fetch = provider.fetch?.bind(provider);
  assert.ok(search && fetch);
  const lastKeySlot = provider.lastKeySlot;
  assert.ok(lastKeySlot);
  const restore = installDnsGuard([]);
  try {
    const { calls } = await withRecordingFetch(
      async () => {
        for (const call of [() => search({ query: 'keyed probe', maxResults: 1 }), () => fetch({ url: 'https://example.com/' })]) {
          await assert.rejects(
            call,
            (error: unknown) =>
              error instanceof Error && /HTTP 403/iu.test(error.message) && !/anonymous|synthetic/iu.test(errorTexts(error).join('\n')),
          );
        }
      },
      { responder: () => Response.json({ success: false, error: 'synthetic denied' }, { status: 403 }) },
    );
    assert.equal(calls.length, 2);
    for (const call of calls) assert.equal(new Headers(call.headers).get('authorization'), 'Bearer synthetic-key');
    assert.ok(resolveCalls >= 2, 'both operations must resolve the current credentials');
    assert.equal(lastKeySlot(), undefined);
  } finally {
    restore();
  }
}

async function dualSlotFirecrawl() {
  const keys = ['synthetic-firecrawl-key-1', 'synthetic-firecrawl-key-2'];
  let resolveCalls = 0;
  const resolveKey: KeyResolver = Object.assign(
    async (reference: string | undefined) => {
      resolveCalls += 1;
      if (reference === 'FIRECRAWL_API_KEY') return keys[0];
      if (reference === 'FIRECRAWL_API_KEY_2') return keys[1];
      return undefined;
    },
    {
      all: async (reference: string | undefined) => {
        resolveCalls += 1;
        return reference === 'FIRECRAWL_API_KEY' ? [...keys] : [];
      },
    },
  );
  const provider = createProviders({ settings: settingsHarness({ firecrawl: { enabled: true } }).source, resolveKey }).firecrawl;
  const search = provider.search?.bind(provider);
  const fetch = provider.fetch?.bind(provider);
  assert.ok(search && fetch);
  const lastKeySlot = provider.lastKeySlot;
  assert.ok(lastKeySlot);
  const restore = installDnsGuard([]);
  try {
    const { calls } = await withRecordingFetch(
      async () => {
        for (const call of [() => search({ query: 'dual-slot probe', maxResults: 1 }), () => fetch({ url: 'https://example.com/' })]) {
          await assert.rejects(
            call,
            (error: unknown) =>
              error instanceof Error && /HTTP 403/iu.test(error.message) && !/anonymous|synthetic/iu.test(errorTexts(error).join('\n')),
          );
        }
      },
      { responder: () => Response.json({ success: false, error: 'synthetic denied' }, { status: 403 }) },
    );
    assert.equal(calls.length, 4, '403 retries once with the other slot for each operation');
    assert.deepEqual(
      calls.map((call) => new Headers(call.headers).get('authorization')),
      [...keys, ...keys].map((key) => 'Bearer ' + key),
    );
    assert.deepEqual(
      calls.map((call) => call.url),
      [
        'https://api.firecrawl.dev/v2/search',
        'https://api.firecrawl.dev/v2/search',
        'https://api.firecrawl.dev/v2/scrape',
        'https://api.firecrawl.dev/v2/scrape',
      ],
    );
    for (const call of calls) {
      assert.equal(call.method, 'POST');
      assert.equal(call.redirect, 'error');
    }
    assert.ok(resolveCalls >= 2, 'both operations must resolve the current credentials');
    assert.equal(lastKeySlot(), undefined);
  } finally {
    restore();
  }
}

await runChecks([
  ['firecrawl-search-403', () => verify('search')],
  ['firecrawl-fetch-403', () => verify('fetch')],
  ['firecrawl-search-vpn-proxy-403', () => verifyVpnProxyRestriction('search')],
  ['firecrawl-fetch-vpn-proxy-403', () => verifyVpnProxyRestriction('fetch')],
  ['firecrawl-search-429', () => verifyRateLimited('search')],
  ['firecrawl-fetch-429', () => verifyRateLimited('fetch')],
  [
    'firecrawl-search-timeout-ui',
    () =>
      verifyTimeoutUi(
        'search',
        'WEB_PROVIDER_ERROR',
        'WEB_PROVIDER_ERROR: Firecrawl search failed: Firecrawl search timed out after 15000 ms',
      ),
  ],
  [
    'firecrawl-fetch-timeout-ui',
    () => verifyTimeoutUi('fetch', 'WEB_FETCH_TIMEOUT', 'Firecrawl fetch timed out: Firecrawl fetch timed out after 15000 ms'),
  ],
  ['firecrawl-key-wording', firecrawlKeyWording],
  ['firecrawl-key-whitespace', firecrawlCredentialWhitespace],
  ['firecrawl-configured-key-auth-failure', keyedFirecrawl],
  ['firecrawl-dual-slot-auth-rotation', dualSlotFirecrawl],
  [
    'firecrawl-other-statuses',
    () => {
      const client = loadClientDefinition();
      assert.ok(client);
      for (const [providerId, status, key] of [
        ['tavily', '403', 'verifyReasonAuth'],
        ['firecrawl', '403', 'verifyReasonAuth'],
        ['firecrawl', '429', 'verifyReasonRateLimited'],
        ['firecrawl', '503', 'verifyReasonServer'],
      ]) {
        const failure = { providerId, code: 'WEB_PROVIDER_ERROR', message: `Provider failed (HTTP ${status})` };
        assert.deepEqual(structuredClone(client.humanizeVerifyError(failure)), { key, params: { status } });
      }
      const otherAnonymous = client.humanizeVerifyError({
        providerId: 'tavily',
        code: 'WEB_PROVIDER_ERROR',
        message: 'Tavily search failed: the upstream service rejected the anonymous request (HTTP 403)',
      });
      assert.deepEqual(structuredClone(otherAnonymous), { key: 'verifyReasonAuth', params: { status: '403' } });
      const otherSpecific = client.humanizeVerifyError({
        providerId: 'tavily',
        code: 'WEB_PROVIDER_ERROR',
        message: 'Tavily search failed: the upstream service rejected the anonymous request from a suspected VPN or proxy exit (HTTP 403)',
      });
      assert.deepEqual(structuredClone(otherSpecific), { key: 'verifyReasonAuth', params: { status: '403' } });
      const raw403 = Object.assign(new Error('upstream said no'), { code: 'WEB_PROVIDER_ERROR', status: 403 });
      const explicit = toWebError(raw403, 'Firecrawl', 'search', { anonymous: true });
      assert.equal(explicit.code, 'WEB_PROVIDER_ERROR');
      assert.match(explicit.message, /anonymous request.*HTTP 403/iu);
      const generic = toWebError(raw403, 'Firecrawl', 'search');
      assert.equal(generic.code, 'WEB_PROVIDER_ERROR');
      assert.doesNotMatch(generic.message, /anonymous/iu);
      assert.equal(generic.cause, raw403);
      const vpnRaw = Object.assign(new Error('Firecrawl search failed (HTTP 403): raw'), {
        code: 'WEB_PROVIDER_ERROR',
        status: 403,
        responseBody: JSON.stringify(VPN_PROXY_RESTRICTION_BODY),
      });
      const specific = toWebError(vpnRaw, 'Firecrawl', 'search', { anonymous: true });
      assert.equal(specific.code, 'WEB_PROVIDER_ERROR');
      assert.match(specific.message, /rejected the anonymous request from a suspected VPN or proxy exit \(HTTP 403\)/iu);
      assert.doesNotMatch(specific.message, /Unfortunately|api key|signup_url|upstream-detail/iu);
      for (const [label, responseBody] of [
        ['mention-only', JSON.stringify({ success: false, error: 'VPN or proxy settings need review' })],
        ['wrong-success', JSON.stringify({ success: true, error: VPN_PROXY_RESTRICTION_ERROR })],
        ['forged-status', JSON.stringify({ success: false, error: 'HTTP 403 status 403 VPN or proxy' })],
        ['plain-text', VPN_PROXY_RESTRICTION_ERROR],
      ] as const) {
        const candidate = Object.assign(new Error(`Firecrawl search failed (HTTP 403): ${label}`), {
          code: 'WEB_PROVIDER_ERROR',
          status: 403,
          responseBody,
        });
        const mapped = toWebError(candidate, 'Firecrawl', 'search', { anonymous: true });
        assert.match(mapped.message, /upstream service rejected the anonymous request \(HTTP 403\)/iu, label);
        assert.doesNotMatch(mapped.message, /suspected VPN or proxy exit|Unfortunately|api key|signup_url/iu, label);
      }
      const messageOnly = Object.assign(new Error(`Firecrawl search failed (HTTP 403): ${VPN_PROXY_RESTRICTION_ERROR}`), {
        code: 'WEB_PROVIDER_ERROR',
        status: 403,
      });
      const messageOnlyMapped = toWebError(messageOnly, 'Firecrawl', 'search', { anonymous: true });
      assert.doesNotMatch(messageOnlyMapped.message, /suspected VPN or proxy exit|Unfortunately|api key|signup_url/iu);
      const otherProvider = toWebError(vpnRaw, 'Tavily', 'search', { anonymous: true });
      assert.doesNotMatch(otherProvider.message, /suspected VPN or proxy exit/iu);
      const limitedRaw = Object.assign(new Error('Firecrawl search failed (HTTP 429): raw'), {
        code: 'WEB_RATE_LIMITED',
        status: 429,
        responseBody: JSON.stringify(VPN_PROXY_RESTRICTION_BODY),
      });
      const limited = toWebError(limitedRaw, 'Firecrawl', 'search', { anonymous: true });
      assert.equal(limited.code, 'WEB_RATE_LIMITED');
      assert.match(limited.message, /rate limited \(HTTP 429\)/iu);
      assert.doesNotMatch(limited.message, /VPN|proxy|Unfortunately|api key|signup_url/iu);
      const timeoutSearch = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_PROVIDER_ERROR',
        message: 'WEB_PROVIDER_ERROR: Firecrawl search failed: Firecrawl search timed out after 15000 ms',
      });
      assert.deepEqual(structuredClone(timeoutSearch), { key: 'verifyReasonTimeout', params: { ms: '15000' } });
      const timeoutFetch = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_FETCH_TIMEOUT',
        message: 'Firecrawl fetch timed out: Firecrawl fetch timed out after 15000 ms',
      });
      assert.deepEqual(structuredClone(timeoutFetch), { key: 'verifyReasonTimeout', params: { ms: '15000' } });
      const aborted = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_ABORTED',
        message: 'Firecrawl search aborted',
      });
      assert.equal(reasonKey(aborted), undefined);
      assert.doesNotMatch(JSON.stringify(aborted), /verifyReasonTimeout|timed out/iu);
      const abortWithTimeoutText = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_ABORTED',
        message: 'Firecrawl search timed out after 15000 ms',
      });
      assert.equal(reasonKey(abortWithTimeoutText), undefined);
      const notEnding = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_PROVIDER_ERROR',
        message: 'Firecrawl search failed: timed out after 15000 ms with upstream detail',
      });
      assert.equal(reasonKey(notEnding), undefined);
      const httpPriority = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_FETCH_TIMEOUT',
        message: 'Firecrawl fetch failed (HTTP 429) timed out after 15000 ms',
      });
      assert.deepEqual(structuredClone(httpPriority), { key: 'verifyReasonRateLimited', params: { status: '429' } });
      const httpAnonymousPriority = client.humanizeVerifyError({
        providerId: 'firecrawl',
        code: 'WEB_FETCH_TIMEOUT',
        message: 'Firecrawl fetch failed: the upstream service rejected the anonymous request (HTTP 403) timed out after 15000 ms',
      });
      assert.deepEqual(structuredClone(httpAnonymousPriority), {
        key: 'verifyReasonAnonymousRejected',
        params: { status: '403' },
      });
      assert.match(en.verifyReasonTimeout.replace('{ms}', '15000'), /timed out after 15000 ms/iu);
      assert.match(zh.verifyReasonTimeout.replace('{ms}', '15000'), /15000 毫秒后超时/u);
    },
  ],
]);
