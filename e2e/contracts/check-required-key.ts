import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

import { PROVIDER_IDS, settingsKeyForProvider } from '../../src/catalog.ts';
import { classifyFailure, failureStatus } from '../../src/errors.ts';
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

const bearerOf = (init: RequestInit | undefined): string | null => {
  const value = new Headers(init?.headers).get('authorization');
  return value === null ? null : value.replace(/^Bearer\s+/iu, '');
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
  return {
    rows: Array.from({ length: count }, (_, index) => ({
      url: `https://cloud.example/${index + 1}`,
      title: `Cloud result ${index + 1}`,
      snippet: 'result snippet',
    })),
  };
};

const businessCallsOf = (providerId: string, calls: readonly TransportCall[]): TransportCall[] =>
  calls.filter((call) => {
    const path = new URL(call.url).pathname;
    if (providerId === 'tinyfish' && path === '/v1/wallet') return false;
    if ((providerId === 'zhihu' || providerId === 'zhihu-site') && path === '/api/v1/quota') return false;
    return true;
  });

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
    cloudFetchEnabled: true,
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

const mountForHealth = (providerId: string, reference: string, keys: ReadonlyMap<string, string>) => {
  const resolved: string[] = [];
  const host = mountPlugin({
    config: providerConfig(providerId, reference),
    credentials: {
      resolve: async (name) => {
        resolved.push(name);
        const value = keys.get(name);
        return value === undefined ? undefined : { value };
      },
    },
  });
  return { host, resolved };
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
const expectedZhihuQuotaUnconfirmedMessage =
  'DSH-Reach could not confirm available free quota for Zhihu. No search request was sent. Check your quota or try again later.';
const expectedTinyfishBalanceUnconfirmedMessage =
  'DSH-Reach could not confirm an available TinyFish balance. No search or fetch request was sent. Check your balance or try again later.';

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

function click(button: FixtureNode | undefined) {
  assert.ok(button?.props.onClick);
  assert.notEqual(button.props.disabled, true);
  button.props.onClick();
}

for (const id of services) {
  invariant(`required-key:save:${id}`, async () => {
    const field = `${id}Enabled`;
    const section = settingsSection({ [field]: false, cloudFetchEnabled: true });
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
    assert.match(textOf(rowOf(tree, id)), /Key to fill/u);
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
    assert.doesNotMatch(textOf(rowOf(off, id)), /Key to fill/u);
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
          cloudFetchEnabled: true,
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
  const singleTargets: readonly string[] = ['tinyfish', requiredCloud];
  const rotationTargets: readonly string[] = ['tinyfish', requiredCloud, 'zhihu', 'zhihu-site'];

  for (const providerId of singleTargets) {
    const reference = syntheticReference('SINGLE');
    const key = syntheticSecret('SINGLE_KEY', markers);
    const { host } = mountForHealth(providerId, reference, new Map([[reference, key]]));
    const transport = createTransport((url, init) => {
      const path = new URL(url).pathname;
      if (providerId === 'tinyfish' && path === '/v1/wallet') {
        return jsonResponse({ available_balance: 12, currency: 'USD' });
      }
      const presented = providerId === 'tinyfish' ? new Headers(init?.headers).get('x-api-key') : bearerOf(init);
      if (presented !== key) throw new Error('single-key probe presented a different credential');
      return jsonResponse(successPayload(providerId, 1));
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId, capability: 'search' }));
    assert.equal(reply.status, 200, `${providerId} single-key health status`);
    assert.equal(reply.json?.ok, true, `${providerId} single-key health succeeds`);
    assert.equal(reply.json?.keySlot, 1, `${providerId} single-key health reports slot 1`);
    assert.equal(businessCallsOf(providerId, transport.calls).length, 1, `${providerId} single-key health sends one business request`);
  }

  for (const providerId of rotationTargets) {
    const reference = syntheticReference('ROTATE');
    const primary = syntheticSecret('ROTATE_PRIMARY', markers);
    const backup = syntheticSecret('ROTATE_BACKUP', markers);
    const { host } = mountForHealth(
      providerId,
      reference,
      new Map([
        [reference, primary],
        [`${reference}_2`, backup],
      ]),
    );
    let primaryBusiness = 0;
    let backupBusiness = 0;
    let primaryPreflight = false;
    let backupPreflight = false;
    const transport = createTransport((url, init) => {
      const path = new URL(url).pathname;
      if (providerId === 'tinyfish' && path === '/v1/wallet') {
        return jsonResponse({ available_balance: 12, currency: 'USD' });
      }
      if ((providerId === 'zhihu' || providerId === 'zhihu-site') && path === '/api/v1/quota') {
        const key = bearerOf(init);
        if (key === primary) primaryPreflight = true;
        if (key === backup) backupPreflight = true;
        return jsonResponse({
          Data: [
            { APIID: 'global_search', RemainingQuota: 10, TotalQuota: 100, TotalUsed: 90 },
            { APIID: 'zhihu_search', RemainingQuota: 10, TotalQuota: 100, TotalUsed: 90 },
          ],
        });
      }
      const presented = providerId === 'tinyfish' ? new Headers(init?.headers).get('x-api-key') : bearerOf(init);
      if (presented === primary) {
        primaryBusiness += 1;
        return jsonResponse({ error: 'upstream rejection' }, 401);
      }
      if (presented === backup) {
        backupBusiness += 1;
        return jsonResponse(successPayload(providerId, 1));
      }
      throw new Error('rotation probe presented an unexpected credential');
    });
    const first = await withTransport(transport, () => invokeHealth(host, { providerId, capability: 'search' }));
    assert.equal(first.status, 200, `${providerId} rotation health status`);
    assert.equal(first.json?.ok, true, `${providerId} primary 401 must rotate to backup`);
    assert.equal(first.json?.keySlot, 2, `${providerId} rotation must report backup slot 2`);
    assert.equal(primaryBusiness, 1, `${providerId} rotation must try primary once`);
    assert.equal(backupBusiness, 1, `${providerId} rotation must answer from backup`);
    if (providerId === 'zhihu' || providerId === 'zhihu-site') {
      assert.equal(primaryPreflight && backupPreflight, true, `${providerId} rotation must preflight both slots`);
    }
    const before = transport.calls.length;
    const second = await withTransport(transport, () => invokeHealth(host, { providerId, capability: 'search' }));
    assert.equal(second.json?.ok, true, `${providerId} second health succeeds while primary rests`);
    assert.equal(second.json?.keySlot, 2, `${providerId} resting primary keeps physical backup slot 2`);
    const secondBusiness = businessCallsOf(providerId, transport.calls.slice(before));
    assert.equal(secondBusiness.length, 1, `${providerId} resting primary sends only backup`);
    const secondPresented =
      providerId === 'tinyfish'
        ? secondBusiness[0]?.headers['x-api-key'] === backup
        : secondBusiness[0]?.headers.authorization === `Bearer ${backup}`;
    assert.equal(secondPresented, true, `${providerId} resting primary must reuse backup credential`);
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
      const presented = bearerOf(init);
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

  {
    const reference = syntheticReference('GAP');
    const backup = syntheticSecret('GAP_BACKUP', markers);
    const { host, resolved } = mountForHealth(requiredCloud, reference, new Map([[`${reference}_2`, backup]]));
    const transport = createTransport(() => {
      throw new Error('primary gap must not call transport');
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: requiredCloud, capability: 'search' }));
    assert.equal(reply.json?.ok, false, 'primary gap leaves provider unavailable');
    assert.equal(reply.json?.code, 'WEB_PROVIDER_UNAVAILABLE', 'primary gap health error code');
    assert.equal(reply.json?.keySlot, undefined, 'primary gap must not claim backup slot');
    assert.equal(transport.calls.length, 0, 'primary gap must not call transport');
    assert.equal(resolved.includes(`${reference}_2`), false, 'primary gap stops before reading backup reference');
  }

  {
    const reference = syntheticReference('ANON');
    const key = syntheticSecret('ANON_KEY', markers);
    const { host } = mountForHealth('keenable', reference, new Map([[reference, key]]));
    const transport = createTransport((url) => {
      const path = new URL(url).pathname;
      if (path === '/v1/usage' || path === '/v1/billing') return jsonResponse({ error: 'preflight unavailable' }, 401);
      if (path === '/v1/search/public') return jsonResponse({ results: [{ url: 'https://k.example/one', title: 'K', snippet: 's' }] });
      throw new Error('unexpected Keenable fallback request');
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: 'keenable', capability: 'search' }));
    assert.equal(reply.json?.ok, true, 'optional anonymous fallback remains available');
    assert.equal(reply.json?.keySlot, undefined, 'anonymous fallback must not report a key slot');
    assert.equal(
      transport.calls.some((call) => new URL(call.url).pathname === '/v1/usage' && call.headers['x-api-key'] === key),
      true,
      'Keenable preflight still sees the keyed account',
    );
    const publicCalls = transport.calls.filter((call) => new URL(call.url).pathname === '/v1/search/public');
    assert.equal(publicCalls.length, 1, 'optional anonymous fallback sends one public request');
    assert.equal(publicCalls[0]?.headers['x-api-key'], undefined, 'optional fallback request stays anonymous');
  }
});

