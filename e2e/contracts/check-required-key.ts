import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

import { PROVIDER_IDS, settingsKeyForProvider } from '../../src/catalog.ts';
import { classifyFailure, failureStatus } from '../../src/errors.ts';
import { quotaSlotRef } from '../../src/quota.ts';
import { SETTINGS_SPEC } from '../../src/settings.ts';
import { createInvariantRegistry, runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import {
  findAll,
  findNode,
  loadClientDefinition,
  openSettingsPage,
  revealBackend,
  rowOf,
  saveOf,
  settingsSection,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import type { ClientDefinition, FixtureNode } from '../../scripts/helpers/client-fixture.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import { createTransport, rejected, withTransport } from './provider-contract/lib.ts';
import type { TransportCall } from './provider-contract/lib.ts';

const { invariant, asEntries } = createInvariantRegistry();
const requiredCloud = 'crawl4ai';
const services = ['zhihu', 'tinyfish', requiredCloud];

const settingKeyByPath = new Map(SETTINGS_SPEC.map((spec) => [spec.path, spec.key]));

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const syntheticReference = (label: string) => `DSH_REACH_36_${label}_${randomBytes(5).toString('hex').toUpperCase()}`;

const syntheticSecret = (label: string, markers: Set<string>) => {
  const value = `SIM36_${label}_${randomBytes(10).toString('hex')}`;
  markers.add(value);
  return value;
};

const containsMarker = (texts: readonly string[], markers: ReadonlySet<string>): boolean => {
  for (const text of texts) {
    for (const marker of markers) if (text.includes(marker)) return true;
  }
  return false;
};

const errorStrings = (error: unknown, seen = new WeakSet<object>()): string[] => {
  if (typeof error === 'string') return [error];
  if (error === null || typeof error !== 'object') return [];
  if (seen.has(error)) return [];
  seen.add(error);
  const strings: string[] = [];
  if ('message' in error && typeof error.message === 'string') strings.push(error.message);
  if ('stack' in error && typeof error.stack === 'string') strings.push(error.stack);
  if ('responseBody' in error && typeof error.responseBody === 'string') strings.push(error.responseBody);
  if ('cause' in error) strings.push(...errorStrings(error.cause, seen));
  return strings;
};

const keyHeaderFor = (providerId: string): string =>
  providerId === 'tinyfish' || providerId === 'keenable' ? 'x-api-key' : 'authorization';

const credentialOf = (providerId: string, init: RequestInit | undefined): string | null => {
  const value = new Headers(init?.headers).get(keyHeaderFor(providerId));
  return value === null ? null : value.replace(/^Bearer\s+/iu, '');
};

const presentedCredentialOf = (providerId: string, call: TransportCall): string | null => {
  const value = call.headers[keyHeaderFor(providerId)];
  return value === undefined ? null : value.replace(/^Bearer\s+/iu, '');
};

const successPayload = (providerId: string, count: number): Record<string, unknown> => {
  if (providerId === 'zhihu' || providerId === 'zhihu-site') {
    return {
      Code: 0,
      Data: {
        Items: Array.from({ length: count }, (_, index) => ({
          Url: `https://zhuanlan.zhihu.example/${index + 1}`,
          Title: `Zhihu result ${index + 1}`,
          ContentText: 'zhihu body',
        })),
      },
    };
  }
  if (providerId === 'tinyfish') {
    return {
      results: Array.from({ length: count }, (_, index) => ({
        url: `https://tf.example/${index + 1}`,
        title: `Tiny result ${index + 1}`,
        snippet: 'result snippet',
      })),
    };
  }
  const items = Array.from({ length: count }, (_, index) => ({
    url: `https://${providerId}.example/${index + 1}`,
    title: `${providerId} result ${index + 1}`,
    snippet: 'result snippet',
    content: 'result snippet',
    description: 'result snippet',
  }));
  if (providerId === 'firecrawl') return { success: true, data: { web: items } };
  if (providerId === 'anysearch') return { code: 0, data: { results: items } };
  if (providerId === 'tavily' || providerId === 'keenable') return { results: items };
  return {
    rows: Array.from({ length: count }, (_, index) => ({
      url: `https://cloud.example/${index + 1}`,
      title: `Cloud result ${index + 1}`,
      snippet: 'result snippet',
    })),
  };
};

const fetchSuccessPayload = (providerId: string, url: string, text: string): Record<string, unknown> => {
  if (providerId === 'tinyfish') {
    return { results: [{ url, final_url: url, title: 'TinyFish page', text, format: 'markdown' }], errors: [] };
  }
  if (providerId === 'firecrawl') return { success: true, data: { markdown: text, metadata: { url, statusCode: 200 } } };
  if (providerId === 'anysearch') return { code: 0, data: { url, title: 'AnySearch page', content: text } };
  if (providerId === 'tavily') return { results: [{ url, title: 'Tavily page', raw_content: text }] };
  if (providerId === 'keenable') return { results: [{ url, title: 'Keenable page', content: text }] };
  throw new Error(`no fetch payload for ${providerId}`);
};

const PREFLIGHT_PATHS: ReadonlySet<string> = new Set(['/v1/wallet', '/api/v1/quota', '/v1/usage', '/v1/billing']);

const preflightCallsOf = (calls: readonly TransportCall[]): TransportCall[] =>
  calls.filter((call) => PREFLIGHT_PATHS.has(new URL(call.url).pathname));

const providerConfig = (providerId: string, reference: string): Record<string, unknown> => {
  const settingsKey = settingsKeyForProvider(providerId);
  const config: Record<string, unknown> = {
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    enrichEnabled: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    requestTimeoutMs: 1_000,
    searchCacheTtlMs: 0,
    fetchCacheTtlMs: 0,
    fastPrimaryProvider: providerId,
    fastMaxFallbacks: 0,
    defaultSearchOrder: [providerId],
    chineseSearchOrder: [providerId],
    fetchOrder: [providerId],
    cleanFetchOrder: [providerId],
  };
  for (const id of PROVIDER_IDS) {
    const key = settingKeyByPath.get(`${settingsKeyForProvider(id)}.enabled`);
    if (key !== undefined) config[key] = false;
  }
  const enabledKey = settingKeyByPath.get(`${settingsKey}.enabled`);
  assert.ok(enabledKey !== undefined, `${providerId} enabled setting must exist`);
  config[enabledKey] = true;
  const referenceKey = settingKeyByPath.get(`${settingsKey}.apiKeyEnv`);
  assert.ok(referenceKey !== undefined, `${providerId} reference setting must exist`);
  config[referenceKey] = reference;
  if (providerId === 'zhihu' || providerId === 'zhihu-site') {
    const searchModeKey = settingKeyByPath.get('zhihu.searchMode');
    assert.ok(searchModeKey !== undefined, 'zhihu search mode setting must exist');
    config[searchModeKey] = providerId === 'zhihu-site' ? 'site' : 'global';
  }
  return config;
};

const mountForHealth = (
  providerId: string,
  reference: string,
  keys: ReadonlyMap<string, string>,
  overrides: Record<string, unknown> = {},
) => {
  const host = mountPlugin({
    config: { ...providerConfig(providerId, reference), ...overrides },
    credentials: {
      resolve: async (name) => {
        const value = keys.get(name);
        return value === undefined ? undefined : { value };
      },
    },
  });
  return { host };
};

const invokeHealth = async (host: ReturnType<typeof mountPlugin>, payload: Record<string, unknown>) => {
  const route = host.routes.get('/dsh-reach/health');
  assert.ok(route !== undefined, 'health route must be mounted');
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
  });
  let status = 0;
  let text = '';
  await route.handler(request, {
    writeHead(code) {
      status = code;
    },
    end(body) {
      text = String(body ?? '');
    },
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  return { status, text, json: isRecord(parsed) ? parsed : undefined };
};

const humanizedOf = (client: ClientDefinition, json: Record<string, unknown> | undefined) => {
  const human: unknown = client.humanizeVerifyError(
    json === undefined ? undefined : { providerId: json.providerId, code: json.code, message: json.message },
  );
  const serialized = JSON.stringify(human) ?? '';
  if (!isRecord(human)) return { key: undefined, status: undefined, serialized };
  const key = typeof human.key === 'string' ? human.key : undefined;
  const params = isRecord(human.params) ? human.params : undefined;
  const status = params !== undefined && typeof params.status === 'string' ? params.status : undefined;
  return { key, status, serialized };
};

type HealthReply = Awaited<ReturnType<typeof invokeHealth>>;

const expectedPausedMessage =
  'DSH-Reach paused verification after an earlier request failed. No new search or fetch request was sent. Try again later.';

const assertHealthOk = (reply: HealthReply, providerId: string, keySlot: number, label: string): Record<string, unknown> => {
  assert.equal(reply.status, 200, `${label} health status`);
  assert.ok(reply.json !== undefined, `${label} health JSON`);
  assert.equal(reply.json.ok, true, `${label} health succeeds`);
  assert.equal(reply.json.providerId, providerId, `${label} providerId`);
  assert.equal(reply.json.keySlot, keySlot, `${label} keySlot`);
  return reply.json;
};

const assertHealthMessage = (reply: HealthReply, providerId: string, code: string, message: string, label: string) => {
  assert.equal(reply.status, 200, `${label} health HTTP status`);
  assert.ok(reply.json !== undefined, `${label} health JSON`);
  assert.equal(reply.json.ok, false, `${label} health fails`);
  assert.equal(reply.json.providerId, providerId, `${label} providerId`);
  assert.equal(reply.json.code, code, `${label} code`);
  assert.equal(reply.json.message, message, `${label} message`);
  assert.equal('status' in reply.json, false, `${label} must not invent status`);
  assert.equal('keySlot' in reply.json, false, `${label} must not claim keySlot`);
};

const assertHttpFailure = (reply: HealthReply, providerId: string, code: string, status: number, label: string) => {
  assert.equal(reply.status, 200, `${label} health HTTP status`);
  assert.ok(reply.json !== undefined, `${label} health JSON`);
  assert.equal(reply.json.ok, false, `${label} health fails`);
  assert.equal(reply.json.providerId, providerId, `${label} providerId`);
  assert.equal(reply.json.code, code, `${label} code`);
  assert.match(String(reply.json.message), new RegExp(`\\(HTTP ${status}\\)`, 'u'), `${label} keeps this HTTP status`);
  assert.equal('status' in reply.json, false, `${label} keeps existing response fields`);
  assert.equal('keySlot' in reply.json, false, `${label} failure must not claim keySlot`);
};

const autoFetchOf = (host: ReturnType<typeof mountPlugin>) => {
  const auto = host.fetch.get('auto');
  assert.ok(auto?.fetch !== undefined, 'auto fetch must be registered');
  return auto.fetch.bind(auto);
};

const autoSearchOf = (host: ReturnType<typeof mountPlugin>) => {
  const auto = host.search.get('auto');
  assert.ok(auto?.search !== undefined, 'auto search must be registered');
  return auto.search.bind(auto);
};

interface KeyedProviderCase {
  readonly id: string;
  readonly searchPath: string;
  readonly supportsFetch: boolean;
}

const keyedProviders: readonly KeyedProviderCase[] = [
  { id: 'tinyfish', searchPath: '/', supportsFetch: true },
  { id: requiredCloud, searchPath: '/tools/search', supportsFetch: true },
  { id: 'zhihu', searchPath: '/api/v1/content/global_search', supportsFetch: false },
  { id: 'zhihu-site', searchPath: '/api/v1/content/zhihu_search', supportsFetch: false },
  { id: 'keenable', searchPath: '/v1/search', supportsFetch: true },
  { id: 'tavily', searchPath: '/search', supportsFetch: true },
  { id: 'firecrawl', searchPath: '/v2/search', supportsFetch: true },
  { id: 'anysearch', searchPath: '/v1/search', supportsFetch: true },
];

const requiredKeyProviders: readonly KeyedProviderCase[] = keyedProviders.filter(
  (provider) => provider.id === 'tinyfish' || provider.id === requiredCloud || provider.id === 'zhihu' || provider.id === 'zhihu-site',
);

interface PublicProviderCase {
  readonly id: string;
  readonly searchPath: string;
  readonly fetchPath: string;
  readonly publicSearchPath: string;
  readonly publicFetchPath: string;
  readonly keyHeader: string;
  readonly keyPrefix: string;
}

const publicProviders: readonly PublicProviderCase[] = [
  {
    id: 'anysearch',
    searchPath: '/v1/search',
    fetchPath: '/v1/extract',
    publicSearchPath: '/v1/search',
    publicFetchPath: '/v1/extract',
    keyHeader: 'authorization',
    keyPrefix: 'Bearer ',
  },
  {
    id: 'keenable',
    searchPath: '/v1/search',
    fetchPath: '/v1/fetch',
    publicSearchPath: '/v1/search/public',
    publicFetchPath: '/v1/fetch/public',
    keyHeader: 'x-api-key',
    keyPrefix: '',
  },
  {
    id: 'tavily',
    searchPath: '/search',
    fetchPath: '/extract',
    publicSearchPath: '/search',
    publicFetchPath: '/extract',
    keyHeader: 'authorization',
    keyPrefix: 'Bearer ',
  },
  {
    id: 'firecrawl',
    searchPath: '/v2/search',
    fetchPath: '/v2/scrape',
    publicSearchPath: '/v2/search',
    publicFetchPath: '/v2/scrape',
    keyHeader: 'authorization',
    keyPrefix: 'Bearer ',
  },
];

const probePageUrl = 'https://example.com/';

function click(button: FixtureNode | undefined) {
  assert.ok(button?.props.onClick);
  assert.notEqual(button.props.disabled, true);
  button.props.onClick();
}

for (const id of services) {
  invariant(`required-key:save:${id}`, async () => {
    const field = `${id}Enabled`;
    const section = settingsSection({ [field]: false });
    let requests = 0;
    const page = await openSettingsPage({
      section,
      fetch: async () => {
        requests += 1;
        throw new Error('No provider requests expected');
      },
    });
    const toggle = () => findNode(rowOf(page.getTree(), id), (node) => node.props.role === 'switch');
    click(toggle());
    click(saveOf(await page.settle()));
    await page.settle();
    assert.equal(section.value[field], true);
    assert.equal(page.harness.credentialSetCalls.length, 0);
    assert.equal(page.harness.credentialUnsetCalls.length, 0);
    await page.remount();
    const tree = await revealBackend(page, id);
    assert.equal(toggle()?.props['aria-checked'], true);
    assert.match(textOf(rowOf(tree, id)), /Key required/u);
    const detail = findNode(tree, (node) => node.props['data-service-detail'] === id);
    assert.ok(detail);
    const slot = findNode(detail, (node) => node.props['data-secret'] === `${id}:1`);
    assert.equal(findNode(slot, (node) => node.type === 'input')?.props.disabled, false);
    const actions = findAll(detail, (node) => node.props['data-probe'] !== undefined || node.props['data-quota-slot'] !== undefined);
    assert.equal(actions.length, id === 'crawl4ai' ? 2 : 3);
    for (const action of actions) assert.equal(findNode(action, (node) => node.type === 'button')?.props.disabled, true);
    assert.equal(requests, 0);
    assert.match(textOf(detail), /No key, so this does not run/u, `${id} must explain why it will not run`);
    click(toggle());
    const off = await page.settle();
    assert.equal(toggle()?.props['aria-checked'], false);
    assert.doesNotMatch(textOf(rowOf(off, id)), /Key required/u);
  });
}

invariant('required-key:controls', async () => {
  const page = await openSettingsPage({
    section: settingsSection({ tinyfishEnabled: true, anysearchEnabled: true }),
    credentialsDescribe: () => ({ ok: true, value: { TINYFISH_API_KEY: { configured: true } } }),
  });
  for (const id of ['tinyfish', 'anysearch']) {
    const tree = await revealBackend(page, id);
    const detail = findNode(tree, (node) => node.props['data-service-detail'] === id);
    assert.ok(detail);
    assert.doesNotMatch(textOf(detail), /No key, so this does not run/u);
    const probe = findNode(detail, (node) => node.props['data-probe'] === `${id}:search`);
    assert.equal(findNode(probe, (node) => node.type === 'button')?.props.disabled, false);
  }
});

invariant('required-key:auto', async () => {
  const { calls } = await withRecordingFetch(async () => {
    for (const id of [...services, 'zhihu-site']) {
      const service = id === 'zhihu-site' ? 'zhihu' : id;
      const reference = `DSH_REACH_UNSET_${service.toUpperCase()}`;
      assert.ok(process.env[reference] === undefined);
      const { search, fetch } = mountPlugin({
        config: {
          [`${service}Enabled`]: true,
          [`${service}ApiKeyEnv`]: reference,
          zhihuSearchMode: id === 'zhihu-site' ? 'site' : 'global',
          httpEnabled: false,
          anysearchEnabled: false,
          keenableEnabled: false,
          exaEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          searchMode: 'fast',
          fastPrimaryProvider: id,
          intentRouting: false,
          defaultSearchOrder: [id],
          chineseSearchOrder: [id],
          fetchOrder: [id],
          cleanFetchOrder: [id],
        },
        credentials: { resolve: async () => undefined },
      });
      const autoSearch = search.get('auto');
      assert.ok(autoSearch?.search);
      assert.equal(await search.get(id)?.ready?.(undefined), false);
      await assert.rejects(autoSearch.search({ query: 'sample' }), { code: 'WEB_PROVIDER_UNAVAILABLE' });
      if (service === 'zhihu') continue;
      const autoFetch = fetch.get('auto');
      assert.ok(autoFetch?.fetch);
      assert.equal(await fetch.get(id)?.ready?.(undefined), false);
      await assert.rejects(autoFetch.fetch({ url: 'https://example.com/' }), { code: 'WEB_PROVIDER_UNAVAILABLE' });
    }
  });
  assert.equal(calls.length, 0);
});

invariant('C623', async () => {
  const markers = new Set<string>();

  for (const provider of keyedProviders) {
    const reference = syntheticReference('SINGLE');
    const key = syntheticSecret('SINGLE_KEY', markers);
    const { host } = mountForHealth(provider.id, reference, new Map([[reference, key]]));
    let presented = false;
    const transport = createTransport((url, init) => {
      assert.equal(new URL(url).pathname, provider.searchPath, `${provider.id} single-key search endpoint`);
      presented ||= credentialOf(provider.id, init) === key;
      return jsonResponse(successPayload(provider.id, 1));
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
    assertHealthOk(reply, provider.id, 1, `${provider.id} single-key`);
    assert.equal(reply.json?.count, 1, `${provider.id} single-key reports one result`);
    assert.equal(presented, true, `${provider.id} single-key sends its configured key`);
    assert.equal(preflightCallsOf(transport.calls).length, 0, `${provider.id} single-key sends no preflight request`);
    assert.equal(transport.calls.length, 1, `${provider.id} single-key sends only the business request`);
  }

  for (const provider of keyedProviders) {
    for (const rejectStatus of [401, 403]) {
      const reference = syntheticReference('ROTATE');
      const primary = syntheticSecret('ROTATE_PRIMARY', markers);
      const backup = syntheticSecret('ROTATE_BACKUP', markers);
      const { host } = mountForHealth(
        provider.id,
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      let primaryBusiness = 0;
      let backupBusiness = 0;
      const transport = createTransport((url, init) => {
        assert.equal(new URL(url).pathname, provider.searchPath, `${provider.id} rotation endpoint`);
        const presented = credentialOf(provider.id, init);
        if (presented === primary) {
          primaryBusiness += 1;
          return jsonResponse({ error: `upstream rejection ${rejectStatus}` }, rejectStatus);
        }
        if (presented === backup) {
          backupBusiness += 1;
          return jsonResponse(successPayload(provider.id, 1));
        }
        throw new Error('rotation probe presented an unexpected credential');
      });
      const first = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
      assertHealthOk(first, provider.id, 2, `${provider.id} ${rejectStatus} rotation`);
      assert.equal(first.json?.count, 1, `${provider.id} ${rejectStatus} rotation reports one result`);
      assert.equal(primaryBusiness, 1, `${provider.id} ${rejectStatus} rotation tries primary once`);
      assert.equal(backupBusiness, 1, `${provider.id} ${rejectStatus} rotation answers from backup`);
      assert.equal(preflightCallsOf(transport.calls).length, 0, `${provider.id} ${rejectStatus} rotation sends no preflight request`);
      const before = transport.calls.length;
      const second = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
      assertHealthOk(second, provider.id, 2, `${provider.id} ${rejectStatus} resting primary`);
      assert.equal(second.json?.count, 1, `${provider.id} ${rejectStatus} resting primary reports one result`);
      const secondBusiness = transport.calls.slice(before);
      assert.equal(secondBusiness.length, 1, `${provider.id} ${rejectStatus} resting primary sends one request`);
      const secondCall = secondBusiness[0];
      assert.equal(
        secondCall === undefined ? null : presentedCredentialOf(provider.id, secondCall),
        backup,
        `${provider.id} ${rejectStatus} resting primary reuses backup credential`,
      );
      assert.equal(
        transport.calls.length,
        primaryBusiness + backupBusiness,
        `${provider.id} ${rejectStatus} rotation sends only business requests`,
      );
    }
  }

  {
    const reference = syntheticReference('CONCURRENT');
    const primary = syntheticSecret('CONCURRENT_PRIMARY', markers);
    const backup = syntheticSecret('CONCURRENT_BACKUP', markers);
    const { host } = mountForHealth(
      requiredCloud,
      reference,
      new Map([
        [reference, primary],
        [`${reference}_2`, backup],
      ]),
    );
    let primaryRequests = 0;
    let backupRequests = 0;
    let releasePrimary: ((response: Response) => void) | undefined;
    const transport = createTransport((_url, init) => {
      const presented = credentialOf(requiredCloud, init);
      if (presented === backup) {
        backupRequests += 1;
        return new Promise<Response>((resolveBackup) => {
          assert.ok(releasePrimary !== undefined, 'primary request must be pending before backup resolves');
          resolveBackup(jsonResponse(successPayload(requiredCloud, 2)));
          releasePrimary(jsonResponse(successPayload(requiredCloud, 1)));
        });
      }
      if (presented === primary) {
        primaryRequests += 1;
        if (primaryRequests === 1) {
          return new Promise<Response>((resolve) => {
            releasePrimary = resolve;
          });
        }
        if (primaryRequests === 2) return jsonResponse({ error: 'upstream rejection' }, 401);
      }
      throw new Error('concurrent probe presented an unexpected credential');
    });
    const replies = await withTransport(transport, () =>
      Promise.all([
        invokeHealth(host, { providerId: requiredCloud, capability: 'search' }),
        invokeHealth(host, { providerId: requiredCloud, capability: 'search' }),
      ]),
    );
    assert.equal(primaryRequests, 2, 'both concurrent health probes start on primary');
    assert.equal(backupRequests, 1, 'only the rejected concurrent probe rotates to backup');
    const observed = replies.map((reply) => ({
      ok: reply.json?.ok === true,
      count: typeof reply.json?.count === 'number' ? reply.json.count : -1,
      keySlot: typeof reply.json?.keySlot === 'number' ? reply.json.keySlot : 0,
    }));
    observed.sort((left, right) => left.count - right.count);
    assert.deepEqual(
      observed,
      [
        { ok: true, count: 1, keySlot: 1 },
        { ok: true, count: 2, keySlot: 2 },
      ],
      'concurrent health calls keep independent physical key slots',
    );
  }

  {
    const reference = syntheticReference('REVOKED');
    const key = syntheticSecret('REVOKED_KEY', markers);
    const keys = new Map([[reference, key]]);
    const { host } = mountForHealth(requiredCloud, reference, keys);
    const transport = createTransport(() => jsonResponse(successPayload(requiredCloud, 1)));
    const before = await withTransport(transport, () => invokeHealth(host, { providerId: requiredCloud, capability: 'search' }));
    assert.equal(before.json?.ok, true, 'keyed health succeeds before revocation');
    assert.equal(before.json?.keySlot, 1, 'keyed health reports slot 1 before revocation');
    const callsBefore = transport.calls.length;
    keys.clear();
    const after = await withTransport(transport, () => invokeHealth(host, { providerId: requiredCloud, capability: 'search' }));
    assert.equal(after.json?.ok, false, 'revoked key health fails');
    assert.equal(after.json?.code, 'WEB_PROVIDER_UNAVAILABLE', 'revoked key health is unavailable');
    assert.equal(after.json?.keySlot, undefined, 'revoked key must not report a stale slot');
    assert.equal(transport.calls.length, callsBefore, 'revoked key must not send another request');
  }

  const gapCases: readonly {
    readonly label: string;
    readonly slots: readonly number[];
    readonly failing: readonly number[];
    readonly expectedSlot: number;
    readonly expectedCalls: readonly number[];
  }[] = [
    { label: 'first slot empty', slots: [2], failing: [], expectedSlot: 2, expectedCalls: [2] },
    { label: 'interval slot empty', slots: [2, 4], failing: [2], expectedSlot: 4, expectedCalls: [2, 4] },
  ];
  for (const provider of requiredKeyProviders.filter((entry) => entry.id === requiredCloud || entry.id === 'tinyfish')) {
    for (const gap of gapCases) {
      const reference = syntheticReference('GAP');
      const keys = new Map<string, string>();
      const slotOfKey = new Map<string, number>();
      for (const slot of gap.slots) {
        const secret = syntheticSecret(`GAP_${slot}`, markers);
        keys.set(quotaSlotRef(reference, slot), secret);
        slotOfKey.set(secret, slot);
      }
      const { host } = mountForHealth(provider.id, reference, keys);
      const seenSlots: number[] = [];
      const transport = createTransport((url, init) => {
        assert.equal(new URL(url).pathname, provider.searchPath, `${provider.id} ${gap.label} search endpoint`);
        const presented = credentialOf(provider.id, init);
        const slot = presented === null ? undefined : slotOfKey.get(presented);
        assert.ok(slot !== undefined, `${provider.id} ${gap.label} sends a configured credential`);
        seenSlots.push(slot);
        if (gap.failing.includes(slot)) return jsonResponse({ error: 'upstream rejection' }, 401);
        return jsonResponse(successPayload(provider.id, 1));
      });
      const reply = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
      assertHealthOk(reply, provider.id, gap.expectedSlot, `${provider.id} ${gap.label}`);
      assert.equal(reply.json?.count, 1, `${provider.id} ${gap.label} reports one result`);
      assert.deepEqual(seenSlots, gap.expectedCalls, `${provider.id} ${gap.label} skips empty slots and keeps real slot numbers`);
      assert.equal(preflightCallsOf(transport.calls).length, 0, `${provider.id} ${gap.label} sends no preflight request`);
      assert.equal(transport.calls.length, gap.expectedCalls.length, `${provider.id} ${gap.label} sends only business requests`);
    }
  }

  for (const provider of publicProviders) {
    {
      const reference = syntheticReference('ACCOUNT');
      const key = syntheticSecret('ACCOUNT_KEY', markers);
      const { host } = mountForHealth(provider.id, reference, new Map([[reference, key]]));
      const transport = createTransport((url, init) => {
        const path = new URL(url).pathname;
        assert.ok(
          path === provider.searchPath || path === provider.fetchPath,
          `${provider.id} keyed request must use a business endpoint, saw ${path}`,
        );
        assert.equal(
          new Headers(init?.headers).get(provider.keyHeader),
          `${provider.keyPrefix}${key}`,
          `${provider.id} keyed request sends the configured key`,
        );
        return path === provider.searchPath
          ? jsonResponse(successPayload(provider.id, 1))
          : jsonResponse(
              fetchSuccessPayload(provider.id, probePageUrl, 'Synthetic account page body long enough for extraction. '.repeat(4)),
            );
      });
      const search = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
      assertHealthOk(search, provider.id, 1, `${provider.id} keyed search`);
      assert.equal(search.json?.count, 1, `${provider.id} keyed search reports one result`);
      const fetch = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'fetch' }));
      assertHealthOk(fetch, provider.id, 1, `${provider.id} keyed fetch`);
      assert.equal(fetch.json?.statusCode, 200, `${provider.id} keyed fetch reports status 200`);
      assert.deepEqual(
        transport.calls.map((call) => new URL(call.url).pathname),
        [provider.searchPath, provider.fetchPath],
        `${provider.id} keyed search and fetch call business endpoints directly`,
      );
      assert.equal(preflightCallsOf(transport.calls).length, 0, `${provider.id} keyed search and fetch send no preflight request`);
    }
    {
      const reference = syntheticReference('PUBLIC');
      const { host } = mountForHealth(provider.id, reference, new Map());
      const transport = createTransport((url, init) => {
        const path = new URL(url).pathname;
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('authorization'), null, `${provider.id} public request must not send authorization`);
        assert.equal(headers.get('x-api-key'), null, `${provider.id} public request must not send an API key`);
        if (provider.id === 'tavily')
          assert.equal(headers.get('x-tavily-access-mode'), 'keyless', 'Tavily public request keeps keyless mode');
        if (path === provider.publicSearchPath) return jsonResponse(successPayload(provider.id, 1));
        if (path === provider.publicFetchPath) {
          return jsonResponse(
            fetchSuccessPayload(provider.id, probePageUrl, 'Synthetic public page body long enough for extraction. '.repeat(4)),
          );
        }
        throw new Error(`${provider.id} public request used unexpected endpoint ${path}`);
      });
      const search = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
      assert.equal(search.status, 200, `${provider.id} public search health status`);
      assert.ok(search.json !== undefined, `${provider.id} public search health JSON`);
      assert.equal(search.json.ok, true, `${provider.id} public search succeeds`);
      assert.equal(search.json.providerId, provider.id, `${provider.id} public search providerId`);
      assert.equal('keySlot' in search.json, false, `${provider.id} public search must not report a key slot`);
      assert.equal(search.json.count, 1, `${provider.id} public search reports one result`);
      const fetch = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'fetch' }));
      assert.equal(fetch.status, 200, `${provider.id} public fetch health status`);
      assert.ok(fetch.json !== undefined, `${provider.id} public fetch health JSON`);
      assert.equal(fetch.json.ok, true, `${provider.id} public fetch succeeds`);
      assert.equal('keySlot' in fetch.json, false, `${provider.id} public fetch must not report a key slot`);
      assert.equal(fetch.json.statusCode, 200, `${provider.id} public fetch reports status 200`);
      assert.deepEqual(
        transport.calls.map((call) => new URL(call.url).pathname),
        [provider.publicSearchPath, provider.publicFetchPath],
        `${provider.id} keyless search and fetch use the public endpoints`,
      );
    }
  }
});

