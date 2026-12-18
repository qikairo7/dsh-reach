import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

import { runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { KeyResolver } from '../../src/credentials.ts';
import { toWebError } from '../../src/errors.ts';
import { createProviders } from '../../src/index.ts';
import {
  findNode,
  loadClientDefinition,
  openSettingsPage,
  selectBackend,
  settingsSection,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import { zh } from '../../src/client/locale.ts';
import { installDnsGuard } from '../lib/network-guard.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import { settingsHarness } from './provider-contract/lib.ts';

async function verify(capability: 'search' | 'fetch') {
  const { routes } = mountPlugin({ config: { cloudFetchEnabled: true }, credentials: { resolve: async () => undefined } });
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
    section: settingsSection({ cloudFetchEnabled: true }),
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

async function keyedFirecrawl() {
  const settings = settingsHarness({ firecrawlEnabled: true }).source;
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
          await assert.rejects(call, (error: unknown) => error instanceof Error && /anonymous request.*HTTP 403/iu.test(error.message));
        }
      },
      { responder: () => Response.json({ success: false, error: 'synthetic denied' }, { status: 403 }) },
    );
    assert.equal(calls.length, 2);
    for (const call of calls) assert.equal(new Headers(call.headers).has('authorization'), false);
    assert.equal(resolveCalls, 0);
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
  const provider = createProviders({ settings: settingsHarness({ firecrawlEnabled: true }).source, resolveKey }).firecrawl;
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
          await assert.rejects(call, (error: unknown) => error instanceof Error && /anonymous request.*HTTP 403/iu.test(error.message));
        }
      },
      { responder: () => Response.json({ success: false, error: 'synthetic denied' }, { status: 403 }) },
    );
    assert.equal(calls.length, 2, `dual-slot Firecrawl sent ${calls.length} anonymous requests; expected 2`);
    assert.deepEqual(
      calls.map((call) => call.url),
      ['https://api.firecrawl.dev/v2/search', 'https://api.firecrawl.dev/v2/scrape'],
    );
    for (const call of calls) {
      assert.equal(call.method, 'POST');
      assert.equal(new Headers(call.headers).has('authorization'), false);
    }
    assert.equal(resolveCalls, 0);
    assert.equal(lastKeySlot(), undefined);
  } finally {
    restore();
  }
}

await runChecks([
  ['firecrawl-search-403', () => verify('search')],
  ['firecrawl-fetch-403', () => verify('fetch')],
  ['firecrawl-configured-key-stays-anonymous', keyedFirecrawl],
  ['firecrawl-dual-slot-single-anonymous-request', dualSlotFirecrawl],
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
      const raw403 = Object.assign(new Error('upstream said no'), { code: 'WEB_PROVIDER_ERROR', status: 403 });
      const explicit = toWebError(raw403, 'Firecrawl', 'search', { anonymous: true });
      assert.equal(explicit.code, 'WEB_PROVIDER_ERROR');
      assert.match(explicit.message, /anonymous request.*HTTP 403/iu);
      const generic = toWebError(raw403, 'Firecrawl', 'search');
      assert.equal(generic.code, 'WEB_PROVIDER_ERROR');
      assert.doesNotMatch(generic.message, /anonymous/iu);
      assert.equal(generic.cause, raw403);
    },
  ],
]);