invariant('C624', async () => {
  const markers = new Set<string>();
  const targets: readonly string[] = ['tinyfish', requiredCloud];
  const client = loadClientDefinition();
  assert.ok(client !== undefined, 'built client definition must be available');

  for (const providerId of targets) {
    for (const status of [401, 403, 429]) {
      const reference = syntheticReference('ERR');
      const key = syntheticSecret(`ERR_KEY_${status}`, markers);
      const echoed = syntheticSecret(`ERR_ECHO_${status}`, markers);
      const { host } = mountForHealth(providerId, reference, new Map([[reference, key]]));
      let businessRequests = 0;
      let businessPresented = false;
      const transport = createTransport((url, init) => {
        const path = new URL(url).pathname;
        if (providerId === 'tinyfish' && path === '/v1/wallet') {
          return jsonResponse({ available_balance: 12, currency: 'USD' });
        }
        businessRequests += 1;
        const headers = new Headers(init?.headers);
        const presented = providerId === 'tinyfish' ? headers.get('x-api-key') : headers.get('authorization')?.replace(/^Bearer\s+/iu, '');
        businessPresented ||= presented === key;
        const headersOut: Record<string, string> = status === 429 ? { 'retry-after': '1' } : {};
        return jsonResponse({ error: `upstream rejected ${echoed}`, message: echoed }, status, headersOut);
      });
      const reply = await withTransport(transport, () => invokeHealth(host, { providerId, capability: 'search' }));
      assert.equal(reply.status, 200, `${providerId} ${status} health status`);
      assert.equal(reply.json?.ok, false, `${providerId} ${status} health fails`);
      assert.equal(reply.json?.providerId, providerId, `${providerId} ${status} providerId`);
      assert.equal(
        reply.json?.code,
        status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR',
        `${providerId} ${status} health error code`,
      );
      const human = humanizedOf(client, reply.json);
      assert.equal(human.key, status === 429 ? 'verifyReasonRateLimited' : 'verifyReasonAuth', `${providerId} ${status} humanized reason`);
      assert.equal(human.status, String(status), `${providerId} ${status} humanized HTTP status`);
      assert.equal(businessRequests, 1, `${providerId} ${status} must make one actual business request`);
      assert.equal(businessPresented, true, `${providerId} ${status} must send configured credential`);
      assert.equal(reply.json?.keySlot, undefined, `${providerId} ${status} failure must not claim keySlot`);
      assert.equal(
        containsMarker([reply.text, human.serialized], markers),
        false,
        `${providerId} ${status} health error must not echo upstream body or credential`,
      );
    }
  }

  for (const wallet of [{ available_balance: 0, currency: 'USD' }, { currency: 'USD' }]) {
    const reference = syntheticReference('WALLET');
    const key = syntheticSecret('WALLET_KEY', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    let businessRequests = 0;
    const transport = createTransport((url) => {
      if (new URL(url).pathname === '/v1/wallet') return jsonResponse(wallet);
      businessRequests += 1;
      return jsonResponse(successPayload('tinyfish', 1));
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }));
    const human = humanizedOf(client, reply.json);
    assert.equal(reply.json?.ok, false, 'wallet preflight failure health fails');
    assert.equal(reply.json?.code, 'WEB_PROVIDER_UNAVAILABLE', 'wallet preflight failure stays unavailable');
    assert.equal(reply.json?.keySlot, undefined, 'wallet preflight failure must not claim a slot');
    assert.equal(businessRequests, 0, 'wallet preflight failure must not send search');
    assert.equal(transport.calls.length, 1, 'wallet preflight failure sends only the wallet request');
    assert.equal(containsMarker([reply.text, human.serialized], markers), false, 'wallet preflight failure must not echo credential');
  }

  for (const providerId of targets) {
    const reference = syntheticReference('NOKEY');
    const { host } = mountForHealth(providerId, reference, new Map());
    const transport = createTransport(() => {
      throw new Error('missing key must not call transport');
    });
    const reply = await withTransport(transport, () => invokeHealth(host, { providerId, capability: 'search' }));
    assert.equal(reply.json?.ok, false, `${providerId} missing-key health fails`);
    assert.equal(reply.json?.code, 'WEB_PROVIDER_UNAVAILABLE', `${providerId} missing-key health stays unavailable`);
    assert.equal(reply.json?.keySlot, undefined, `${providerId} missing-key health must not claim a slot`);
    assert.equal(transport.calls.length, 0, `${providerId} missing-key health sends no request`);
    const direct = host.search.get(providerId);
    assert.ok(direct !== undefined, `${providerId} must register a search provider`);
    const search = direct.search?.bind(direct);
    assert.ok(search !== undefined, `${providerId} search provider must expose search`);
    await withTransport(transport, () =>
      assert.rejects(() => search({ query: 'missing credential' }), { code: 'WEB_PROVIDER_CREDENTIAL_MISSING' }),
    );
    assert.equal(transport.calls.length, 0, `${providerId} missing-key business call sends no request`);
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
    assert.equal(transport.calls.length, 1, 'Firecrawl anonymous health sends one request');
  }

  {
    const reference = syntheticReference('CAUSE');
    const key = syntheticSecret('CAUSE_KEY', markers);
    const echoed = syntheticSecret('CAUSE_ECHO', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const transport = createTransport((url) => {
      if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ available_balance: 12, currency: 'USD' });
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
  const autoFetchOf = (host: ReturnType<typeof mountPlugin>) => {
    const auto = host.fetch.get('auto');
    assert.ok(auto?.fetch !== undefined, 'C626 auto fetch must be registered');
    return auto.fetch.bind(auto);
  };
  const autoSearchOf = (host: ReturnType<typeof mountPlugin>) => {
    const auto = host.search.get('auto');
    assert.ok(auto?.search !== undefined, 'C626 auto search must be registered');
    return auto.search.bind(auto);
  };

  for (const providerId of ['tinyfish', requiredCloud]) {
    for (const status of [401, 403, 429]) {
      const reference = syntheticReference('AUTO');
      const key = syntheticSecret(`AUTO_KEY_${status}`, markers);
      const echoed = syntheticSecret(`AUTO_ECHO_${status}`, markers);
      const { host } = mountForHealth(providerId, reference, new Map([[reference, key]]));
      const autoFetch = autoFetchOf(host);
      let businessPresented = false;
      const transport = createTransport((url, init) => {
        const path = new URL(url).pathname;
        if (providerId === 'tinyfish' && path === '/v1/wallet') {
          return jsonResponse({ available_balance: 12, currency: 'USD' });
        }
        const headers = new Headers(init?.headers);
        const presented = providerId === 'tinyfish' ? headers.get('x-api-key') : headers.get('authorization')?.replace(/^Bearer\s+/iu, '');
        businessPresented ||= presented === key;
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
      assert.equal(businessPresented, true, `${providerId} ${status} auto fetch sends configured credential`);
      assert.equal(businessCallsOf(providerId, transport.calls).length, 1, `${providerId} ${status} auto fetch sends one business request`);
      assert.equal(containsMarker(errorStrings(error), markers), false, `${providerId} ${status} auto fetch must not echo sensitive data`);
    }
  }

  {
    const reference = syntheticReference('HTTPFIRST');
    const key = syntheticSecret('HTTPFIRST_KEY', markers);
    const configured = providerConfig('tinyfish', reference);
    const httpEnabledKey = settingKeyByPath.get('http.enabled');
    assert.ok(httpEnabledKey !== undefined, 'HTTP enabled setting must exist');
    configured[httpEnabledKey] = true;
    configured.fetchOrder = ['http', 'tinyfish'];
    configured.cleanFetchOrder = ['http', 'tinyfish'];
    const host = mountPlugin({
      config: configured,
      credentials: { resolve: async (name) => (name === reference ? { value: key } : undefined) },
    });
    const autoFetch = autoFetchOf(host);
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === '93.184.216.34')
        return new Response('ordinary direct failure', { status: 503, headers: { 'content-type': 'text/plain' } });
      if (parsed.pathname === '/v1/wallet') return jsonResponse({ available_balance: 12, currency: 'USD' });
      return jsonResponse({ error: 'upstream rejected' }, 403);
    });
    const error = await withTransport(transport, () => rejected(() => autoFetch({ url: target })));
    assert.equal(error.code, 'WEB_PROVIDER_ERROR', 'HTTP-first cloud rejection keeps actual failure code');
    assert.match(error.message, /tinyfish.*HTTP 403/u, 'HTTP-first cloud rejection keeps provider id and status');
    assert.doesNotMatch(error.message, /no request was sent/iu, 'HTTP-first cloud rejection must not claim no request');
    const httpCalls = transport.calls.filter((call) => {
      const url = new URL(call.url);
      return url.hostname === '93.184.216.34' && url.pathname === '/task43/article' && call.method === 'GET';
    });
    const walletCalls = transport.calls.filter((call) => {
      const url = new URL(call.url);
      return url.hostname === 'agent.tinyfish.ai' && url.pathname === '/v1/wallet' && call.method === 'GET';
    });
    const pageCalls = transport.calls.filter((call) => {
      const url = new URL(call.url);
      return url.hostname === 'api.fetch.tinyfish.ai' && url.pathname === '/' && call.method === 'POST';
    });
    assert.equal(httpCalls.length, 1, 'HTTP-first path sends one direct HTTP request');
    assert.equal(walletCalls.length, 1, 'HTTP-first path sends one wallet preflight request');
    assert.equal(pageCalls.length, 1, 'HTTP-first path sends one TinyFish page request');
    assert.equal(transport.calls.length, 3, 'HTTP-first path sends no unexpected request');
  }

  {
    const reference = syntheticReference('AUTOSEARCH');
    const key = syntheticSecret('AUTOSEARCH_KEY', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const autoSearch = autoSearchOf(host);
    const transport = createTransport((url) =>
      new URL(url).pathname === '/v1/wallet'
        ? jsonResponse({ available_balance: 12, currency: 'USD' })
        : jsonResponse({ error: 'upstream rejected' }, 401),
    );
    const error = await withTransport(transport, () => rejected(() => autoSearch({ query: 'task43 cross boundary' })));
    assert.equal(error.code, 'WEB_PROVIDER_ERROR', 'auto search keeps called-rejection failure code');
    assert.match(error.message, /tinyfish.*HTTP 401/u, 'auto search keeps provider id and status');
    assert.doesNotMatch(error.message, /WEB_PROVIDER_UNAVAILABLE|no request was sent/iu, 'auto search must not claim unavailable');
    assert.equal(businessCallsOf('tinyfish', transport.calls).length, 1, 'auto search sends one business request');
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

  {
    const reference = syntheticReference('WALLETZERO');
    const key = syntheticSecret('WALLETZERO_KEY', markers);
    const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    const transport = createTransport(() => jsonResponse({ available_balance: 0, currency: 'USD' }));
    const error = await withTransport(transport, () => rejected(() => autoFetch({ url: target })));
    assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', 'zero wallet stays unavailable');
    assert.equal(
      error.message,
      'No ready cloud fetch providers; no page was sent for cloud extraction',
      'zero wallet uses precise no-page wording',
    );
    assert.equal(transport.calls.length, 1, 'zero wallet sends only the wallet request');
    assert.equal(businessCallsOf('tinyfish', transport.calls).length, 0, 'zero wallet sends no page request');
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
    const configured = providerConfig('tinyfish', reference);
    const anysearchEnabledKey = settingKeyByPath.get('anysearch.enabled');
    assert.ok(anysearchEnabledKey !== undefined, 'AnySearch enabled setting must exist');
    configured[anysearchEnabledKey] = true;
    configured.fetchOrder = ['tinyfish', 'anysearch'];
    configured.cleanFetchOrder = ['tinyfish', 'anysearch'];
    const host = mountPlugin({
      config: configured,
      credentials: { resolve: async (name) => (name === reference ? { value: key } : undefined) },
    });
    const autoFetch = autoFetchOf(host);
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/v1/wallet') return jsonResponse({ available_balance: 12, currency: 'USD' });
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
    const walletCalls = transport.calls.filter((call) => {
      const url = new URL(call.url);
      return url.hostname === 'agent.tinyfish.ai' && url.pathname === '/v1/wallet';
    });
    const tinyfishPageCalls = transport.calls.filter((call) => {
      const url = new URL(call.url);
      return url.hostname === 'api.fetch.tinyfish.ai' && url.pathname === '/';
    });
    const anysearchCalls = transport.calls.filter((call) => new URL(call.url).hostname === 'api.anysearch.com');
    assert.equal(walletCalls.length, 1, 'TinyFish wallet preflight runs once before fallback');
    assert.equal(tinyfishPageCalls.length, 1, 'TinyFish page request is attempted once before fallback');
    assert.equal(anysearchCalls.length, 1, 'AnySearch free fallback is attempted once');
    assert.equal(transport.calls.length, 3, 'called-rejection fallback sends no unexpected request');
  }

  const anysearchResult = 'https://anysearch.example/fast-fallback';
  const keenableResult = 'https://keenable.example/fast-fallback';
  type FastSearchCase = 'missing-key' | 'zero-wallet' | 'cap-zero' | 'cap-one-allowed' | 'cap-one-limit';
  let fastSearchCase: FastSearchCase = 'missing-key';
  const transport = createTransport((url) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'agent.tinyfish.ai' && parsed.pathname === '/v1/wallet') {
      return jsonResponse({ available_balance: fastSearchCase === 'zero-wallet' ? 0 : 12, currency: 'USD' });
    }
    if (parsed.hostname === 'api.search.tinyfish.ai') return jsonResponse({ error: 'synthetic upstream rejection' }, 401);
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

  const actual = await withTransport(transport, async () => {
    const missingKey = await runFastSearch(
      'missing-key',
      fastSearchHost(syntheticReference('FAST_SEARCH_MISSING'), 0, ['anysearch']),
      'fast fallback missing key',
    );
    const zeroWallet = await runFastSearch(
      'zero-wallet',
      fastSearchHost(syntheticReference('FAST_SEARCH_WALLET'), 0, ['anysearch'], syntheticSecret('FAST_SEARCH_WALLET_KEY', markers)),
      'fast fallback zero wallet',
    );
    const capZero = await runFastSearch(
      'cap-zero',
      fastSearchHost(syntheticReference('FAST_SEARCH_CAP_ZERO'), 0, ['anysearch'], syntheticSecret('FAST_SEARCH_CAP_ZERO_KEY', markers)),
      'fast fallback cap zero',
    );
    const capOneAllowed = await runFastSearch(
      'cap-one-allowed',
      fastSearchHost(
        syntheticReference('FAST_SEARCH_CAP_ONE_ALLOWED'),
        1,
        ['anysearch'],
        syntheticSecret('FAST_SEARCH_CAP_ONE_ALLOWED_KEY', markers),
      ),
      'fast fallback cap one allowed',
    );
    const capOneLimit = await runFastSearch(
      'cap-one-limit',
      fastSearchHost(
        syntheticReference('FAST_SEARCH_CAP_ONE_LIMIT'),
        1,
        ['anysearch', 'keenable'],
        syntheticSecret('FAST_SEARCH_CAP_ONE_LIMIT_KEY', markers),
      ),
      'fast fallback cap one limit',
    );
    return { missingKey, zeroWallet, capZero, capOneAllowed, capOneLimit };
  });

  assert.deepEqual(
    actual,
    {
      missingKey: { result: 'success', sources: [anysearchResult], calls: ['api.anysearch.com'] },
      zeroWallet: { result: 'success', sources: [anysearchResult], calls: ['agent.tinyfish.ai', 'api.anysearch.com'] },
      capZero: { result: 'WEB_PROVIDER_ERROR', sources: [], calls: ['agent.tinyfish.ai', 'api.search.tinyfish.ai'] },
      capOneAllowed: {
        result: 'success',
        sources: [anysearchResult],
        calls: ['agent.tinyfish.ai', 'api.search.tinyfish.ai', 'api.anysearch.com'],
      },
      capOneLimit: {
        result: 'WEB_PROVIDER_ERROR',
        sources: [],
        calls: ['agent.tinyfish.ai', 'api.search.tinyfish.ai', 'api.anysearch.com'],
      },
    },
    'fast search fallback outcomes must match the independent call counts, order and sources',
  );
});

invariant('C628', async () => {
  const target = 'https://93.184.216.34/task45/article';
  const tinyfishSuccess = (url: string) =>
    jsonResponse({
      results: [
        {
          url,
          final_url: url,
          title: 'Task 45 recovery',
          text: `# Task 45 recovery\n\n${'Synthetic public page body. '.repeat(12)}`,
          format: 'markdown',
          latency_ms: 1,
        },
      ],
      errors: [],
    });
  const autoFetchOf = (host: ReturnType<typeof mountPlugin>) => {
    const auto = host.fetch.get('auto');
    assert.ok(auto?.fetch !== undefined, 'C628 auto fetch must be registered');
    return auto.fetch.bind(auto);
  };
  const mountTinyfish = (reference: string, keys: ReadonlyMap<string, string>) => {
    const configured = providerConfig('tinyfish', reference);
    configured.breakerFailureThreshold = 3;
    configured.breakerCooldownMs = 300_000;
    return mountPlugin({
      config: configured,
      credentials: {
        resolve: async (name) => {
          const value = keys.get(name);
          return value === undefined ? undefined : { value };
        },
      },
    });
  };

  {
    const reference = syntheticReference('COOL');
    const key = syntheticSecret('COOL_KEY', new Set());
    let rejectPage = true;
    let walletCalls = 0;
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai' && parsed.pathname === '/v1/wallet') {
        walletCalls += 1;
        return jsonResponse({ available_balance: 12, currency: 'USD' });
      }
      if (parsed.hostname === 'api.fetch.tinyfish.ai' && parsed.pathname === '/') {
        pageCalls += 1;
        return rejectPage ? jsonResponse({ error: 'upstream rejected' }, 401) : tinyfishSuccess(target);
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
          assert.equal(walletCalls, round, `C628 failure ${round} checks the wallet once`);
          assert.equal(pageCalls, round, `C628 failure ${round} sends one business request`);
        }
        const stopped = await rejected(() => autoFetch({ url: target }));
        assert.equal(stopped.code, 'WEB_PROVIDER_UNAVAILABLE', 'C628 fourth round is cooled before transport');
        assert.equal(
          stopped.message,
          'No ready cloud fetch providers; no page was sent for cloud extraction',
          'C628 cooled provider uses precise no-page message',
        );
        assert.equal(walletCalls, 3, 'C628 fourth round does not query the wallet');
        assert.equal(pageCalls, 3, 'C628 fourth round sends no business request');
        now += 300_001;
        rejectPage = false;
        const recovered = await autoFetch({ url: target });
        assert.equal(recovered.statusCode, 200, 'C628 provider recovers after cooldown');
        assert.equal(walletCalls, 4, 'C628 recovery checks the wallet once');
        assert.equal(pageCalls, 4, 'C628 recovery sends one business request');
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
    let walletCalls = 0;
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') {
        walletCalls += 1;
        return jsonResponse({ available_balance: 12, currency: 'USD' });
      }
      if (parsed.hostname === 'api.fetch.tinyfish.ai') {
        pageCalls += 1;
        return tinyfishSuccess(target);
      }
      throw new Error('unexpected C628 missing-key request');
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const error = await rejected(() => autoFetch({ url: target }));
        assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', `C628 missing key ${round} stays unavailable`);
      }
      assert.equal(walletCalls, 0, 'C628 missing key does not query the wallet');
      assert.equal(pageCalls, 0, 'C628 missing key sends no page request');
      keys.set(reference, key);
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 key addition is not blocked by prior missing-key skips');
      assert.equal(walletCalls, 1, 'C628 added key checks the wallet once');
      assert.equal(pageCalls, 1, 'C628 added key sends one page request');
    });
  }

  {
    const reference = syntheticReference('ZERO');
    const key = syntheticSecret('ZERO_KEY', new Set());
    const host = mountTinyfish(reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    let positive = false;
    let walletCalls = 0;
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') {
        walletCalls += 1;
        return jsonResponse({ available_balance: positive ? 12 : 0, currency: 'USD' });
      }
      if (parsed.hostname === 'api.fetch.tinyfish.ai') {
        pageCalls += 1;
        return tinyfishSuccess(target);
      }
      throw new Error('unexpected C628 zero-balance request');
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const error = await rejected(() => autoFetch({ url: target }));
        assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', `C628 zero balance ${round} stays unavailable`);
      }
      assert.equal(walletCalls, 3, 'C628 zero balance checks the wallet three times');
      assert.equal(pageCalls, 0, 'C628 zero balance sends no page request');
      positive = true;
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 positive balance is not blocked by prior zero-balance skips');
      assert.equal(walletCalls, 4, 'C628 positive balance checks the wallet once');
      assert.equal(pageCalls, 1, 'C628 positive balance sends one page request');
    });
  }

  {
    const reference = syntheticReference('SIGNED');
    const key = syntheticSecret('SIGNED_KEY', new Set());
    const host = mountTinyfish(reference, new Map([[reference, key]]));
    const autoFetch = autoFetchOf(host);
    let calls = 0;
    const transport = createTransport((url) => {
      calls += 1;
      if (new URL(url).hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 12, currency: 'USD' });
      return tinyfishSuccess(target);
    });
    await withTransport(transport, async () => {
      for (let round = 1; round <= 3; round += 1) {
        const error = await rejected(() => autoFetch({ url: `${target}?signature=task45` }));
        assert.equal(error.code, 'WEB_BLOCKED_URL', `C628 signed skip ${round} stays blocked`);
      }
      assert.equal(calls, 0, 'C628 signed skips leave the process');
      const recovered = await autoFetch({ url: target });
      assert.equal(recovered.statusCode, 200, 'C628 normal request succeeds after signed skips');
      assert.equal(calls, 2, 'C628 normal request sends wallet and one page request');
    });
  }

  {
    const reference = syntheticReference('TARGET');
    const key = syntheticSecret('TARGET_KEY', new Set());
    const configured = providerConfig('tinyfish', reference);
    const httpEnabledKey = settingKeyByPath.get('http.enabled');
    assert.ok(httpEnabledKey !== undefined, 'C628 HTTP enabled setting must exist');
    configured[httpEnabledKey] = true;
    configured.breakerFailureThreshold = 3;
    configured.breakerCooldownMs = 300_000;
    configured.fetchOrder = ['http', 'tinyfish'];
    configured.cleanFetchOrder = ['http', 'tinyfish'];
    const host = mountPlugin({
      config: configured,
      credentials: { resolve: async (name) => (name === reference ? { value: key } : undefined) },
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
    let walletCalls = 0;
    let pageCalls = 0;
    const transport = createTransport((url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'agent.tinyfish.ai') {
        walletCalls += 1;
        return jsonResponse({ available_balance: 12, currency: 'USD' });
      }
      if (parsed.hostname === 'api.fetch.tinyfish.ai') {
        pageCalls += 1;
        return exhausted ? jsonResponse({ error: 'payment required' }, 402) : tinyfishSuccess(target);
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
        assert.equal(walletCalls, 1, 'C628 402 checks the wallet once');
        assert.equal(pageCalls, 1, 'C628 402 sends one page request');
        const stopped = await rejected(() => autoFetch({ url: target }));
        assert.equal(stopped.code, 'WEB_PROVIDER_UNAVAILABLE', 'C628 402 immediately exhausts the provider');
        assert.equal(walletCalls, 1, 'C628 exhausted provider skips the wallet');
        assert.equal(pageCalls, 1, 'C628 exhausted provider sends no second page request');
        now += 300_001;
        exhausted = false;
        const recovered = await autoFetch({ url: target });
        assert.equal(recovered.statusCode, 200, 'C628 402 provider recovers after cooldown');
        assert.equal(walletCalls, 2, 'C628 402 recovery checks the wallet once');
        assert.equal(pageCalls, 2, 'C628 402 recovery sends one page request');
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
      if (parsed.hostname === 'agent.tinyfish.ai') return jsonResponse({ available_balance: 12, currency: 'USD' });
      if (parsed.hostname !== 'api.fetch.tinyfish.ai') throw new Error('unexpected C628 rotation request');
      const presented = new Headers(init?.headers).get('x-api-key');
      if (phase === 1) {
        if (presented === primary) {
          primaryBusiness += 1;
          return jsonResponse({ error: 'primary rejected' }, 401);
        }
        if (presented === backup) {
          backupBusiness += 1;
          return tinyfishSuccess(target);
        }
      }
      if (phase === 2) {
        if (presented === primary) primaryBusiness += 1;
        if (presented === backup) backupBusiness += 1;
        return jsonResponse({ error: 'both keys rejected' }, 401);
      }
      if (presented === primary) {
        primaryBusiness += 1;
        return tinyfishSuccess(target);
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
    for (const providerId of ['zhihu', 'zhihu-site']) {
      const reference = syntheticReference('ZHIHU_ZERO');
      const key = syntheticSecret(`ZHIHU_ZERO_${providerId}`, markers);
      const { host } = mountForHealth(providerId, reference, new Map([[reference, key]]));
      let businessCalls = 0;
      const transport = createTransport((url) => {
        if (new URL(url).pathname === '/api/v1/quota') {
          return jsonResponse({
            Data: [
              { APIID: 'global_search', RemainingQuota: 0, TotalQuota: 20, TotalUsed: 20 },
              { APIID: 'zhihu_search', RemainingQuota: 0, TotalQuota: 20, TotalUsed: 20 },
            ],
          });
        }
        businessCalls += 1;
        return jsonResponse(successPayload(providerId, 1));
      });
      await withTransport(transport, async () => {
        const first = await health(host, providerId);
        assertHealthMessage(
          first,
          providerId,
          'WEB_RATE_LIMITED',
          expectedZhihuQuotaUnconfirmedMessage,
          `${providerId} zero quota first click`,
        );
        assert.equal(businessCalls, 0, `${providerId} zero quota sends no business request`);
        assert.equal(transport.calls.length, 1, `${providerId} zero quota checks quota once`);
        const second = await health(host, providerId);
        assertHealthMessage(
          second,
          providerId,
          'WEB_RATE_LIMITED',
          expectedZhihuQuotaUnconfirmedMessage,
          `${providerId} zero quota cached click`,
        );
        assert.equal(businessCalls, 0, `${providerId} cached zero quota still sends no business request`);
        assert.equal(transport.calls.length, 1, `${providerId} cached zero quota reuses the existing reading`);
        assert.equal(containsMarker([first.text, second.text], markers), false, `${providerId} zero quota must not echo upstream`);
      });
    }

    for (const providerId of ['zhihu', 'zhihu-site']) {
      const reference = syntheticReference('ZHIHU_MISSING');
      const key = syntheticSecret(`ZHIHU_MISSING_${providerId}`, markers);
      const echoed = syntheticSecret(`ZHIHU_MISSING_ECHO_${providerId}`, markers);
      const { host } = mountForHealth(providerId, reference, new Map([[reference, key]]));
      let businessCalls = 0;
      const transport = createTransport((url) => {
        if (new URL(url).pathname === '/api/v1/quota') return jsonResponse({ Data: [], note: echoed });
        businessCalls += 1;
        return jsonResponse(successPayload(providerId, 1));
      });
      await withTransport(transport, async () => {
        const reply = await health(host, providerId);
        assertHealthMessage(reply, providerId, 'WEB_RATE_LIMITED', expectedZhihuQuotaUnconfirmedMessage, `${providerId} missing quota`);
        assert.equal(businessCalls, 0, `${providerId} missing quota sends no business request`);
        assert.equal(transport.calls.length, 1, `${providerId} missing quota checks quota once`);
        assert.equal(containsMarker([reply.text], markers), false, `${providerId} missing quota must not echo upstream`);
      });
    }

    const sequenceTargets: readonly { readonly providerId: string; readonly endpoint: string; readonly recoveredStatus: number }[] = [
      { providerId: 'zhihu', endpoint: '/api/v1/content/global_search', recoveredStatus: 403 },
      { providerId: 'zhihu-site', endpoint: '/api/v1/content/zhihu_search', recoveredStatus: 429 },
    ];
    for (const target of sequenceTargets) {
      now = 2_200_000_000;
      const reference = syntheticReference('ZHIHU_SEQ');
      const key = syntheticSecret(`ZHIHU_SEQ_${target.providerId}`, markers);
      const echoed = syntheticSecret(`ZHIHU_SEQ_ECHO_${target.providerId}`, markers);
      const { host } = mountForHealth(target.providerId, reference, new Map([[reference, key]]));
      const statuses: readonly number[] = [401, target.recoveredStatus, 200];
      let businessSeen = 0;
      const transport = createTransport((url) => {
        const path = new URL(url).pathname;
        if (path === '/api/v1/quota') {
          return jsonResponse({
            Data: [
              { APIID: 'global_search', RemainingQuota: 12, TotalQuota: 20, TotalUsed: 8 },
              { APIID: 'zhihu_search', RemainingQuota: 9, TotalQuota: 20, TotalUsed: 11 },
            ],
          });
        }
        if (path !== target.endpoint) throw new Error('C634 unexpected Zhihu endpoint');
        const status = statuses[businessSeen];
        assert.ok(status !== undefined, 'C634 scripted Zhihu status');
        businessSeen += 1;
        if (status === 200) return jsonResponse(successPayload(target.providerId, 1));
        return jsonResponse(
          { error: `upstream rejected ${echoed}`, message: echoed },
          status,
          status === 429 ? { 'retry-after': '1' } : {},
        );
      });
      await withTransport(transport, async () => {
        const first = await health(host, target.providerId);
        assertHttpFailure(first, target.providerId, 'WEB_PROVIDER_ERROR', 401, `${target.providerId} first 401`);
        assert.equal(businessSeen, 1, `${target.providerId} first failure sends one business request`);
        assert.equal(transport.calls.length, 2, `${target.providerId} first failure checks quota once`);
        const pauseStart = transport.calls.length;
        const pausedFirst = await health(host, target.providerId);
        assertHealthMessage(
          pausedFirst,
          target.providerId,
          'WEB_RATE_LIMITED',
          expectedPausedMessage,
          `${target.providerId} quarantined first click`,
        );
        assert.equal(transport.calls.length, pauseStart, `${target.providerId} quarantined first click sends no request`);
        const pausedSecond = await health(host, target.providerId);
        assertHealthMessage(
          pausedSecond,
          target.providerId,
          'WEB_RATE_LIMITED',
          expectedPausedMessage,
          `${target.providerId} quarantined second click`,
        );
        assert.equal(transport.calls.length, pauseStart, `${target.providerId} quarantined second click sends no request`);
        now += 300_001;
        const recoveredFailure = await health(host, target.providerId);
        assertHttpFailure(
          recoveredFailure,
          target.providerId,
          target.recoveredStatus === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR',
          target.recoveredStatus,
          `${target.providerId} recovered HTTP failure`,
        );
        assert.equal(businessSeen, 2, `${target.providerId} recovery sends a second business request`);
        assert.equal(transport.calls.length, pauseStart + 2, `${target.providerId} recovery checks quota once`);
        const secondPauseStart = transport.calls.length;
        const pausedThird = await health(host, target.providerId);
        assertHealthMessage(
          pausedThird,
          target.providerId,
          'WEB_RATE_LIMITED',
          expectedPausedMessage,
          `${target.providerId} second quarantine`,
        );
        assert.equal(transport.calls.length, secondPauseStart, `${target.providerId} second quarantine sends no request`);
        now += 300_001;
        const recovered = await health(host, target.providerId);
        assert.equal(recovered.status, 200, `${target.providerId} recovery health status`);
        assert.ok(recovered.json !== undefined, `${target.providerId} recovery health JSON`);
        assert.equal(recovered.json.ok, true, `${target.providerId} recovery succeeds`);
        assert.equal(recovered.json.providerId, target.providerId, `${target.providerId} recovery providerId`);
        assert.equal(recovered.json.keySlot, 1, `${target.providerId} recovery reports slot 1`);
        assert.equal(recovered.json.count, 1, `${target.providerId} recovery returns one result`);
        assert.equal(businessSeen, 3, `${target.providerId} recovery sends the third business request`);
        assert.equal(transport.calls.length, secondPauseStart + 2, `${target.providerId} recovery checks quota once`);
        assert.equal(
          containsMarker(
            [first.text, pausedFirst.text, pausedSecond.text, recoveredFailure.text, pausedThird.text, recovered.text],
            markers,
          ),
          false,
          `${target.providerId} sequence must not echo upstream or credentials`,
        );
      });
    }

    {
      now = 2_300_000_000;
      const reference = syntheticReference('ZHIHU_ROT_ZERO');
      const primary = syntheticSecret('ZHIHU_ROT_ZERO_PRIMARY', markers);
      const backup = syntheticSecret('ZHIHU_ROT_ZERO_BACKUP', markers);
      const { host } = mountForHealth(
        'zhihu',
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      let businessCalls = 0;
      let businessAuth: string | null = null;
      const transport = createTransport((url, init) => {
        if (new URL(url).pathname === '/api/v1/quota') {
          const auth = new Headers(init?.headers).get('authorization');
          const remaining = auth === `Bearer ${primary}` ? 0 : 12;
          return jsonResponse({
            Data: [
              { APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 20, TotalUsed: 20 - remaining },
              { APIID: 'zhihu_search', RemainingQuota: remaining, TotalQuota: 20, TotalUsed: 20 - remaining },
            ],
          });
        }
        businessCalls += 1;
        businessAuth = new Headers(init?.headers).get('authorization');
        return jsonResponse(successPayload('zhihu', 1));
      });
      const reply = await withTransport(transport, () => health(host, 'zhihu'));
      assert.equal(reply.status, 200, 'C634 zero primary rotation health status');
      assert.ok(reply.json !== undefined, 'C634 zero primary rotation health JSON');
      assert.equal(reply.json.ok, true, 'C634 zero primary rotates to a positive backup');
      assert.equal(reply.json.keySlot, 2, 'C634 zero primary reports backup slot 2');
      assert.equal(businessCalls, 1, 'C634 zero primary sends one backup business request');
      assert.equal(businessAuth, `Bearer ${backup}`, 'C634 backup business request uses backup credential');
      assert.equal(transport.calls.length, 3, 'C634 zero primary checks both quota slots and one business request');
      assert.equal(containsMarker([reply.text], markers), false, 'C634 rotation must not echo upstream or credentials');
    }

    {
      now = 2_400_000_000;
      const reference = syntheticReference('ZHIHU_MULTI');
      const primary = syntheticSecret('ZHIHU_MULTI_PRIMARY', markers);
      const backup = syntheticSecret('ZHIHU_MULTI_BACKUP', markers);
      const echoed = syntheticSecret('ZHIHU_MULTI_ECHO', markers);
      const { host } = mountForHealth(
        'zhihu',
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      const statuses: readonly number[] = [500, 200, 500, 200];
      let businessSeen = 0;
      let primaryBusiness = 0;
      let backupBusiness = 0;
      let backupQuota = 0;
      const transport = createTransport((url, init) => {
        const path = new URL(url).pathname;
        const auth = new Headers(init?.headers).get('authorization');
        if (path === '/api/v1/quota') {
          if (auth === `Bearer ${backup}`) backupQuota += 1;
          return jsonResponse({
            Data: [
              { APIID: 'global_search', RemainingQuota: 12, TotalQuota: 20, TotalUsed: 8 },
              { APIID: 'zhihu_search', RemainingQuota: 9, TotalQuota: 20, TotalUsed: 11 },
            ],
          });
        }
        const status = statuses[businessSeen];
        assert.ok(status !== undefined, 'C634 multi-slot scripted status');
        businessSeen += 1;
        if (auth === `Bearer ${primary}`) primaryBusiness += 1;
        else if (auth === `Bearer ${backup}`) backupBusiness += 1;
        else throw new Error('C634 unexpected multi-slot credential');
        if (status === 200) return jsonResponse(successPayload('zhihu', 1));
        return jsonResponse({ error: `multi ${echoed}`, message: echoed }, status);
      });
      await withTransport(transport, async () => {
        const first = await health(host, 'zhihu');
        assertHttpFailure(first, 'zhihu', 'WEB_PROVIDER_ERROR', 500, 'C634 primary 500');
        assert.equal(primaryBusiness, 1, 'C634 primary 500 attempts primary once');
        assert.equal(backupBusiness, 0, 'C634 primary 500 does not attempt backup');
        const second = await health(host, 'zhihu');
        assert.equal(second.status, 200, 'C634 paused primary rotation health status');
        assert.ok(second.json !== undefined, 'C634 paused primary rotation health JSON');
        assert.equal(second.json.ok, true, 'C634 paused primary leaves backup available');
        assert.equal(second.json.keySlot, 2, 'C634 paused primary rotates to backup slot 2');
        assert.equal(primaryBusiness, 1, 'C634 paused primary sends no new primary business request');
        assert.equal(backupBusiness, 1, 'C634 paused primary sends one backup business request');
        assert.equal(backupQuota, 1, 'C634 backup checks quota once');
        const third = await health(host, 'zhihu');
        assertHttpFailure(third, 'zhihu', 'WEB_PROVIDER_ERROR', 500, 'C634 backup 500');
        assert.equal(primaryBusiness, 1, 'C634 backup 500 keeps paused primary untouched');
        assert.equal(backupBusiness, 2, 'C634 backup 500 attempts backup once');
        const beforePause = transport.calls.length;
        const paused = await health(host, 'zhihu');
        assertHealthMessage(paused, 'zhihu', 'WEB_RATE_LIMITED', expectedPausedMessage, 'C634 both slots quarantined');
        assert.equal(transport.calls.length, beforePause, 'C634 both quarantined slots send no request');
        now += 300_001;
        const recovered = await health(host, 'zhihu');
        assert.equal(recovered.status, 200, 'C634 multi-slot recovery health status');
        assert.ok(recovered.json !== undefined, 'C634 multi-slot recovery health JSON');
        assert.equal(recovered.json.ok, true, 'C634 multi-slot recovery succeeds');
        assert.equal(recovered.json.keySlot, 1, 'C634 multi-slot recovery returns to primary');
        assert.equal(primaryBusiness, 2, 'C634 multi-slot recovery attempts primary once');
        assert.equal(backupBusiness, 2, 'C634 multi-slot recovery does not touch backup');
        assert.equal(
          containsMarker([first.text, second.text, third.text, paused.text, recovered.text], markers),
          false,
          'C634 multi-slot sequence must not echo upstream or credentials',
        );
      });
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
    const walletCases: readonly { readonly label: string; readonly wallet: Record<string, unknown> }[] = [
      { label: 'zero', wallet: { available_balance: 0, currency: 'USD' } },
      { label: 'missing', wallet: { currency: 'USD' } },
    ];
    for (const entry of walletCases) {
      const reference = syntheticReference('TINY_WALLET');
      const key = syntheticSecret(`TINY_WALLET_${entry.label}`, markers);
      const echoed = syntheticSecret(`TINY_WALLET_ECHO_${entry.label}`, markers);
      const { host } = mountForHealth('tinyfish', reference, new Map([[reference, key]]));
      let businessCalls = 0;
      const transport = createTransport((url) => {
        if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ ...entry.wallet, note: echoed });
        businessCalls += 1;
        return jsonResponse(successPayload('tinyfish', 1));
      });
      await withTransport(transport, async () => {
        const first = await health(host, 'tinyfish');
        assertHealthMessage(
          first,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedTinyfishBalanceUnconfirmedMessage,
          `TinyFish ${entry.label} balance first click`,
        );
        const second = await health(host, 'tinyfish');
        assertHealthMessage(
          second,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          expectedTinyfishBalanceUnconfirmedMessage,
          `TinyFish ${entry.label} balance second click`,
        );
        assert.equal(businessCalls, 0, `TinyFish ${entry.label} balance sends no business request`);
        assert.equal(transport.calls.length, 2, `TinyFish ${entry.label} balance checks the wallet twice`);
        assert.equal(
          containsMarker([first.text, second.text], markers),
          false,
          `TinyFish ${entry.label} balance must not echo upstream or credentials`,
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
      const transport = createTransport((url) => {
        if (new URL(url).pathname === '/v1/wallet') return jsonResponse({ available_balance: 12, currency: 'USD' });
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
        assert.equal(transport.calls.length, 2, 'TinyFish 401 checks wallet once');
        const second = await health(host, 'tinyfish');
        assertHttpFailure(second, 'tinyfish', 'WEB_PROVIDER_ERROR', 403, 'TinyFish sequence 403');
        assert.equal(businessSeen, 2, 'TinyFish 403 sends a second business request');
        assert.equal(transport.calls.length, 4, 'TinyFish 403 checks wallet once');
        const third = await health(host, 'tinyfish');
        assertHttpFailure(third, 'tinyfish', 'WEB_RATE_LIMITED', 429, 'TinyFish sequence 429');
        assert.equal(businessSeen, 3, 'TinyFish 429 sends a third business request');
        assert.equal(transport.calls.length, 6, 'TinyFish 429 checks wallet once');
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
        now += 300_001;
        const recovered = await health(host, 'tinyfish');
        assert.equal(recovered.status, 200, 'TinyFish recovery health status');
        assert.ok(recovered.json !== undefined, 'TinyFish recovery health JSON');
        assert.equal(recovered.json.ok, true, 'TinyFish recovery succeeds');
        assert.equal(recovered.json.providerId, 'tinyfish', 'TinyFish recovery providerId');
        assert.equal(recovered.json.keySlot, 1, 'TinyFish recovery reports slot 1');
        assert.equal(recovered.json.count, 1, 'TinyFish recovery returns one result');
        assert.equal(businessSeen, 4, 'TinyFish recovery sends the fourth business request');
        assert.equal(transport.calls.length, pauseStart + 2, 'TinyFish recovery checks wallet once');
        assert.equal(
          containsMarker([first.text, second.text, third.text, pausedFirst.text, pausedSecond.text, recovered.text], markers),
          false,
          'TinyFish sequence must not echo upstream or credentials',
        );
      });
    }

    {
      now = 2_700_000_000;
      const reference = syntheticReference('TINY_ROT_ZERO');
      const primary = syntheticSecret('TINY_ROT_ZERO_PRIMARY', markers);
      const backup = syntheticSecret('TINY_ROT_ZERO_BACKUP', markers);
      const { host } = mountForHealth(
        'tinyfish',
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      let businessCalls = 0;
      let businessKey: string | null = null;
      const transport = createTransport((url, init) => {
        const headers = new Headers(init?.headers);
        if (new URL(url).pathname === '/v1/wallet') {
          const walletKey = headers.get('x-api-key');
          return jsonResponse({ available_balance: walletKey === primary ? 0 : 12, currency: 'USD' });
        }
        businessCalls += 1;
        businessKey = headers.get('x-api-key');
        return jsonResponse(successPayload('tinyfish', 1));
      });
      const reply = await withTransport(transport, () => health(host, 'tinyfish'));
      assert.equal(reply.status, 200, 'C635 zero balance rotation health status');
      assert.ok(reply.json !== undefined, 'C635 zero balance rotation health JSON');
      assert.equal(reply.json.ok, true, 'C635 zero balance primary rotates to a funded backup');
      assert.equal(reply.json.keySlot, 2, 'C635 zero balance primary reports backup slot 2');
      assert.equal(businessCalls, 1, 'C635 zero balance primary sends one backup business request');
      assert.equal(businessKey, backup, 'C635 backup business request uses backup credential');
      assert.equal(transport.calls.length, 3, 'C635 zero balance checks both wallets and one business request');
      assert.equal(containsMarker([reply.text], markers), false, 'C635 rotation must not echo upstream or credentials');
    }

    {
      now = 2_800_000_000;
      const reference = syntheticReference('TINY_MIXED');
      const primary = syntheticSecret('TINY_MIXED_PRIMARY', markers);
      const backup = syntheticSecret('TINY_MIXED_BACKUP', markers);
      const echoed = syntheticSecret('TINY_MIXED_ECHO', markers);
      const { host } = mountForHealth(
        'tinyfish',
        reference,
        new Map([
          [reference, primary],
          [`${reference}_2`, backup],
        ]),
      );
      let recovered = false;
      let primaryWallet = 0;
      let backupWallet = 0;
      let businessCalls = 0;
      const transport = createTransport((url, init) => {
        const headers = new Headers(init?.headers);
        if (new URL(url).pathname === '/v1/wallet') {
          const walletKey = headers.get('x-api-key');
          if (walletKey === primary) {
            primaryWallet += 1;
            if (!recovered) return jsonResponse({ error: `wallet rejected ${echoed}`, message: echoed }, 429);
          } else if (walletKey === backup) {
            backupWallet += 1;
          } else {
            throw new Error('C635 unexpected mixed wallet credential');
          }
          return jsonResponse({ available_balance: 12, currency: 'USD' });
        }
        businessCalls += 1;
        return jsonResponse(successPayload('tinyfish', 1));
      });
      await withTransport(transport, async () => {
        const mixed = await health(host, 'tinyfish');
        assertHealthMessage(
          mixed,
          'tinyfish',
          'WEB_PROVIDER_UNAVAILABLE',
          'TinyFish: prepaid balance unavailable',
          'TinyFish mixed unconfirmed and paused slots',
        );
        assert.equal(primaryWallet, 1, 'TinyFish mixed primary wallet fails once');
        assert.equal(backupWallet, 0, 'TinyFish shared block prevents backup wallet probe');
        assert.equal(businessCalls, 0, 'TinyFish mixed preflight sends no business request');
        const callsAfterMixed = transport.calls.length;
        const paused = await health(host, 'tinyfish');
        assertHealthMessage(paused, 'tinyfish', 'WEB_PROVIDER_UNAVAILABLE', expectedPausedMessage, 'TinyFish mixed then shared pause');
        assert.equal(transport.calls.length, callsAfterMixed, 'TinyFish shared pause sends no request');
        recovered = true;
        now += 300_001;
        const reply = await health(host, 'tinyfish');
        assert.equal(reply.status, 200, 'TinyFish mixed recovery health status');
        assert.ok(reply.json !== undefined, 'TinyFish mixed recovery health JSON');
        assert.equal(reply.json.ok, true, 'TinyFish mixed recovery succeeds');
        assert.equal(reply.json.keySlot, 1, 'TinyFish mixed recovery reports slot 1');
        assert.equal(primaryWallet, 2, 'TinyFish mixed recovery probes primary wallet once');
        assert.equal(backupWallet, 0, 'TinyFish mixed recovery succeeds on primary without backup wallet');
        assert.equal(businessCalls, 1, 'TinyFish mixed recovery sends one business request');
        assert.equal(
          containsMarker([mixed.text, paused.text, reply.text], markers),
          false,
          'TinyFish mixed sequence must not echo upstream or credentials',
        );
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
      let primaryWallet = 0;
      let backupWallet = 0;
      let primaryBusiness = 0;
      let backupBusiness = 0;
      let recovered = false;
      const transport = createTransport((url, init) => {
        const headers = new Headers(init?.headers);
        const key = headers.get('x-api-key');
        if (new URL(url).pathname === '/v1/wallet') {
          if (key === primary) primaryWallet += 1;
          else if (key === backup) backupWallet += 1;
          else throw new Error('C635 unexpected shared wallet credential');
          return jsonResponse({ available_balance: 12, currency: 'USD' });
        }
        if (key === primary) primaryBusiness += 1;
        else if (key === backup) backupBusiness += 1;
        else throw new Error('C635 unexpected shared business credential');
        if (!recovered) return jsonResponse({ error: `shared ${echoed}`, message: echoed }, 429, { 'retry-after': '1' });
        return jsonResponse(successPayload('tinyfish', 1));
      });
      await withTransport(transport, async () => {
        const failed = await health(host, 'tinyfish');
        assertHttpFailure(failed, 'tinyfish', 'WEB_RATE_LIMITED', 429, 'TinyFish shared primary 429');
        assert.equal(primaryWallet, 1, 'TinyFish shared primary checks wallet once');
        assert.equal(backupWallet, 0, 'TinyFish shared 429 prevents backup wallet probe');
        assert.equal(primaryBusiness, 1, 'TinyFish shared primary attempts business once');
        assert.equal(backupBusiness, 0, 'TinyFish shared 429 does not attempt backup business');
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
        recovered = true;
        now += 300_001;
        const reply = await health(host, 'tinyfish');
        assert.equal(reply.status, 200, 'TinyFish shared recovery health status');
        assert.ok(reply.json !== undefined, 'TinyFish shared recovery health JSON');
        assert.equal(reply.json.ok, true, 'TinyFish shared recovery succeeds');
        assert.equal(reply.json.keySlot, 1, 'TinyFish shared recovery reports slot 1');
        assert.equal(primaryWallet, 2, 'TinyFish shared recovery probes primary wallet once');
        assert.equal(backupWallet, 0, 'TinyFish shared recovery does not probe backup wallet');
        assert.equal(primaryBusiness, 2, 'TinyFish shared recovery attempts primary business once');
        assert.equal(backupBusiness, 0, 'TinyFish shared recovery does not attempt backup business');
        assert.equal(
          containsMarker([failed.text, paused.text, reply.text], markers),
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