invariant('C624', async () => {
  const markers = new Set<string>();
  const client = loadClientDefinition();
  assert.ok(client !== undefined, 'built client definition must be available');

  for (const provider of keyedProviders) {
    for (const status of [401, 403, 429]) {
      const reference = syntheticReference('ERR');
      const key = syntheticSecret(`ERR_KEY_${status}`, markers);
      const echoed = syntheticSecret(`ERR_ECHO_${status}`, markers);
      const { host } = mountForHealth(provider.id, reference, new Map([[reference, key]]));
      let businessRequests = 0;
      let businessPresented = false;
      const transport = createTransport((url, init) => {
        assert.equal(new URL(url).pathname, provider.searchPath, `${provider.id} ${status} search endpoint`);
        businessRequests += 1;
        businessPresented ||= credentialOf(provider.id, init) === key;
        return jsonResponse(
          { error: `upstream rejected ${echoed}`, message: echoed },
          status,
          status === 429 ? { 'retry-after': '1' } : {},
        );
      });
      const reply = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
      assert.equal(reply.status, 200, `${provider.id} ${status} health status`);
      assert.equal(reply.json?.ok, false, `${provider.id} ${status} health fails`);
      assert.equal(reply.json?.providerId, provider.id, `${provider.id} ${status} providerId`);
      assert.equal(
        reply.json?.code,
        status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR',
        `${provider.id} ${status} health error code`,
      );
      const human = humanizedOf(client, reply.json);
      assert.equal(human.key, status === 429 ? 'verifyReasonRateLimited' : 'verifyReasonAuth', `${provider.id} ${status} humanized reason`);
      assert.equal(human.status, String(status), `${provider.id} ${status} humanized HTTP status`);
      assert.equal(businessRequests, 1, `${provider.id} ${status} makes one business request`);
      assert.equal(businessPresented, true, `${provider.id} ${status} sends the configured credential`);
      assert.equal(preflightCallsOf(transport.calls).length, 0, `${provider.id} ${status} sends no preflight request`);
      assert.equal(transport.calls.length, 1, `${provider.id} ${status} sends only the business request`);
      assert.equal(reply.json?.keySlot, undefined, `${provider.id} ${status} failure must not claim keySlot`);
      assert.equal(
        containsMarker([reply.text, human.serialized], markers),
        false,
        `${provider.id} ${status} health error must not echo upstream body or credential`,
      );
    }
  }

  const walletCases: readonly { readonly label: string; readonly status: number; readonly body: Record<string, unknown> }[] = [
    { label: 'zero', status: 200, body: { available_balance: 0, currency: 'USD' } },
    { label: 'unknown', status: 200, body: { currency: 'USD' } },
    { label: 'failure', status: 429, body: { error: 'wallet unavailable' } },
  ];
  for (const entry of walletCases) {
    const reference = syntheticReference('WALLET');
    const key = syntheticSecret('WALLET_KEY', markers);
    const echoed = syntheticSecret('WALLET_ECHO', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    let businessRequests = 0;
    const transport = createTransport((url) => {
      if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ ...entry.body, note: echoed }, entry.status);
      businessRequests += 1;
      return jsonResponse(successPayload('tinyfish', 1));
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }));
    const json = assertHealthOk(reply, 'tinyfish', 1, `${entry.label} wallet`);
    assert.equal(json.count, 1, `${entry.label} wallet returns one business result`);
    assert.equal(businessRequests, 1, `${entry.label} wallet sends one business request`);
    assert.equal(preflightCallsOf(transport.calls).length, 0, `${entry.label} wallet is never probed`);
    assert.equal(transport.calls.length, 1, `${entry.label} wallet sends only the business request`);
    assert.equal(containsMarker([reply.text], markers), false, `${entry.label} wallet must not echo credential or wallet body`);
  }

  for (const provider of requiredKeyProviders) {
    const reference = syntheticReference('NOKEY');
    const { host } = mountForHealth(provider.id, reference, new Map());
    const transport = createTransport(() => {
      throw new Error('missing key must not call transport');
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
    assert.equal(reply.json?.ok, false, `${provider.id} missing-key health fails`);
    assert.equal(reply.json?.code, 'WEB_PROVIDER_UNAVAILABLE', `${provider.id} missing-key health stays unavailable`);
    assert.equal(reply.json?.keySlot, undefined, `${provider.id} missing-key health must not claim a slot`);
    assert.equal(transport.calls.length, 0, `${provider.id} missing-key health sends no request`);
    const direct = host.search.get(provider.id);
    assert.ok(direct !== undefined, `${provider.id} must register a search provider`);
    const search = direct.search?.bind(direct);
    assert.ok(search !== undefined, `${provider.id} search provider must expose search`);
    await withTransport(transport, () =>
      assert.rejects(() => search({ query: 'missing credential' }), { code: 'WEB_PROVIDER_CREDENTIAL_MISSING' }),
    );
    assert.equal(transport.calls.length, 0, `${provider.id} missing-key business call sends no request`);
  }

  for (const provider of keyedProviders) {
    const reference = syntheticReference('NONOFFICIAL');
    const key = syntheticSecret('NONOFFICIAL_KEY', markers);
    const settingsKey = settingsKeyForProvider(provider.id);
    const baseKey = settingKeyByPath.get(`${settingsKey}.baseURL`);
    assert.ok(baseKey !== undefined, `${provider.id} base URL setting must exist`);
    const { host } = mountForHealth(provider.id, reference, new Map([[reference, key]]), { [baseKey]: 'https://non-official.example' });
    const transport = createTransport(() => {
      throw new Error('non-official endpoint must not call transport');
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
    assert.equal(reply.status, 200, `${provider.id} non-official health status`);
    assert.equal(reply.json?.ok, false, `${provider.id} non-official endpoint is refused`);
    assert.equal(reply.json?.code, 'WEB_PROVIDER_UNAVAILABLE', `${provider.id} non-official endpoint stays unavailable`);
    assert.equal(reply.json?.keySlot, undefined, `${provider.id} non-official endpoint must not claim a slot`);
    assert.equal(transport.calls.length, 0, `${provider.id} non-official endpoint sends no request or credential`);
    const direct = host.search.get(provider.id);
    assert.ok(direct !== undefined, `${provider.id} non-official must still register search`);
    const search = direct.search?.bind(direct);
    assert.ok(search !== undefined, `${provider.id} non-official search must be callable`);
    const thrown = await withTransport(transport, async () => {
      try {
        await search({ query: 'non-official endpoint' });
        return undefined;
      } catch (error) {
        return error;
      }
    });
    assert.ok(thrown instanceof Error, `${provider.id} non-official direct search must reject`);
    assert.match(thrown.message, /official endpoint required/u, `${provider.id} non-official direct search explains the refusal`);
    assert.equal(transport.calls.length, 0, `${provider.id} non-official direct search sends no request or credential`);
  }

  for (const provider of keyedProviders) {
    const reference = syntheticReference('DISABLED');
    const key = syntheticSecret('DISABLED_KEY', markers);
    const settingsKey = settingsKeyForProvider(provider.id);
    const enabledKey = settingKeyByPath.get(`${settingsKey}.enabled`);
    assert.ok(enabledKey !== undefined, `${provider.id} enabled setting must exist`);
    const { host } = mountForHealth(provider.id, reference, new Map([[reference, key]]), { [enabledKey]: false });
    const transport = createTransport(() => {
      throw new Error('disabled provider must not call transport');
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: provider.id, capability: 'search' }));
    assert.equal(reply.json?.ok, false, `${provider.id} disabled health fails`);
    assert.equal(reply.json?.code, 'WEB_PROVIDER_UNAVAILABLE', `${provider.id} disabled stays unavailable`);
    assert.equal(reply.json?.keySlot, undefined, `${provider.id} disabled must not claim a slot`);
    assert.equal(transport.calls.length, 0, `${provider.id} disabled sends no request`);
  }

  {
    const reference = syntheticReference('FIRECRAWL');
    const echoed = syntheticSecret('FIRECRAWL_ECHO', markers);
    const { host } = mountForHealth('firecrawl', reference, new Map());
    const transport = createTransport(() =>
      jsonResponse({ success: false, error: `your IP address looks like a VPN or proxy; detail ${echoed}` }, 403),
    );
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: 'firecrawl', capability: 'search' }));
    const human = humanizedOf(client, reply.json);
    assert.equal(reply.json?.ok, false, 'Firecrawl anonymous 403 health fails');
    assert.equal(reply.json?.code, 'WEB_PROVIDER_ERROR', 'Firecrawl anonymous 403 stays provider error');
    assert.equal(human.key, 'verifyReasonAnonymousVpnProxyRejected', 'Firecrawl VPN or proxy classification is preserved');
    assert.equal(containsMarker([reply.text, human.serialized], markers), false, 'Firecrawl safe feedback must not echo upstream body');
    const call = transport.calls[0];
    assert.ok(call !== undefined, 'Firecrawl anonymous health sends one request');
    assert.equal(new URL(call.url).pathname, '/v2/search', 'Firecrawl anonymous search uses the public search endpoint');
    assert.equal(call.headers.authorization, undefined, 'Firecrawl anonymous request sends no credential');
    assert.equal(transport.calls.length, 1, 'Firecrawl anonymous health sends only the request');
  }

  {
    const reference = syntheticReference('CAUSE');
    const key = syntheticSecret('CAUSE_KEY', markers);
    const echoed = syntheticSecret('CAUSE_ECHO', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const transport = createTransport((url) => {
      if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ error: `wallet rejected ${echoed}`, message: echoed }, 429);
      return jsonResponse({ error: `upstream rejected ${echoed}`, message: echoed }, 429, { 'retry-after': '1' });
    });
    const direct = host.search.get('tinyfish');
    assert.ok(direct !== undefined, 'TinyFish must register direct search');
    const search = direct.search?.bind(direct);
    assert.ok(search !== undefined, 'TinyFish direct search must be callable');
    const thrown = await withTransport(transport, async () => {
      try {
        await search({ query: 'direct classification' });
        return undefined;
      } catch (error) {
        return error;
      }
    });
    assert.ok(thrown instanceof Error, 'TinyFish direct business call must reject');
    assert.equal(classifyFailure(thrown), 'quota', 'TinyFish 429 stays quota-classified');
    assert.equal(failureStatus(thrown), 429, 'TinyFish 429 keeps controlled HTTP status');
    const retryAfterMs = 'retryAfterMs' in thrown && typeof thrown.retryAfterMs === 'number' ? thrown.retryAfterMs : undefined;
    assert.equal(retryAfterMs, 1_000, 'TinyFish direct 429 keeps retryAfterMs');
    assert.equal(preflightCallsOf(transport.calls).length, 0, 'TinyFish direct search never probes the wallet');
    assert.equal(transport.calls.length, 1, 'TinyFish direct search sends only the business request');
    assert.equal(
      containsMarker(errorStrings(thrown), markers),
      false,
      'TinyFish direct 429 error and cause must not expose upstream body or credential',
    );
  }
});

invariant('C626', async () => {
  const markers = new Set<string>();
  const target = 'https://93.184.216.34/task43/article';

  for (const providerId of ['tinyfish', requiredCloud]) {
    for (const status of [401, 403, 429]) {
      const reference = syntheticReference('AUTO');
      const key = syntheticSecret(`AUTO_KEY_${status}`, markers);
      const echoed = syntheticSecret(`AUTO_ECHO_${status}`, markers);
      const { host } = mountForHealth(providerId, reference, new Map([[reference, key]]));
      const autoFetch = autoFetchOf(host);
      let presented = false;
      const transport = createTransport((url, init) => {
        if (providerId === 'tinyfish' && new URL(url).pathname === '/v1/wallet') {
          return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
        }
        presented ||= credentialOf(providerId, init) === key;
        return jsonResponse(
          { error: `upstream rejected ${echoed}`, message: echoed },
          status,
          status === 429 ? { 'retry-after': '1' } : {},
        );
      });
      const error = await withTransport(transport, () => rejected(() => autoFetch({ url: target })));
      assert.equal(error.code, 'WEB_PROVIDER_ERROR', `${providerId} ${status} auto fetch keeps actual failure code`);
      assert.match(error.message, new RegExp(`\\b${providerId}\\b`, 'u'), `${providerId} ${status} auto fetch keeps provider id`);
      assert.match(error.message, new RegExp(`HTTP ${status}`, 'u'), `${providerId} ${status} auto fetch keeps HTTP status`);
      assert.doesNotMatch(
        error.message,
        /no request was sent|WEB_PROVIDER_UNAVAILABLE/iu,
        `${providerId} ${status} must not claim no request`,
      );
      assert.equal(presented, true, `${providerId} ${status} auto fetch sends configured credential`);
      assert.equal(preflightCallsOf(transport.calls).length, 0, `${providerId} ${status} auto fetch sends no preflight request`);
      assert.equal(transport.calls.length, 1, `${providerId} ${status} auto fetch sends only the business request`);
      assert.equal(containsMarker(errorStrings(error), markers), false, `${providerId} ${status} auto fetch must not echo sensitive data`);
    }
  }

  {
    const reference = syntheticReference('HTTPFIRST');
    const key = syntheticSecret('HTTPFIRST_KEY', markers);
    const httpEnabledKey = settingKeyByPath.get('http.enabled');
    assert.ok(httpEnabledKey !== undefined, 'HTTP enabled setting must exist');
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]), {
      [httpEnabledKey]: true,
      fetchOrder: ['http', 'tinyfish'],
      cleanFetchOrder: ['http', 'tinyfish'],
    });
    const autoFetch = autoFetchOf(host);
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === '93.184.216.34')
        return new Response('ordinary direct failure', { status: 503, headers: { 'content-type': 'text/plain' } });
      if (parsed.pathname === '/v1/wallet') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      return jsonResponse({ error: 'upstream rejected' }, 403);
    });
    const error = await withTransport(transport, () => rejected(() => autoFetch({ url: target })));
    assert.equal(error.code, 'WEB_PROVIDER_ERROR', 'HTTP-first cloud rejection keeps actual failure code');
    assert.match(error.message, /tinyfish.*HTTP 403/u, 'HTTP-first cloud rejection keeps provider id and status');
    assert.doesNotMatch(error.message, /no request was sent/iu, 'HTTP-first cloud rejection must not claim no request');
    assert.deepEqual(
      transport.calls.map((call) => new URL(call.url).hostname),
      ['93.184.216.34', 'api.fetch.tinyfish.ai'],
      'HTTP-first path starts with direct HTTP and falls back to TinyFish without a wallet preflight',
    );
    assert.equal(preflightCallsOf(transport.calls).length, 0, 'HTTP-first path sends no preflight request');
    const pageCall = transport.calls[1];
    assert.equal(
      pageCall === undefined ? null : presentedCredentialOf('tinyfish', pageCall),
      key,
      'TinyFish fallback sends the configured credential',
    );
  }

  {
    const reference = syntheticReference('AUTOSEARCH');
    const key = syntheticSecret('AUTOSEARCH_KEY', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const autoSearch = autoSearchOf(host);
    let presented = false;
    const transport = createTransport((url, init) => {
      if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      presented ||= credentialOf('tinyfish', init) === key;
      return jsonResponse({ error: 'upstream rejected' }, 401);
    });
    const error = await withTransport(transport, () => rejected(() => autoSearch({ query: 'task43 cross boundary' })));
    assert.equal(error.code, 'WEB_PROVIDER_ERROR', 'auto search keeps called-rejection failure code');
    assert.match(error.message, /tinyfish.*HTTP 401/u, 'auto search keeps provider id and status');
    assert.doesNotMatch(error.message, /WEB_PROVIDER_UNAVAILABLE|no request was sent/iu, 'auto search must not claim unavailable');
    assert.equal(presented, true, 'auto search sends the configured TinyFish key');
    assert.equal(preflightCallsOf(transport.calls).length, 0, 'auto search never probes the wallet');
    assert.equal(transport.calls.length, 1, 'auto search sends only the business request');
  }

  {
    const reference = syntheticReference('MISSING');
    const { host } = mountForHealth('tinyfish', reference, new Map());
    const autoFetch = autoFetchOf(host);
    const transport = createTransport(() => {
      throw new Error('missing key must not call transport');
    });
    const error = await withTransport(transport, () => rejected(() => autoFetch({ url: target })));
    assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', 'missing key stays unavailable');
    assert.equal(
      error.message,
      'No ready cloud fetch providers; no page was sent for cloud extraction',
      'missing key uses precise no-page wording',
    );
    assert.equal(transport.calls.length, 0, 'missing key sends no request');
  }

  for (const wallet of [
    { label: 'zero', body: { available_balance: 0, currency: 'USD' } },
    { label: 'unknown', body: { currency: 'USD' } },
  ]) {
    const reference = syntheticReference('WALLETZERO');
    const key = syntheticSecret('WALLETZERO_KEY', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    let pageRequests = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/v1/wallet') return jsonResponse(wallet.body);
      if (parsed.hostname === 'api.fetch.tinyfish.ai' && parsed.pathname === '/') {
        pageRequests += 1;
        return jsonResponse(
          fetchSuccessPayload('tinyfish', target, `# Task 43 wallet page\n\n${'Synthetic public page body. '.repeat(12)}`),
        );
      }
      throw new Error(`unexpected ${wallet.label} wallet request`);
    });
    const result = await withTransport(transport, () => autoFetch({ url: target }));
    assert.equal(result.statusCode, 200, `${wallet.label} wallet does not block cloud fetch`);
    assert.equal(result.url, target, `${wallet.label} wallet keeps the fetched source URL`);
    assert.match(result.body.content, /Task 43 wallet page/u, `${wallet.label} wallet returns the TinyFish page`);
    assert.equal(preflightCallsOf(transport.calls).length, 0, `${wallet.label} wallet is never probed`);
    assert.equal(pageRequests, 1, `${wallet.label} wallet sends one TinyFish page request`);
    assert.equal(transport.calls.length, 1, `${wallet.label} wallet sends only the business request`);
  }

  {
    const reference = syntheticReference('SIGNED');
    const key = syntheticSecret('SIGNED_KEY', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    const transport = createTransport(() => {
      throw new Error('signed URL must not call transport');
    });
    const error = await withTransport(transport, () => rejected(() => autoFetch({ url: `${target}?signature=` })));
    assert.equal(error.code, 'WEB_BLOCKED_URL', 'signed URL keeps safety code');
    assert.equal(error.message, 'Cloud fetch blocked: URL contains credentials or a signature', 'signed URL keeps safe message');
    assert.equal(transport.calls.length, 0, 'signed URL sends no cloud or preflight request');
  }

  {
    const reference = syntheticReference('FREEFAST');
    const key = syntheticSecret('FREEFAST_KEY', markers);
    const anysearchEnabledKey = settingKeyByPath.get('anysearch.enabled');
    assert.ok(anysearchEnabledKey !== undefined, 'AnySearch enabled setting must exist');
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]), {
      [anysearchEnabledKey]: true,
      fetchOrder: ['tinyfish', 'anysearch'],
      cleanFetchOrder: ['tinyfish', 'anysearch'],
    });
    const autoFetch = autoFetchOf(host);
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/v1/wallet') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      if (parsed.hostname === 'api.fetch.tinyfish.ai') return jsonResponse({ error: 'upstream rejected' }, 401);
      return jsonResponse({
        code: 0,
        data: {
          url: target,
          title: 'Task 43 fallback',
          content: 'SYNTHETIC_TASK43_FALLBACK. Public page body long enough for cloud extraction.',
        },
      });
    });
    const result = await withTransport(transport, () => autoFetch({ url: target }));
    assert.equal(result.statusCode, 200, 'called rejection does not consume the next free fast fallback');
    assert.equal(result.url, target, 'called rejection keeps the fetched source URL');
    assert.match(result.body.content, /SYNTHETIC_TASK43_FALLBACK/u, 'called rejection falls back to the AnySearch page');
    assert.equal(preflightCallsOf(transport.calls).length, 0, 'TinyFish fallback never probes the wallet');
    assert.deepEqual(
      transport.calls.map((call) => new URL(call.url).hostname),
      ['api.fetch.tinyfish.ai', 'api.anysearch.com'],
      'called rejection falls back directly from TinyFish to the free provider',
    );
    const tinyfishCall = transport.calls[0];
    assert.equal(
      tinyfishCall === undefined ? null : presentedCredentialOf('tinyfish', tinyfishCall),
      key,
      'TinyFish page request sends the configured credential',
    );
    const anysearchCall = transport.calls[1];
    assert.equal(anysearchCall?.headers.authorization, undefined, 'AnySearch public fallback stays anonymous');
  }

  const tinyfishResult = 'https://tinyfish.example/fast-direct';
  const anysearchResult = 'https://anysearch.example/fast-fallback';
  const keenableResult = 'https://keenable.example/fast-fallback';
  type FastSearchCase = 'missing-key' | 'zero-wallet' | 'unknown-wallet' | 'cap-zero' | 'cap-one-allowed' | 'cap-one-limit';
  let fastSearchCase: FastSearchCase = 'missing-key';
  const transport = createTransport((url) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'agent.tinyfish.ai' && parsed.pathname === '/v1/wallet') {
      if (fastSearchCase === 'zero-wallet') return jsonResponse({ available_balance: 0, currency: 'USD' });
      if (fastSearchCase === 'unknown-wallet') return jsonResponse({ currency: 'USD' });
      return jsonResponse({ available_balance: 12, currency: 'USD' });
    }
    if (parsed.hostname === 'api.search.tinyfish.ai') {
      if (fastSearchCase === 'zero-wallet' || fastSearchCase === 'unknown-wallet') {
        return jsonResponse({
          results: [{ title: 'TinyFish direct result', url: tinyfishResult, snippet: 'synthetic tinyfish result' }],
        });
      }
      return jsonResponse({ error: 'synthetic upstream rejection' }, 401);
    }
    if (parsed.hostname === 'api.anysearch.com') {
      if (fastSearchCase === 'cap-one-limit') return jsonResponse({ error: 'synthetic upstream server failure' }, 500);
      return jsonResponse({
        code: 0,
        data: {
          results: [{ title: 'Fast fallback result', url: anysearchResult, snippet: 'synthetic fast search result' }],
        },
      });
    }
    if (parsed.hostname === 'api.keenable.ai' && fastSearchCase === 'cap-one-limit') {
      return jsonResponse({
        results: [{ title: 'Fast fallback result', url: keenableResult, snippet: 'synthetic fast search result' }],
      });
    }
    throw new Error(`fast fallback transport received an unexpected request for ${fastSearchCase}: ${parsed.hostname}${parsed.pathname}`);
  });

  const fastSearchHost = (reference: string, cap: number, fallbacks: readonly string[], key?: string) => {
    const configured = providerConfig('tinyfish', reference);
    for (const id of fallbacks) {
      const enabledKey = settingKeyByPath.get(`${id}.enabled`);
      assert.ok(enabledKey !== undefined, `${id} fast search enabled setting must exist`);
      configured[enabledKey] = true;
    }
    configured.fastMaxFallbacks = cap;
    configured.defaultSearchOrder = ['tinyfish', ...fallbacks];
    configured.chineseSearchOrder = ['tinyfish', ...fallbacks];
    return autoSearchOf(
      mountPlugin({
        config: configured,
        credentials: { resolve: async (name) => (name === reference && key !== undefined ? { value: key } : undefined) },
      }),
    );
  };

  const runFastSearch = async (name: FastSearchCase, autoSearch: ReturnType<typeof autoSearchOf>, query: string) => {
    fastSearchCase = name;
    const start = transport.calls.length;
    const observedCalls = () => transport.calls.slice(start).map((call) => new URL(call.url).hostname);
    try {
      const result = await autoSearch({ query });
      return { result: 'success', sources: result.sources.map((source) => source.url), calls: observedCalls() };
    } catch (error) {
      if (error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('WEB_')) {
        return { result: error.code, sources: [], calls: observedCalls() };
      }
      throw error;
    }
  };

  const fastCases: readonly {
    readonly name: FastSearchCase;
    readonly cap: number;
    readonly fallbacks: readonly string[];
    readonly key: boolean;
    readonly query: string;
    readonly expected: { readonly result: string; readonly sources: readonly string[]; readonly calls: readonly string[] };
  }[] = [
    {
      name: 'missing-key',
      cap: 0,
      fallbacks: ['anysearch'],
      key: false,
      query: 'fast fallback missing key',
      expected: { result: 'success', sources: [anysearchResult], calls: ['api.anysearch.com'] },
    },
    {
      name: 'zero-wallet',
      cap: 0,
      fallbacks: ['anysearch'],
      key: true,
      query: 'fast fallback zero wallet',
      expected: { result: 'success', sources: [tinyfishResult], calls: ['api.search.tinyfish.ai'] },
    },
    {
      name: 'unknown-wallet',
      cap: 0,
      fallbacks: ['anysearch'],
      key: true,
      query: 'fast fallback unknown wallet',
      expected: { result: 'success', sources: [tinyfishResult], calls: ['api.search.tinyfish.ai'] },
    },
    {
      name: 'cap-zero',
      cap: 0,
      fallbacks: ['anysearch'],
      key: true,
      query: 'fast fallback cap zero',
      expected: { result: 'WEB_PROVIDER_ERROR', sources: [], calls: ['api.search.tinyfish.ai'] },
    },
    {
      name: 'cap-one-allowed',
      cap: 1,
      fallbacks: ['anysearch'],
      key: true,
      query: 'fast fallback cap one allowed',
      expected: { result: 'success', sources: [anysearchResult], calls: ['api.search.tinyfish.ai', 'api.anysearch.com'] },
    },
    {
      name: 'cap-one-limit',
      cap: 1,
      fallbacks: ['anysearch', 'keenable'],
      key: true,
      query: 'fast fallback cap one limit',
      expected: { result: 'WEB_PROVIDER_ERROR', sources: [], calls: ['api.search.tinyfish.ai', 'api.anysearch.com'] },
    },
  ];
  await withTransport(transport, async () => {
    for (const entry of fastCases) {
      const key = entry.key ? syntheticSecret(`FAST_SEARCH_${entry.name}`, markers) : undefined;
      const label = `FAST_SEARCH_${entry.name.toUpperCase().replaceAll('-', '_')}`;
      const autoSearch = fastSearchHost(syntheticReference(label), entry.cap, entry.fallbacks, key);
      const observed = await runFastSearch(entry.name, autoSearch, entry.query);
      assert.deepEqual(observed, entry.expected, `fast search ${entry.name} must match independent call counts, order and sources`);
    }
  });
});

invariant('C628', async () => {
  const target = 'https://93.184.216.34/task45/article';
  const pageText = `# Task 45 recovery\n\n${'Synthetic public page body. '.repeat(12)}`;
  const tinyfishSuccess = () => jsonResponse(fetchSuccessPayload('tinyfish', target, pageText));
  const mountTinyfish = (reference: string, keys: ReadonlyMap<string, string>, overrides: Record<string, unknown> = {}) =>
    mountForHealth('tinyfish', reference, keys, { breakerFailureThreshold: 3, breakerCooldownMs: 300_000, ...overrides }).host;

  {
    const reference = syntheticReference('COOL');
    const key = syntheticSecret('COOL_KEY', new Set());
    let rejectPage = true;
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai' && parsed.pathname === '/v1/wallet') {
        return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      }
      if (parsed.hostname === 'api.fetch.tinyfish.ai' && parsed.pathname === '/') {
        pageCalls += 1;
        return rejectPage ? jsonResponse({ error: 'upstream rejected' }, 401) : tinyfishSuccess();
      }
      throw new Error('unexpected C628 cooling request');
    });
    const originalNow = Date.now;
    let now = 1_000_000_000;
    Date.now = () => now;
    try {
      const host = mountTinyfish(reference, new Map([[reference, key]]));
      const autoFetch = autoFetchOf(host);
      await withTransport(transport, async () => {
        for (let round = 1; round <= 3; round += 1) {
          const error = await rejected(() => autoFetch({ url: target }));
          assert.equal(error.code, 'WEB_PROVIDER_ERROR', `C628 failure ${round} keeps actual error code`);
          assert.equal(pageCalls, round, `C628 failure ${round} sends one business request`);
          assert.equal(transport.calls.length, round, `C628 failure ${round} sends only business requests`);
          assert.equal(preflightCallsOf(transport.calls).length, 0, `C628 failure ${round} sends no preflight request`);
        }
        const stopped = await rejected(() => autoFetch({ url: target }));
        assert.equal(stopped.code, 'WEB_PROVIDER_UNAVAILABLE', 'C628 fourth round is cooled before transport');
        assert.equal(
          stopped.message,
          'No ready cloud fetch providers; no page was sent for cloud extraction',
          'C628 cooled provider uses precise no-page message',
        );
        assert.equal(pageCalls, 3, 'C628 fourth round sends no business request');
        now += 300_001;
        rejectPage = false;
        const recovered = await autoFetch({ url: target });
        assert.equal(recovered.statusCode, 200, 'C628 provider recovers after cooldown');
        assert.equal(pageCalls, 4, 'C628 recovery sends one business request');
        assert.equal(transport.calls.length, 4, 'C628 recovery sends only business requests');
        assert.equal(preflightCallsOf(transport.calls).length, 0, 'C628 recovery sends no preflight request');
      });
    } finally {
      Date.now = originalNow;
    }
  }

  {
    const reference = syntheticReference('MISSING');
    const keys = new Map<string, string>();
    const key = syntheticSecret('MISSING_KEY', new Set());
    const host = mountTinyfish(reference, keys);
    const autoFetch = autoFetchOf(host);
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      if (parsed.hostname === 'api.fetch.tinyfish.ai') {
        pageCalls += 1;
        return tinyfishSuccess();
      }
      throw new Error('unexpected C628 missing-key request');
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const error = await rejected(() => autoFetch({ url: target }));
        assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', `C628 missing key ${round} stays unavailable`);
      }
      assert.equal(pageCalls, 0, 'C628 missing key sends no page request');
      assert.equal(transport.calls.length, 0, 'C628 missing key sends no request');
      keys.set(reference, key);
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 key addition is not blocked by prior missing-key skips');
      assert.equal(pageCalls, 1, 'C628 added key sends one page request');
      assert.equal(transport.calls.length, 1, 'C628 added key sends only the page request');
      assert.equal(preflightCallsOf(transport.calls).length, 0, 'C628 added key sends no preflight request');
    });
  }

  {
    const reference = syntheticReference('ZERO');
    const key = syntheticSecret('ZERO_KEY', new Set());
    const host = mountTinyfish(reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 0, currency: 'USD' });
      if (parsed.hostname === 'api.fetch.tinyfish.ai') {
        pageCalls += 1;
        return tinyfishSuccess();
      }
      throw new Error('unexpected C628 zero-balance request');
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const result = await autoFetch({ url: target });
        assert.equal(result.statusCode, 200, `C628 zero balance round ${round} still fetches`);
        assert.equal(result.url, target, `C628 zero balance round ${round} keeps the fetched source URL`);
        assert.equal(pageCalls, round, `C628 zero balance round ${round} sends one page request`);
        assert.equal(transport.calls.length, round, `C628 zero balance round ${round} sends only the page request`);
        assert.equal(preflightCallsOf(transport.calls).length, 0, `C628 zero balance round ${round} sends no preflight request`);
      }
    });
  }

  {
    const reference = syntheticReference('SIGNED');
    const key = syntheticSecret('SIGNED_KEY', new Set());
    const host = mountTinyfish(reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      return tinyfishSuccess();
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const error = await rejected(() => autoFetch({ url: `${target}?signature=task45` }));
        assert.equal(error.code, 'WEB_BLOCKED_URL', `C628 signed skip ${round} stays blocked`);
      }
      assert.equal(transport.calls.length, 0, 'C628 signed skips leave the process');
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 normal request succeeds after signed skips');
      assert.equal(recovered.url, target, 'C628 normal request keeps the fetched source URL');
      assert.equal(transport.calls.length, 1, 'C628 normal request sends only the page request');
      assert.equal(preflightCallsOf(transport.calls).length, 0, 'C628 normal request sends no preflight request');
    });
  }

  {
    const reference = syntheticReference('TARGET');
    const key = syntheticSecret('TARGET_KEY', new Set());
    const httpEnabledKey = settingKeyByPath.get('http.enabled');
    assert.ok(httpEnabledKey !== undefined, 'C628 HTTP enabled setting must exist');
    const host = mountTinyfish(reference, new Map([[reference, key]]), {
      [httpEnabledKey]: true,
      fetchOrder: ['http', 'tinyfish'],
      cleanFetchOrder: ['http', 'tinyfish'],
    });
    const autoFetch = autoFetchOf(host);
    let allowed = false;
    let directCalls = 0;
    let cloudCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === '93.184.216.34') {
        directCalls += 1;
        return allowed
          ? new Response('Synthetic target page response long enough for direct HTTP extraction.', {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            })
          : new Response('forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
      cloudCalls += 1;
      throw new Error('target restriction must not call cloud');
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const error = await rejected(() => autoFetch({ url: target }));
        assert.equal(error.code, 'WEB_BLOCKED_URL', `C628 target restriction ${round} stays blocked`);
      }
      assert.equal(directCalls, 3, 'C628 target restriction sends three direct requests');
      assert.equal(cloudCalls, 0, 'C628 target restriction never falls back to cloud');
      allowed = true;
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 target page succeeds after three target restrictions');
      assert.equal(directCalls, 4, 'C628 target page sends a fourth direct request');
      assert.equal(cloudCalls, 0, 'C628 target page recovery stays on direct HTTP');
    });
  }

  {
    const reference = syntheticReference('EXHAUST');
    const key = syntheticSecret('EXHAUST_KEY', new Set());
    let exhausted = true;
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      if (parsed.hostname === 'api.fetch.tinyfish.ai') {
        pageCalls += 1;
        return exhausted ? jsonResponse({ error: 'payment required' }, 402) : tinyfishSuccess();
      }
      throw new Error('unexpected C628 payment-required request');
    });
    const originalNow = Date.now;
    let now = 2_000_000_000;
    Date.now = () => now;
    try {
      const host = mountTinyfish(reference, new Map([[reference, key]]));
      const autoFetch = autoFetchOf(host);
      await withTransport(transport, async () => {
        const first = await rejected(() => autoFetch({ url: target }));
        assert.equal(first.code, 'WEB_PROVIDER_ERROR', 'C628 402 stays a provider failure');
        assert.equal(pageCalls, 1, 'C628 402 sends one page request');
        assert.equal(transport.calls.length, 1, 'C628 402 sends only the page request');
        assert.equal(preflightCallsOf(transport.calls).length, 0, 'C628 402 sends no preflight request');
        const stopped = await rejected(() => autoFetch({ url: target }));
        assert.equal(stopped.code, 'WEB_PROVIDER_UNAVAILABLE', 'C628 402 immediately exhausts the provider');
        assert.equal(pageCalls, 1, 'C628 exhausted provider sends no second page request');
        now += 290_000;
        const stillStopped = await rejected(() => autoFetch({ url: target }));
        assert.equal(stillStopped.code, 'WEB_PROVIDER_UNAVAILABLE', 'C628 402 cooldown holds before five minutes');
        assert.equal(pageCalls, 1, 'C628 402 cooldown hold sends no page request');
        now += 10_001;
        exhausted = false;
        const recovered = await autoFetch({ url: target });
        assert.equal(recovered.statusCode, 200, 'C628 402 provider recovers after cooldown');
        assert.equal(pageCalls, 2, 'C628 402 recovery sends one page request');
        assert.equal(transport.calls.length, 2, 'C628 402 recovery sends only business requests');
        assert.equal(preflightCallsOf(transport.calls).length, 0, 'C628 402 recovery sends no preflight request');
      });
    } finally {
      Date.now = originalNow;
    }
  }

  {
    const reference = syntheticReference('ROTATE');
    const primary = syntheticSecret('ROTATE_PRIMARY', new Set());
    const backup = syntheticSecret('ROTATE_BACKUP', new Set());
    const host = mountTinyfish(
      reference,
      new Map([
        [reference, primary],
        [`${reference}_2`, backup],
      ]),
    );
    const autoFetch = autoFetchOf(host);
    let phase = 1;
    let primaryBusiness = 0;
    let backupBusiness = 0;
    const transport = createTransport((url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
      if (parsed.hostname !== 'api.fetch.tinyfish.ai') throw new Error('unexpected C628 rotation request');
      const presented = credentialOf('tinyfish', init);
      if (phase === 1) {
        if (presented === primary) {
          primaryBusiness += 1;
          return jsonResponse({ error: 'primary rejected' }, 401);
        }
        if (presented === backup) {
          backupBusiness += 1;
          return tinyfishSuccess();
        }
      }
      if (phase === 2) {
        if (presented === primary) primaryBusiness += 1;
        if (presented === backup) backupBusiness += 1;
        return jsonResponse({ error: 'both keys rejected' }, 401);
      }
      if (presented === primary) {
        primaryBusiness += 1;
        return tinyfishSuccess();
      }
      throw new Error('C628 rotation presented an unexpected credential');
    });
    await withTransport(transport, async () => {
      const rotated = await autoFetch({ url: target });
      assert.equal(rotated.statusCode, 200, 'C628 primary 401 rotates to a successful backup');
      assert.equal(primaryBusiness, 1, 'C628 rotation tries primary once');
      assert.equal(backupBusiness, 1, 'C628 rotation succeeds on backup');
      phase = 2;
      for (let round = 1; round <= 2; round += 1) {
        const failed = await rejected(() => autoFetch({ url: target }));
        assert.equal(failed.code, 'WEB_PROVIDER_ERROR', `C628 rotation failure ${round} records a real failure`);
      }
      phase = 3;
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 rotation success is not counted as a provider failure');
      assert.equal(primaryBusiness, 3, 'C628 primary is attempted again after two real provider failures');
      assert.equal(backupBusiness, 3, 'C628 rotation adds no unexpected backup attempts');
      assert.equal(preflightCallsOf(transport.calls).length, 0, 'C628 rotation sends no preflight request');
    });
  }
});

invariant('C634', async () => {
  const markers = new Set<string>();
  const originalNow = Date.now;
  let now = 2_100_000_000;
  Date.now = () => now;
  const health = (host: ReturnType<typeof mountForHealth>['host'], providerId: string) => {
    now += 1001;
    return invokeHealth(host, { providerId, capability: 'search' });
  };
  try {
    for (const provider of keyedProviders.filter((entry) => entry.id !== requiredCloud)) {
      for (const status of [402, 429]) {
        now = 2_100_000_000;
        const reference = syntheticReference('PAUSE');
        const primary = syntheticSecret('PAUSE_PRIMARY', markers);
        const backup = syntheticSecret('PAUSE_BACKUP', markers);
        const echoed = syntheticSecret('PAUSE_ECHO', markers);
        const { host } = mountForHealth(
          provider.id,
          reference,
          new Map([
            [reference, primary],
            [`${reference}_2`, backup],
          ]),
        );
        let primaryBusiness = 0;
        let backupBusiness = 0;
        let recovered = false;
        const transport = createTransport((url, init) => {
          assert.equal(new URL(url).pathname, provider.searchPath, `${provider.id} ${status} search endpoint`);
          const presented = credentialOf(provider.id, init);
          if (presented === primary) primaryBusiness += 1;
          else if (presented === backup) backupBusiness += 1;
          else throw new Error(`${provider.id} ${status} presented an unexpected credential`);
          if (!recovered) {
            return jsonResponse(
              { error: `upstream rejected ${echoed}`, message: echoed },
              status,
              status === 429 ? { 'retry-after': '1' } : {},
            );
          }
          return jsonResponse(successPayload(provider.id, 1));
        });
        await withTransport(transport, async () => {
          const pausedCode = provider.id === 'tinyfish' ? 'WEB_PROVIDER_UNAVAILABLE' : 'WEB_RATE_LIMITED';
          const failed = await health(host, provider.id);
          const failedAt = now;
          assertHttpFailure(
            failed,
            provider.id,
            status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR',
            status,
            `${provider.id} ${status}`,
          );
          assert.equal(primaryBusiness, 1, `${provider.id} ${status} tries primary once`);
          assert.equal(backupBusiness, 0, `${provider.id} ${status} does not rotate to backup`);
          assert.equal(transport.calls.length, 1, `${provider.id} ${status} sends only the primary business request`);
          assert.equal(preflightCallsOf(transport.calls).length, 0, `${provider.id} ${status} sends no preflight request`);
          const paused = await health(host, provider.id);
          assertHealthMessage(paused, provider.id, pausedCode, expectedPausedMessage, `${provider.id} ${status} paused`);
          assert.equal(transport.calls.length, 1, `${provider.id} ${status} pause sends no request`);
          if (provider.supportsFetch) {
            const pausedFetch = await invokeHealth(host, { providerId: provider.id, capability: 'fetch' });
            assertHealthMessage(pausedFetch, provider.id, pausedCode, expectedPausedMessage, `${provider.id} ${status} paused fetch`);
            assert.equal(transport.calls.length, 1, `${provider.id} ${status} pause blocks fetch too`);
          }
          now = failedAt + 290_000;
          const stillPaused = await health(host, provider.id);
          assertHealthMessage(
            stillPaused,
            provider.id,
            pausedCode,
            expectedPausedMessage,
            `${provider.id} ${status} holds before five minutes`,
          );
          assert.equal(transport.calls.length, 1, `${provider.id} ${status} holds without requests`);
          assert.equal(backupBusiness, 0, `${provider.id} ${status} hold does not try backup`);
          recovered = true;
          now = failedAt + 299_000;
          const reply = await health(host, provider.id);
          const recoverySlot = status === 402 ? 2 : 1;
          const recoveryPrimary = status === 402 ? 1 : 2;
          const recoveryBackup = status === 402 ? 1 : 0;
          assertHealthOk(reply, provider.id, recoverySlot, `${provider.id} ${status} recovery`);
          assert.equal(reply.json?.count, 1, `${provider.id} ${status} recovery returns one result`);
          assert.equal(primaryBusiness, recoveryPrimary, `${provider.id} ${status} recovery keeps the primary attempt count`);
          assert.equal(backupBusiness, recoveryBackup, `${provider.id} ${status} recovery uses the expected physical slot`);
          assert.equal(transport.calls.length, 2, `${provider.id} ${status} recovery sends only the business request`);
          assert.equal(
            containsMarker([failed.text, paused.text, stillPaused.text, reply.text], markers),
            false,
            `${provider.id} ${status} must not echo upstream body or credentials`,
          );
        });
      }
    }
  } finally {
    Date.now = originalNow;
  }
});

invariant('C635', async () => {
  const markers = new Set<string>();
  const originalNow = Date.now;
  let now = 2_500_000_000;
  Date.now = () => now;
  const health = (host: ReturnType<typeof mountForHealth>['host'], providerId: string) => {
    now += 1001;
    return invokeHealth(host, { providerId, capability: 'search' });
  };
  try {
    const walletCases: readonly { readonly label: string; readonly status: number; readonly wallet: Record<string, unknown> }[] = [
      { label: 'zero', status: 200, wallet: { available_balance: 0, currency: 'USD' } },
      { label: 'missing', status: 200, wallet: { currency: 'USD' } },
      { label: 'failure', status: 429, wallet: { error: 'wallet unavailable' } },
    ];
    for (const entry of walletCases) {
      const reference = syntheticReference('TINY_WALLET');
      const key = syntheticSecret(`TINY_WALLET_${entry.label}`, markers);
      const echoed = syntheticSecret(`TINY_WALLET_ECHO_${entry.label}`, markers);
      const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
      let businessCalls = 0;
      const transport = createTransport((url) => {
        if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ ...entry.wallet, note: echoed }, entry.status);
        businessCalls += 1;
        return jsonResponse(successPayload('tinyfish', 1));
      });
      await withTransport(transport, async () => {
        const first = await health(host, 'tinyfish');
        const second = await health(host, 'tinyfish');
        const replies: readonly { readonly label: string; readonly reply: HealthReply }[] = [
          { label: 'first', reply: first },
          { label: 'second', reply: second },
        ];
        for (const { label, reply } of replies) {
          const json = assertHealthOk(reply, 'tinyfish', 1, `TinyFish ${entry.label} wallet ${label}`);
          assert.equal(json.count, 1, `TinyFish ${entry.label} wallet ${label} returns one result`);
        }
        assert.equal(businessCalls, 2, `TinyFish ${entry.label} wallet sends one business request per click`);
        assert.equal(preflightCallsOf(transport.calls).length, 0, `TinyFish ${entry.label} wallet is never probed`);
        assert.equal(transport.calls.length, 2, `TinyFish ${entry.label} wallet sends only business requests`);
        assert.equal(
          containsMarker([first.text, second.text], markers),
          false,
          `TinyFish ${entry.label} wallet must not echo upstream or credentials`,
        );
      });
    }

    {
      now = 2_600_000_000;
      const reference = syntheticReference('TINY_SEQ');
      const key = syntheticSecret('TINY_SEQ_KEY', markers);
      const echoed = syntheticSecret('TINY_SEQ_ECHO', markers);
      const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
      const statuses: readonly number[] = [401, 403, 429, 200];
      let businessSeen = 0;
      const transport = createTransport((url, init) => {
        if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
        assert.equal(credentialOf('tinyfish', init), key, 'TinyFish sequence keeps the configured key');
        const status = statuses[businessSeen];
        assert.ok(status !== undefined, 'C635 scripted TinyFish status');
        businessSeen += 1;
        if (status === 200) return jsonResponse(successPayload('tinyfish', 1));
        return jsonResponse(
          { error: `upstream rejected ${echoed}`, message: echoed },
          status,
          status === 429 ? { 'retry-after': '1' } : {},
        );
      });
      await withTransport(transport, async () => {
        const first = await health(host, 'tinyfish');
        assertHttpFailure(first, 'tinyfish', 'WEB_PROVIDER_ERROR', 401, 'TinyFish sequence 401');
        assert.equal(businessSeen, 1, 'TinyFish 401 sends one business request');
        assert.equal(transport.calls.length, 1, 'TinyFish 401 sends only the business request');
        const second = await health(host, 'tinyfish');
        assertHttpFailure(second, 'tinyfish', 'WEB_PROVIDER_ERROR', 403, 'TinyFish sequence 403');
        assert.equal(businessSeen, 2, 'TinyFish 403 sends a second business request');
        assert.equal(transport.calls.length, 2, 'TinyFish 403 sends only business requests');
        const third = await health(host, 'tinyfish');
        assertHttpFailure(third, 'tinyfish', 'WEB_RATE_LIMITED', 429, 'TinyFish sequence 429');
        assert.equal(businessSeen, 3, 'TinyFish 429 sends a third business request');
        const failedAt = now;
        assert.equal(transport.calls.length, 3, 'TinyFish 429 sends only business requests');
        assert.equal(preflightCallsOf(transport.calls).length, 0, 'TinyFish sequence sends no preflight request');
        const pauseStart = transport.calls.length;
        const pausedFirst = await health(host, 'tinyfish');
        assertHealthMessage(
          pausedFirst,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedPausedMessage,
          'TinyFish shared block first click',
        );
        assert.equal(transport.calls.length, pauseStart, 'TinyFish shared block first click sends no request');
        const pausedSecond = await health(host, 'tinyfish');
        assertHealthMessage(
          pausedSecond,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedPausedMessage,
          'TinyFish shared block second click',
        );
        assert.equal(transport.calls.length, pauseStart, 'TinyFish shared block second click sends no request');
        now = failedAt + 290_000;
        const stillPaused = await health(host, 'tinyfish');
        assertHealthMessage(
          stillPaused,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedPausedMessage,
          'TinyFish shared block holds before five minutes',
        );
        assert.equal(transport.calls.length, pauseStart, 'TinyFish shared block before five minutes sends no request');
        now = failedAt + 299_000;
        const recovered = await health(host, 'tinyfish');
        const recoveredJson = assertHealthOk(recovered, 'tinyfish', 1, 'TinyFish recovery');
        assert.equal(recoveredJson.count, 1, 'TinyFish recovery returns one result');
        assert.equal(businessSeen, 4, 'TinyFish recovery sends the fourth business request');
        assert.equal(transport.calls.length, pauseStart + 1, 'TinyFish recovery sends only the business request');
        assert.equal(
          containsMarker(
            [first.text, second.text, third.text, pausedFirst.text, pausedSecond.text, stillPaused.text, recovered.text],
            markers,
          ),
          false,
          'TinyFish sequence must not echo upstream or credentials',
        );
      });
    }

    const walletModes: readonly { readonly label: string; readonly status: number; readonly body: Record<string, unknown> }[] = [
      { label: 'zero balance', status: 200, body: { available_balance: 0, currency: 'USD' } },
      { label: 'wallet failure', status: 429, body: { error: 'wallet unavailable' } },
    ];
    for (const mode of walletModes) {
      now = 2_700_000_000;
      const reference = syntheticReference('TINY_WALLET_MODE');
      const primary = syntheticSecret('PRIMARY', markers);
      const backup = syntheticSecret('BACKUP', markers);
      const echoed = syntheticSecret('ECHO', markers);
      const { host } = mountForHealth(
        'tinyfish',
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      let primaryBusiness = 0;
      let backupBusiness = 0;
      const transport = createTransport((url, init) => {
        if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ ...mode.body, note: echoed }, mode.status);
        const presented = credentialOf('tinyfish', init);
        if (presented === primary) {
          primaryBusiness += 1;
          return jsonResponse(successPayload('tinyfish', 1));
        }
        if (presented === backup) {
          backupBusiness += 1;
          return jsonResponse(successPayload('tinyfish', 1));
        }
        throw new Error('C635 unexpected business credential');
      });
      await withTransport(transport, async () => {
        const first = await health(host, 'tinyfish');
        const second = await health(host, 'tinyfish');
        const firstJson = assertHealthOk(first, 'tinyfish', 1, `C635 ${mode.label} first`);
        const secondJson = assertHealthOk(second, 'tinyfish', 1, `C635 ${mode.label} second`);
        assert.equal(firstJson.count, 1, `C635 ${mode.label} first returns one result`);
        assert.equal(secondJson.count, 1, `C635 ${mode.label} second returns one result`);
        assert.equal(primaryBusiness, 2, `C635 ${mode.label} sends both business requests to primary`);
        assert.equal(backupBusiness, 0, `C635 ${mode.label} does not rotate to backup`);
        assert.equal(preflightCallsOf(transport.calls).length, 0, `C635 ${mode.label} never probes the wallet`);
        assert.equal(transport.calls.length, 2, `C635 ${mode.label} sends only business requests`);
        assert.equal(containsMarker([first.text, second.text], markers), false, `C635 ${mode.label} must not echo upstream or credentials`);
      });
    }

    {
      now = 2_900_000_000;
      const reference = syntheticReference('TINY_SHARED');
      const primary = syntheticSecret('TINY_SHARED_PRIMARY', markers);
      const backup = syntheticSecret('TINY_SHARED_BACKUP', markers);
      const echoed = syntheticSecret('TINY_SHARED_ECHO', markers);
      const { host } = mountForHealth(
        'tinyfish',
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      let primaryBusiness = 0;
      let backupBusiness = 0;
      let recovered = false;
      const transport = createTransport((url, init) => {
        const key = credentialOf('tinyfish', init);
        if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ available_balance: 0, currency: 'USD' }, 429);
        if (key === primary) primaryBusiness += 1;
        else if (key === backup) backupBusiness += 1;
        else throw new Error('C635 unexpected shared business credential');
        if (!recovered) return jsonResponse({ error: `shared ${echoed}`, message: echoed }, 429, { 'retry-after': '1' });
        return jsonResponse(successPayload('tinyfish', 1));
      });
      await withTransport(transport, async () => {
        const failed = await health(host, 'tinyfish');
        assertHttpFailure(failed, 'tinyfish', 'WEB_RATE_LIMITED', 429, 'TinyFish shared primary 429');
        const failedAt = now;
        assert.equal(primaryBusiness, 1, 'TinyFish shared primary attempts business once');
        assert.equal(backupBusiness, 0, 'TinyFish shared 429 does not attempt backup business');
        assert.equal(preflightCallsOf(transport.calls).length, 0, 'TinyFish shared 429 never probes the wallet');
        assert.equal(transport.calls.length, 1, 'TinyFish shared 429 sends only the primary business request');
        const callsAfterFailure = transport.calls.length;
        const paused = await health(host, 'tinyfish');
        assertHealthMessage(
          paused,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedPausedMessage,
          'TinyFish shared block after primary 429',
        );
        assert.equal(transport.calls.length, callsAfterFailure, 'TinyFish shared block sends no request');
        now = failedAt + 290_000;
        const stillPaused = await health(host, 'tinyfish');
        assertHealthMessage(
          stillPaused,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedPausedMessage,
          'TinyFish shared block holds before five minutes',
        );
        assert.equal(transport.calls.length, callsAfterFailure, 'TinyFish shared block before five minutes sends no request');
        assert.equal(backupBusiness, 0, 'TinyFish shared block before five minutes does not try backup');
        recovered = true;
        now = failedAt + 299_000;
        const reply = await health(host, 'tinyfish');
        const replyJson = assertHealthOk(reply, 'tinyfish', 1, 'TinyFish shared recovery');
        assert.equal(replyJson.count, 1, 'TinyFish shared recovery returns one result');
        assert.equal(primaryBusiness, 2, 'TinyFish shared recovery attempts primary business once');
        assert.equal(backupBusiness, 0, 'TinyFish shared recovery does not attempt backup business');
        assert.equal(preflightCallsOf(transport.calls).length, 0, 'TinyFish shared recovery never probes the wallet');
        assert.equal(transport.calls.length, callsAfterFailure + 1, 'TinyFish shared recovery sends only one business request');
        assert.equal(
          containsMarker([failed.text, paused.text, stillPaused.text, reply.text], markers),
          false,
          'TinyFish shared sequence must not echo upstream or credentials',
        );
      });
    }
  } finally {
    Date.now = originalNow;
  }
});

await runChecks(asEntries(), { failure: 'full' });
