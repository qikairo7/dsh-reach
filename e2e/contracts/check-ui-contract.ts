#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { PROVIDER_IDS, providerEntry } from '../../src/catalog.ts';
import { DEFAULT_SETTINGS, SETTINGS_SPEC, resolveSettings } from '../../src/settings.ts';
import { createKeyResolver } from '../../src/credentials.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { ExaProvider } from '../../src/providers/exa.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { TinyFishProvider } from '../../src/providers/tinyfish.ts';
import { FirecrawlProvider } from '../../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../../src/providers/zhihu.ts';
import { HttpFetchProvider } from '../../src/providers/http.ts';
import { SLOT_QUOTA_PROVIDERS } from '../../src/quota.ts';
import type { RouteRequest, RouteResponse } from '../../src/trust.ts';
import { SETTINGS_STYLE } from '../../src/client/style.ts';
import { runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry, withRecordingFetch } from '../../scripts/gates-lib.ts';
import {
  auditLongErrorGeometry,
  checkLongErrorContainment,
  measureHoverTransition,
  type HoverVisualSample,
  type LongErrorGeometry,
} from '../ui-settings-behavior.ts';
import {
  addKeyOf as findAddKeyOf,
  anchorOf as anchorIn,
  fieldAnchors,
  findAll,
  findNode,
  loadClientDefinition,
  openSettingsPage,
  refusalOf,
  revealBackend,
  revealSetting,
  selectBackend,
  rowOf,
  saveOf as findSaveOf,
  settingsSection,
  stageEdit,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import type { ClientFixtureOptions, FixtureElement, FixtureNode, FixtureProps } from '../../scripts/helpers/client-fixture.ts';
import {
  c632CredentialSaveInFlight,
  c633CredentialSaveRefusalRecovery,
  checkSettingsProjection,
  editDuringAcceptedSave,
  editDuringBlockedSave,
  editDuringCleanSave,
  editDuringLostSave,
  editDuringRefusedSave,
  editSameKeyDuringAcceptedSave,
  englishVerifyReason,
  fenceAfterEmptySaveFollowsHostRevision,
  keySlotCap,
  partialKeySave,
  probeSignals,
} from './helpers/ui-cases.ts';
import type { ProviderSettings } from './provider-contract/lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const loadedDefinition = loadClientDefinition();
assert.ok(loadedDefinition, 'client definition must load');
const definition = loadedDefinition;
const { SETTINGS_UI, BACKENDS, CARDS } = definition;
const { invariant, asEntries } = createInvariantRegistry();

type ClickableFixtureNode = FixtureNode & { props: FixtureProps & { onClick: () => void } };
type ChangeableFixtureNode = FixtureNode & {
  props: FixtureProps & { onChange: (event: { target: { value?: string; checked?: boolean } }) => void };
};

function isClickable(node: FixtureNode | undefined): node is ClickableFixtureNode {
  return node !== undefined && typeof node.props.onClick === 'function';
}

function isChangeable(node: FixtureNode | undefined): node is ChangeableFixtureNode {
  return node !== undefined && typeof node.props.onChange === 'function';
}

function clickable(node: FixtureNode | undefined, message: string): ClickableFixtureNode {
  assert.ok(isClickable(node), message);
  return node;
}

function clickableMatch(
  node: FixtureElement | readonly FixtureElement[] | null | undefined,
  predicate: (entry: FixtureNode) => boolean,
  message: string,
): ClickableFixtureNode {
  return clickable(findNode(node, predicate), message);
}

function switchOf(
  node: FixtureElement | readonly FixtureElement[] | null | undefined,
  message = 'expected a clickable switch',
): ClickableFixtureNode {
  return clickableMatch(node, (entry) => entry.type === 'button' && entry.props?.role === 'switch', message);
}

function inputOf(
  node: FixtureElement | readonly FixtureElement[] | null | undefined,
  message = 'expected an input with an onChange handler',
): ChangeableFixtureNode {
  const input = findNode(node, (entry) => entry.type === 'input');
  assert.ok(isChangeable(input), message);
  return input;
}

function saveOf(tree: FixtureElement): ClickableFixtureNode {
  return clickable(findSaveOf(tree), 'the page must render a clickable Save button');
}

function addKeyOf(tree: FixtureElement, id: string): ClickableFixtureNode {
  return clickable(findAddKeyOf(tree, id), `${id} must render a clickable Add key button`);
}

function refusalTextOf(tree: FixtureElement): string {
  const refusal = refusalOf(tree);
  return refusal === undefined ? '' : textOf(refusal);
}

function clientSource() {
  return readdirSync(`${ROOT}/src/client`)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => readFileSync(`${ROOT}/src/client/${name}`, 'utf8'))
    .join('\n');
}

function report(problems: string[], message: string) {
  if (problems.length > 0) throw new Error(`${message} (${problems.slice(0, 8).join(' | ')})`);
}

function styleRule(selector: string): string {
  for (const match of SETTINGS_STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selectors = (match[1] ?? '').split(',').map((entry) => entry.trim());
    if (selectors.includes(selector)) return match[2] ?? '';
  }
  assert.fail(`style must define ${selector}`);
}

function styleRuleValue(selector: string, property: string): string | null {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = styleRule(selector).match(new RegExp(`(?:^|;)\\s*${escaped}\\s*:\\s*([^;]+)`, 'u'));
  return match?.[1]?.trim() ?? null;
}

function plainFromSandbox<T>(value: T): T;
function plainFromSandbox(value: undefined): undefined;
function plainFromSandbox<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as T);
}

async function open(options: ClientFixtureOptions = {}) {
  return openSettingsPage({ definition, section: settingsSection(), ...options });
}

interface HostRequest {
  readonly input: string;
  readonly body: unknown;
}

const mountHealthHost = () =>
  mountPlugin({
    config: {
      requestTimeoutMs: 2_000,
      searchMode: 'quality',
      firecrawlEnabled: true,
      firecrawlSearchEnabled: true,
      firecrawlBaseURL: 'https://api.firecrawl.dev',
      firecrawlNetworkMode: 'auto',
    },
    credentials: { resolve: async () => undefined },
  });

const jsonRecord = (raw: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(raw);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('route response must be a JSON object');
  return Object.fromEntries(Object.entries(value));
};

const wireHealthClient = (host: ReturnType<typeof mountPlugin>, hostRequests: HostRequest[], routeResponses: string[], label: string) => {
  const routeFetch: typeof fetch = async (input, init) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    let body: unknown;
    try {
      body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
    } catch {
      body = rawBody;
    }
    if (path === '/dsh-reach/tavily-confirmation') {
      return new Response(JSON.stringify({ confirmed: false, token: '' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    assert.equal(path, '/dsh-reach/health', `${label}: only the health route reaches the host`);
    hostRequests.push({ input: path, body });
    const route = host.routes.get('/dsh-reach/health');
    assert.ok(route !== undefined, `${label}: health route must be registered`);
    let status = 0;
    let raw = '';
    const request: RouteRequest = {
      method: init?.method ?? 'POST',
      headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(rawBody, 'utf8');
      },
    };
    const response: RouteResponse = {
      writeHead(code) {
        status = code;
      },
      end(payload) {
        raw = String(payload ?? '');
      },
    };
    await route.handler(request, response);
    routeResponses.push(raw);
    return new Response(raw, { status, headers: { 'content-type': 'application/json' } });
  };
  const client = loadClientDefinition({ fetch: routeFetch });
  assert.ok(client !== undefined, `${label}: client definition must load`);
  return client;
};

const clickVerify = async (page: Awaited<ReturnType<typeof open>>, label: string) => {
  const tree = await revealBackend(page, 'firecrawl');
  const action = findNode(tree, (entry) => entry.props?.['data-probe'] === 'firecrawl:search');
  assert.ok(action, `${label}: verify action must render`);
  const button = clickable(
    findNode(action, (entry) => entry.type === 'button'),
    `${label}: verify button must be clickable`,
  );
  assert.equal(button.props.disabled, false, `${label}: verify button must be enabled`);
  button.props.onClick();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const settled = await page.settle();
    const settledAction = findNode(settled, (entry) => entry.props?.['data-probe'] === 'firecrawl:search');
    assert.ok(settledAction, `${label}: verify action must remain rendered`);
    if (settledAction.props?.['data-state'] === 'error') {
      const status = findNode(settledAction, (entry) => entry.props?.role === 'status');
      assert.ok(status, `${label}: verify status must render`);
      return { settled, actual: textOf(status) };
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`${label}: failed verification state did not render`);
};

invariant('A18', async () => {
  const problems = [];
  for (const spec of SETTINGS_SPEC) {
    const role: string | undefined = 'role' in spec ? spec.role : undefined;
    if (role === undefined) continue;
    if (role !== 'credential-ref') problems.push(`${spec.key}: role ${role} is not a known role`);
    if (spec.kind !== 'string') problems.push(`${spec.key}: role credential-ref sits on a ${spec.kind} field`);
    if (typeof settingAt(spec.path) !== 'string') {
      problems.push(`${spec.key}: a credential reference must default to a name, not a key`);
    }
  }
  const canary = 'CANARY-SECRET-VALUE-9F3';
  const refs = Object.fromEntries(
    SETTINGS_SPEC.filter((spec) => spec.role === 'credential-ref').map((spec) => [
      settingAt(spec.path),
      { configured: true, masked: canary, value: canary, secret: canary },
    ]),
  );
  const page = await open({ credentialsDescribe: () => ({ ok: true, value: refs }) });
  const text = textOf(page.getTree());
  if (text.includes(canary)) problems.push('a credential value reached the rendered page');
  report(problems, 'a credential reference is a name on a string field, and the page never echoes the value');
});

invariant('A20', () => checkSettingsProjection(SETTINGS_UI));

invariant('C94', () => {
  const keys = [...SETTINGS_UI.map((row) => row.key)];
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  assert.deepEqual(duplicates, [], 'a duplicated row would render one field twice');
  const cards = new Set(CARDS.map((card) => card.id));
  const levels = new Set(['common', 'advanced']);
  const controls = new Set(['switch', 'number', 'text', 'menu', 'secret', 'checkgroup']);
  const broken = [...SETTINGS_UI]
    .filter(
      (row) =>
        !cards.has(row.card) ||
        !levels.has(row.level) ||
        !controls.has(row.control) ||
        (row.group !== null && typeof row.group !== 'string'),
    )
    .map((row) => row.key);
  assert.deepEqual(broken, [], 'a row with an unknown card, level, control or group cannot render');
});

invariant('A21', async () => {
  const tree = (await open()).getTree();
  const fields = findAll(tree, (entry) => typeof entry.props?.['data-field'] === 'string');
  const problems = [];
  const rendered = [...new Set(fields.map((entry) => String(entry.props['data-field'])))];
  const known = new Set(SETTINGS_SPEC.map((spec) => spec.key));
  for (const key of rendered.filter((key) => !known.has(key))) problems.push(`${key}: rendered without a declared field`);
  for (const key of rendered) {
    const anchors = fieldAnchors(tree, key);
    if (anchors.length !== 1) problems.push(`${key}: ${anchors.length} anchors`);
    const helps = findAll(
      anchors[0],
      (entry) =>
        entry.type === 'button' &&
        entry.props?.role === undefined &&
        entry.props?.onClick === undefined &&
        entry.props?.['aria-controls'] === undefined,
    );
    for (const help of helps) {
      if (typeof help.props?.['aria-label'] !== 'string' || help.props['aria-label'].trim() === '')
        problems.push(`${key}: a help button has no accessible name`);
    }
    const control =
      findNode(anchors[0], (entry) => entry.props?.role === 'switch' && /^Enable /u.test(String(entry.props?.['aria-label']))) ??
      findNode(anchors[0], (entry) => entry.type === 'input') ??
      findNode(anchors[0], (entry) => entry.type === 'button' && entry.props?.role !== 'switch');
    if (control === undefined) problems.push(`${key}: no observable control`);
  }
  report(problems, 'every rendered field owns one anchor, an observable control, and only named help buttons');
});

invariant('B11', () => {
  const problems = [];
  const required = [...clientSource().matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/gu)].map((match) => match[1]);
  for (const name of new Set(required)) {
    if (name !== 'react' && name !== '@deepseek-ai/dsh-client-ui-primitives') problems.push(`src/client requires ${name}`);
  }
  report(problems, 'the page uses the host module table only');
});

invariant('C64', () => {
  const problems = [];
  for (const file of ['assets/icon.png']) {
    const icon = readFileSync(`${ROOT}/${file}`);
    if (icon.length > 256 * 1024) problems.push(`${file}: over the 256 KiB host limit`);
  }
  report(problems, 'the package icon must stay inside the host size limit');
});

invariant('C112', () => {
  let definition: unknown;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value: unknown) {
          definition = value;
        },
      },
    },
    AbortSignal,
    fetch: globalThis.fetch,
  };
  const context = vm.createContext(sandbox);
  const source = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
  vm.runInContext(source, context);
  const first = definition;
  definition = undefined;
  vm.runInContext(source, context);
  assert.ok(
    first !== undefined && definition !== undefined,
    'loading the bundle twice in one realm must register the settings page both times',
  );
  report([], 'the client bundle reloads in the same realm without a lexical redeclaration');
});

invariant('C95', () => {
  const problems = [];
  const claimed = BACKENDS.flatMap((backend) => plainFromSandbox(backend.providers));
  const unique = new Set(claimed);
  for (const id of PROVIDER_IDS) if (!unique.has(id)) problems.push(`${id} is claimed by no row`);
  for (const id of unique) if (!(PROVIDER_IDS as readonly string[]).includes(id)) problems.push(`${id} is not a catalog provider`);
  if (claimed.length !== unique.size) problems.push('two rows claim the same provider id');
  if (plainFromSandbox(BACKENDS.find((backend) => backend.id === 'zhihu')?.providers)?.join() !== 'zhihu,zhihu-site') {
    problems.push('the zhihu row must claim both zhihu and its zhihu-site alias');
  }
  for (const backend of BACKENDS) {
    const matches = plainFromSandbox(backend.providers).every((id) => providerEntry(id) !== undefined);
    if (!matches) problems.push(`${backend.id} names a provider the catalog does not know`);
  }
  if (BACKENDS.some((backend) => backend.providers.length === 0)) problems.push('every backend row must claim at least one provider');
  report(problems, 'the union of the rows provider lists must be the catalog, each id claimed once');
});

invariant('C96', async () => {
  const problems = [];
  const probe = async (text: string) => {
    const page = await open();
    let tree = await revealSetting(page, 'defaultSearchOrder');
    inputOf(anchorIn(tree, 'defaultSearchOrder')).props.onChange({ target: { value: text } });
    tree = await page.settle();
    const invalid = findNode(anchorIn(tree, 'defaultSearchOrder'), (entry) => entry.type === 'p' && entry.props?.['data-invalid'] === true);
    return { page, tree, message: invalid === undefined ? '' : textOf(invalid) };
  };
  const unknown = await probe('foo,bar');
  if (unknown.message !== 'foo, bar is not a backend id.') problems.push(`unknown ids reported as ${JSON.stringify(unknown.message)}`);
  if (saveOf(unknown.tree).props.disabled !== true) problems.push('an unknown id must block the save');
  saveOf(unknown.tree).props.onClick();
  await unknown.page.settle();
  if (unknown.page.harness.formMutateCalls.length !== 0) problems.push('a blocked save reached the host');
  const partial = await probe('zhihu,foo');
  if (partial.message !== 'foo is not a backend id.')
    problems.push(`a known id beside an unknown one reported as ${JSON.stringify(partial.message)}`);
  const alias = await probe('zhihu, zhihu-site');
  if (alias.message !== '') problems.push(`the zhihu-site alias was rejected: ${JSON.stringify(alias.message)}`);
  const cased = await probe('Keenable');
  if (cased.message !== '') problems.push(`the page rejects ${JSON.stringify(cased.message)}, the resolver would have accepted it`);
  report(problems, 'an order field must name the ids it does not know and let the resolver normalise the ones it does');
});

invariant('C99', async () => {
  const settings = (): ProviderSettings => resolveSettings() as ProviderSettings;
  const resolveKey = async (): Promise<string | undefined> => undefined;
  const factories: Record<string, () => { ready(): Promise<boolean> }> = {
    anysearch: () => new AnySearchProvider({ settings, resolveKey }),
    keenable: () => new KeenableProvider({ settings, resolveKey }),
    tavily: () => new TavilyProvider({ settings, resolveKey }),
    firecrawl: () => new FirecrawlProvider({ settings, resolveKey }),
    tinyfish: () => new TinyFishProvider({ settings, resolveKey }),
    crawl4ai: () => new crawl4aiProvider({ settings, resolveKey }),
    zhihu: () => new ZhihuProvider({ settings, resolveKey }),
    'zhihu-site': () => new ZhihuSiteProvider({ settings, resolveKey }),
    exa: () => new ExaProvider({ settings, resolveKey }),
    http: () => new HttpFetchProvider({ settings }),
  };
  const problems = [];
  for (const backend of BACKENDS) {
    const providerId = plainFromSandbox(backend.providers)[0];
    if (providerId === undefined) continue;
    const provider = factories[providerId]?.();
    if (provider === undefined) {
      problems.push(`${backend.id}: no provider for ${providerId}`);
      continue;
    }
    const ready = await provider.ready();
    const keyless = backend.keyKind !== 'required';
    const keylessReady = keyless || backend.id === 'exa';
    if (ready !== keylessReady) problems.push(`${backend.id} says ${backend.keyKind} but ready() answered ${ready} without a credential`);
  }
  report(problems, 'the keyless badge on a row must be what the provider does without a credential');
});

invariant('C8', async () => {
  const problems = [];
  const order: string[] = [];
  const page = await open({
    credentialsDescribe: () => ({ ok: true, value: { CRAWL4AI_API_KEY: { configured: true, masked: 'c4_***' } } }),
    formMutate: () => {
      order.push('settings');
      return true;
    },
    setCredential: () => {
      order.push('credential');
      return { ok: true };
    },
  });
  let tree = await revealBackend(page, 'crawl4ai');
  addKeyOf(tree, 'crawl4ai').props.onClick();
  tree = await page.settle();
  inputOf(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0]).props.onChange({
    target: { value: 'fresh-key' },
  });
  tree = await page.settle();
  switchOf(anchorIn(tree, 'crawl4aiFetchEnabled')).props.onClick();
  tree = await page.settle();
  saveOf(tree).props.onClick();
  await page.settle();
  if (order.join() !== 'settings,credential') problems.push(`one save wrote ${JSON.stringify(order)}`);
  const refused = await open({
    credentialsDescribe: () => ({ ok: true, value: { CRAWL4AI_API_KEY: { configured: true, masked: 'c4_***' } } }),
    formMutate: () => false,
    setCredential: () => ({ ok: true }),
  });
  let refusedTree = await revealBackend(refused, 'crawl4ai');
  addKeyOf(refusedTree, 'crawl4ai').props.onClick();
  refusedTree = await refused.settle();
  inputOf(findAll(refusedTree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0]).props.onChange({
    target: { value: 'fresh-key' },
  });
  refusedTree = await refused.settle();
  switchOf(anchorIn(refusedTree, 'crawl4aiFetchEnabled')).props.onClick();
  refusedTree = await refused.settle();
  saveOf(refusedTree).props.onClick();
  await refused.settle();
  if (refused.harness.credentialSetCalls.length !== 0) problems.push('a refused settings write still wrote a key');
  if (refused.harness.credentialUnsetCalls.length !== 0) problems.push('a refused settings write still cleared a key');
  report(problems, 'one save writes the settings first; a refused settings write writes no key at all');
});

invariant('C100', async () => {
  const problems = [];
  const saved = await open();
  let tree = await stageEdit(saved);
  saveOf(tree).props.onClick();
  tree = await saved.settle();
  if (textOf(saveOf(tree)) !== 'Save') problems.push(`an accepted save left the button reading ${JSON.stringify(textOf(saveOf(tree)))}`);
  if (saveOf(tree).props.disabled !== true) problems.push('an accepted save left the button enabled');
  if (saved.harness.formMutateCalls.length !== 1) problems.push(`an accepted save wrote ${saved.harness.formMutateCalls.length} mutations`);
  const refused = await open({ formMutate: () => false });
  tree = await stageEdit(refused);
  saveOf(tree).props.onClick();
  tree = await refused.settle();
  const refusal = refusalOf(tree);
  if (refusal === undefined || !/refused the save/u.test(textOf(refusal))) problems.push('a refused save reported nothing');
  if (saveOf(tree).props.disabled !== false) problems.push('a refused save dropped the draft instead of keeping it saveable');
  const unreachable = await open({
    formMutate: () => {
      throw new Error('write failed');
    },
  });
  tree = await stageEdit(unreachable);
  saveOf(tree).props.onClick();
  tree = await unreachable.settle();
  const failure = refusalOf(tree);
  if (failure === undefined || !/Could not reach the host/u.test(textOf(failure)))
    problems.push('a wire failure was not reported as unreachable');
  if (saveOf(tree).props.disabled !== false) problems.push('a failed save dropped the draft instead of keeping it saveable');
  report(problems, 'the three save outcomes must each end the saving state and report themselves');
});

invariant('C101', async () => {
  const problems = [];
  const section = settingsSection();
  let attempts = 0;
  const refused = await open({
    section,
    formMutate: () => {
      attempts += 1;
      if (attempts > 1) return true;
      section.revision += 1;
      return false;
    },
  });
  let tree = await stageEdit(refused);
  saveOf(tree).props.onClick();
  tree = await refused.settle();
  switchOf(rowOf(tree, 'exa')).props.onClick();
  tree = await refused.settle();
  saveOf(tree).props.onClick();
  await refused.settle();
  if (refused.harness.formMutateCalls[0]?.expectedRevision !== 1)
    problems.push('the first save did not fence itself with the revision it started from');
  if (refused.harness.formMutateCalls[1]?.expectedRevision !== 2)
    problems.push('a refused save did not rebase on the revision the host now holds');
  let lost = 0;
  const unreachable = await open({
    formMutate: () => {
      lost += 1;
      if (lost > 1) return true;
      throw new Error('write failed');
    },
  });
  tree = await stageEdit(unreachable);
  saveOf(tree).props.onClick();
  tree = await unreachable.settle();
  switchOf(rowOf(tree, 'exa')).props.onClick();
  tree = await unreachable.settle();
  saveOf(tree).props.onClick();
  await unreachable.settle();
  if (unreachable.harness.formMutateCalls[1]?.expectedRevision !== 1)
    problems.push('a lost write guessed a new fence instead of keeping the old one');
  report(problems, 'a refused save rebases on the host revision, a lost write keeps its fence');
});

invariant('C102', async () => {
  const tree = (await open()).getTree();
  const problems = [];
  for (const backend of BACKENDS) {
    const row = rowOf(tree, backend.id);
    const status = findNode(row, (entry) => entry.props?.role === 'status');
    if (status === undefined) problems.push(`${backend.id}: no status word`);
    else if (textOf(status).trim() === '') problems.push(`${backend.id}: an empty status word`);
    if (typeof row.props['data-key-tier'] !== 'string') problems.push(`${backend.id}: no credential tier on the row`);
  }
  report(problems, 'every backend row states its state in words beside its switch');
});
invariant('C103', async () => {
  const problems = [];
  const fresh = await selectBackend(await open(), 'anysearch');
  const zhihuDefault = rowOf(fresh, 'zhihu');
  const zhihuStatus = findNode(zhihuDefault, (entry) => entry.props?.role === 'status');
  if (!/Key required/u.test(zhihuStatus === undefined ? '' : textOf(zhihuStatus)))
    problems.push('a required backend without credentials must say Key required');
  const warningTone = (node: FixtureElement) =>
    findNode(node, (entry) => String(entry.props?.className ?? '').includes('dshws-service-row-status-warning'));
  if (warningTone(zhihuDefault) === undefined) problems.push('a required backend without a key must wear the warning state');
  const anysearch = rowOf(fresh, 'anysearch');
  const anySearchHints = (tree: FixtureElement) => {
    const detail = findNode(tree, (entry) => entry.props?.['data-service-detail'] === 'anysearch');
    assert.ok(detail, 'selecting AnySearch must open its own service details');
    const action = findNode(detail, (entry) => entry.props?.['data-service-advanced-toggle'] === 'anysearch');
    if (!action || !textOf(action).includes('Keys and service parameters'))
      problems.push('the optional key must have a visible entry point');
    return findAll(detail, (entry) => entry.props?.className === 'dshws-service-hint').map((hint) => textOf(hint));
  };
  const publicHints = anySearchHints(fresh);
  if (
    !publicHints.some(
      (hint) =>
        hint.includes('Public access has rate limits') &&
        hint.includes('Keys and service parameters') &&
        hint.includes('Charges may apply'),
    )
  )
    problems.push('public AnySearch must explain rate limits, the key control and possible charges');
  const configured = await open({ credentialsDescribe: () => ({ ok: true, value: { ANYSEARCH_API_KEY: { configured: true } } }) });
  const accountHints = anySearchHints(await selectBackend(configured, 'anysearch'));
  if (
    !accountHints.some((hint) => hint.includes('use your account') && hint.includes('Charges depend on your plan')) ||
    accountHints.some((hint) => hint.includes('Public access has rate limits'))
  )
    problems.push('configured AnySearch must show account billing without the public access hint');
  if (warningTone(anysearch) !== undefined || findNode(anysearch, (entry) => entry.props?.['data-state'] === 'warning') !== undefined) {
    problems.push('an optional backend with its keyless route must not warn about a missing key');
  }
  report(problems, 'required backends warn until configured while optional keyless routes stay neutral');
});
invariant('C104', async () => {
  const page = await open();
  let tree = page.getTree();
  const problems = [];
  for (const backend of BACKENDS) {
    const row = rowOf(tree, backend.id);
    const switches = findAll(row, (entry) => entry.props?.role === 'switch');
    if (switches.length !== 1) problems.push(`${backend.id}: ${switches.length} enable switches on the row`);
  }
  const advancedToggle = findNode(tree, (entry) => entry.type === 'button' && entry.props?.['aria-controls'] === 'dsh-reach-advanced');
  if (advancedToggle === undefined) problems.push('the advanced settings have no summary toggle');
  else if (advancedToggle.props?.['aria-expanded'] !== true) {
    clickable(advancedToggle, 'the advanced settings toggle must be clickable').props.onClick();
    tree = await page.settle();
  }
  for (const card of CARDS.map((entry) => entry.id).filter((id) => id !== 'backends')) {
    const tab = findAll(
      tree,
      (entry) =>
        entry.props?.role === 'tab' &&
        String(entry.props?.id ?? '').startsWith('dsh-reach-advanced-tab-') &&
        String(entry.props?.['aria-controls'] ?? '').endsWith(`-${card}-panel`),
    )[0];
    if (tab === undefined) {
      problems.push(`card ${card} has no tab in the advanced settings`);
      continue;
    }
    if (tab.props?.['aria-selected'] !== true) {
      clickable(tab, 'the advanced card tab must be clickable').props.onClick();
      tree = await page.settle();
    }
    if (findNode(tree, (entry) => entry.props?.['data-card'] === card) === undefined)
      problems.push(`card ${card} does not render after its tab is selected`);
  }
  report(problems, 'every backend row carries one enable switch, and every advanced card is reachable by its tab');
});
invariant('C105', async () => {
  const page = await open();
  let tree = page.getTree();
  const problems = [];
  const modeField = anchorIn(tree, 'searchMode');
  const tablists = findAll(modeField, (entry) => entry.props?.role === 'tablist');
  if (tablists.length !== 1) problems.push(`searchMode: ${tablists.length} tablists`);
  const tabs = tablists.length === 1 ? findAll(tablists[0], (entry) => entry.props?.role === 'tab') : [];
  if (tabs.length !== 3) problems.push(`searchMode: ${tabs.length} mode tabs`);
  const selected = tabs.filter((entry) => entry.props?.['aria-selected'] === true);
  if (selected.length !== 1) problems.push(`searchMode: ${selected.length} selected tabs`);
  const controls = tabs.map((entry) => entry.props?.['aria-controls']);
  if (controls.some((value) => typeof value !== 'string') || new Set(controls).size !== tabs.length) {
    problems.push('searchMode tabs must own distinct controlled panels');
  }
  const alternative = tabs.find((entry) => entry !== selected[0]);
  if (alternative === undefined) problems.push('searchMode has no alternative tab to activate');
  else {
    clickable(alternative, 'the alternative search mode tab must be clickable').props.onClick();
    tree = await page.settle();
    const changed = findAll(
      anchorIn(tree, 'searchMode'),
      (entry) => entry.props?.role === 'tab' && entry.props?.['aria-selected'] === true,
    );
    if (changed.length !== 1 || changed[0].props?.['aria-controls'] !== alternative.props?.['aria-controls']) {
      problems.push('activating a mode tab did not move the selected state');
    }
    if (saveOf(tree).props.disabled !== false) problems.push('activating a mode tab staged no saveable draft');
  }
  if (findAll(tree, (entry) => entry.props?.['data-field'] === 'cloudFetchEnabled').length > 0)
    problems.push('fetch access is already controlled by each service');
  const fetchMode = anchorIn(tree, 'fetchMode');
  const notice = findAll(fetchMode, (entry) => entry.props?.['data-fetch-policy'] === 'true');
  if (notice.length !== 1 || !/public URLs/i.test(textOf(notice[0]))) problems.push('the fetch mode must explain which links can be sent');
  report(problems, 'search and fetch modes are available without a separate cloud permission switch');
});

invariant('C548', async () => {
  const page = await open();
  const visibleDetails = (tree: FixtureElement) =>
    findAll(
      tree,
      (entry) =>
        typeof entry.props?.['data-service-detail'] === 'string' && entry.props?.['aria-hidden'] !== true && entry.props?.inert !== true,
    ).map((entry) => entry.props['data-service-detail']);
  const pressedChoices = (tree: FixtureElement) =>
    findAll(
      tree,
      (entry) => typeof entry.props?.['data-service-choice'] === 'string' && String(entry.props?.['aria-pressed']) === 'true',
    ).map((entry) => entry.props['data-service-choice']);
  let tree = await selectBackend(page, 'anysearch');
  if (visibleDetails(tree).join() !== 'anysearch' || pressedChoices(tree).join() !== 'anysearch')
    throw new Error(`selecting anysearch showed ${visibleDetails(tree).join(',')}`);
  tree = await selectBackend(page, 'keenable');
  if (visibleDetails(tree).join() !== 'keenable' || pressedChoices(tree).join() !== 'keenable')
    throw new Error(`selecting keenable left ${visibleDetails(tree).join(',')}`);
  report([], 'selecting one service shows only its detail');
});
invariant('C549', async () => {
  const page = await open();
  let tree = await selectBackend(page, 'keenable');
  const detailsOf = (node: FixtureElement) =>
    findAll(node, (entry) => typeof entry.props?.['data-service-detail'] === 'string')
      .map((entry) => entry.props['data-service-detail'])
      .join();
  const before = switchOf(rowOf(tree, 'keenable')).props['aria-checked'];
  const detailsBefore = detailsOf(tree);
  switchOf(rowOf(tree, 'keenable')).props.onClick();
  tree = await page.settle();
  const after = switchOf(rowOf(tree, 'keenable')).props['aria-checked'];
  if (after === before) throw new Error('the backend switch did not change state');
  if (detailsBefore !== 'keenable' || detailsOf(tree) !== detailsBefore)
    throw new Error('the backend switch changed which service detail is shown');
  report([], 'each service switch changes only that service state and leaves the shown detail alone');
});
invariant('C550', async () => {
  const page = await open();
  let tree = await selectBackend(page, 'keenable');
  const detailOf = (node: FixtureElement) => findNode(node, (entry) => entry.props?.['data-service-detail'] === 'keenable');
  const groupOf = (node: FixtureElement) => findNode(detailOf(node), (entry) => entry.props?.['data-service-advanced'] === 'keenable');
  const group = groupOf(tree);
  assert.ok(group, 'keenable must render an advanced group');
  const toggles = findAll(
    group,
    (entry) =>
      entry.type === 'button' &&
      entry.props?.['data-service-advanced-toggle'] === 'keenable' &&
      typeof entry.props?.['aria-controls'] === 'string',
  );
  if (toggles.length !== 1) throw new Error(`keenable advanced uses ${toggles.length} controlled disclosures`);
  const field = SETTINGS_UI.find((row) => row.group === 'backend:keenable' && row.level === 'advanced' && row.key !== 'keenableApiKeyEnv');
  assert.ok(field, 'keenable must declare an advanced field');
  clickable(toggles[0], 'keenable must render a clickable advanced disclosure').props.onClick();
  tree = await page.settle();
  const openGroup = groupOf(tree);
  assert.ok(openGroup, 'keenable must keep its advanced group open');
  const openToggles = findAll(
    openGroup,
    (entry) =>
      entry.type === 'button' &&
      entry.props?.['data-service-advanced-toggle'] === 'keenable' &&
      typeof entry.props?.['aria-controls'] === 'string',
  );
  if (openToggles.length !== 1 || openToggles[0].props?.['aria-expanded'] !== true)
    throw new Error('the advanced disclosure did not report its open state');
  const controlled = findNode(tree, (entry) => entry.props?.id === openToggles[0].props?.['aria-controls']);
  if (
    controlled === undefined ||
    controlled.props?.['data-service-advanced-panel'] !== 'keenable' ||
    controlled.props?.['aria-hidden'] === true ||
    controlled.props?.inert === true
  ) {
    throw new Error('the advanced disclosure did not expose its controlled body');
  }
  if (fieldAnchors(openGroup, field.key).length !== 1) throw new Error(`${field.key} did not appear after opening advanced`);
  report([], 'service advanced settings use one disclosure and expose their fields only when open');
});
invariant('C551', async () => {
  const section = settingsSection();
  const page = await open({ section });
  let tree = page.getTree();
  const keenableSwitch = () => switchOf(rowOf(tree, 'keenable'));
  const initial = keenableSwitch().props['aria-checked'];
  keenableSwitch().props.onClick();
  tree = await page.settle();
  if (saveOf(tree).props.disabled !== false) throw new Error('an unsaved switch left Save disabled');
  tree = await page.remount();
  if (saveOf(tree).props.disabled !== true) throw new Error('a remount kept an abandoned draft');
  if (keenableSwitch().props['aria-checked'] !== initial) throw new Error('a remount changed the stored switch value');
  if (page.harness.formMutateCalls.length !== 0) throw new Error('a discarded draft reached the host');
  keenableSwitch().props.onClick();
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const saved = keenableSwitch().props['aria-checked'];
  tree = await page.remount();
  if (keenableSwitch().props['aria-checked'] !== saved) throw new Error('a saved switch value did not survive remount');
  if (saveOf(tree).props.disabled !== true) throw new Error('a saved switch left a stale draft after remount');
  report([], 'leaving the page discards an unsaved draft and remounting preserves a saved value');
});

invariant('C108', async () => {
  const tree = (await open()).getTree();
  const problems = [];
  const optional = BACKENDS.filter((backend) => backend.keyKind === 'optional');
  if (optional.length === 0) problems.push('no optional backend to check');
  for (const backend of optional) {
    const text = textOf(rowOf(tree, backend.id));
    if (!/No key/u.test(text)) problems.push(`${backend.id}: no keyless wording`);
    if (text.includes('匿名可用')) problems.push(`${backend.id}: the row promises anonymous access`);
  }
  const none = BACKENDS.filter((backend) => backend.keyKind === 'none');
  for (const backend of none) {
    if (findAll(rowOf(tree, backend.id), (entry) => entry.props?.['data-key-block'] === backend.id).length !== 0) {
      problems.push(`${backend.id}: a keyless backend must not render a credential block`);
    }
  }
  report(problems, 'the optional tier says it may be limited and never promises anonymous access');
});

invariant('C109', async () => {
  const page = await open();
  const problems = [];
  for (const backend of BACKENDS) {
    const tree = await selectBackend(page, backend.id);
    const detail = findNode(tree, (entry) => entry.props?.['data-service-detail'] === backend.id);
    const actions = detail === undefined ? undefined : findAll(detail, (entry) => entry.props?.['data-backend-actions'] === backend.id)[0];
    if (actions === undefined) {
      problems.push(`${backend.id}: no action row`);
      continue;
    }
    const probes = findAll(actions, (entry) => typeof entry.props?.['data-probe'] === 'string');
    const labels = probes.map((entry) => textOf(findNode(entry, (child) => child.type === 'button') ?? entry));
    const probe = labels.filter((label) => label.startsWith('Verify '));
    if (backend.canVerify !== true) {
      if (probe.length !== 0) problems.push(`${backend.id}: a row that cannot be probed offers ${probe[0]}`);
      continue;
    }
    if (probes.length === 0) problems.push(`${backend.id}: no verify controls`);
    if (probe.length !== probes.length) problems.push(`${backend.id}: a probe control is not labelled Verify`);
  }
  report(problems, 'the verify button is named for the capability it probes');
});
invariant('C110', async () => {
  const tree = (await open()).getTree();
  const problems = [];
  for (const backend of BACKENDS) {
    const logo = String(backend.logo ?? '');
    if (!logo.startsWith('<svg')) problems.push(`${backend.id}: no inlined mark`);
    if (!/viewBox=/u.test(logo)) problems.push(`${backend.id}: the mark has no viewBox`);
    if (/https?:\/\//u.test(logo)) problems.push(`${backend.id}: the mark reaches the network`);
    if (/<link\b|<script\b/u.test(logo)) problems.push(`${backend.id}: the mark is not a self-contained drawing`);
    const wrapper = findNode(rowOf(tree, backend.id), (entry) => {
      const html = entry.props?.dangerouslySetInnerHTML;
      return (
        entry.props?.['aria-hidden'] === 'true' &&
        typeof html === 'object' &&
        html !== null &&
        '__html' in html &&
        html.__html === backend.logo
      );
    });
    if (wrapper === undefined) problems.push(`${backend.id}: the mark does not render`);
    else if (wrapper.props['aria-hidden'] !== 'true') problems.push(`${backend.id}: the mark is not hidden from assistive tech`);
  }
  report(problems, 'every backend row draws one inlined, aria-hidden mark that arrives with the page');
});

invariant('C111', async () => {
  const problems = [];
  const baseline = { CRAWL4AI_API_KEY: { configured: true } };
  const stageKey = async (page: Awaited<ReturnType<typeof open>>) => {
    const revealed = await revealBackend(page, 'crawl4ai');
    addKeyOf(revealed, 'crawl4ai').props.onClick();
    const tree = await page.settle();
    inputOf(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0]).props.onChange({
      target: { value: 'fresh-key' },
    });
    return page.settle();
  };
  const warned = (tree: FixtureElement) =>
    findNode(tree, (entry) => typeof entry.props?.['data-message'] === 'string' && /changed elsewhere/u.test(textOf(entry)));

  const fenced = await open({ credentialsDescribe: () => ({ ok: true, value: baseline }) });
  let tree = await stageKey(fenced);
  saveOf(tree).props.onClick();
  tree = await fenced.settle();
  if (fenced.harness.credentialSetCalls.length !== 1)
    problems.push(`a save over an unchanged store wrote ${fenced.harness.credentialSetCalls.length} keys`);
  if (fenced.harness.credentialSetCalls[0]?.[0] !== 'CRAWL4AI_API_KEY_2') problems.push('a fenced save wrote the wrong reference');
  if (warned(tree) !== undefined) problems.push('a save over an unchanged store warned about a change that did not happen');

  let live: Record<string, { configured: boolean }> = { ...baseline };
  const blocked = await open({ credentialsDescribe: () => ({ ok: true, value: live }) });
  tree = await stageKey(blocked);
  switchOf(anchorIn(tree, 'crawl4aiFetchEnabled')).props.onClick();
  tree = await blocked.settle();
  live = { CRAWL4AI_API_KEY: { configured: false } };
  saveOf(tree).props.onClick();
  tree = await blocked.settle();
  if (blocked.harness.credentialSetCalls.length !== 0) problems.push('a save behind a broken fence still wrote a key');
  if (blocked.harness.credentialUnsetCalls.length !== 0) problems.push('a save behind a broken fence still cleared a key');
  if (warned(tree) === undefined) problems.push('a save behind a broken fence said nothing');
  const kept = findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0], (entry) => entry.type === 'input');
  if (kept === undefined || kept.props.value !== 'fresh-key') problems.push('a save behind a broken fence dropped the draft');
  if (blocked.harness.formMutateCalls.length !== 1)
    problems.push('a blocked credential save stopped before the settings write, so the settings were dropped');
  live = { ...baseline };
  saveOf(tree).props.onClick();
  tree = await blocked.settle();
  const stale = findAll(tree, (entry) => typeof entry.props?.['data-message'] === 'string' && /changed elsewhere/u.test(textOf(entry)));
  if (stale.length !== 0) problems.push(`a recovered save left ${stale.length} stale key warnings on the rows`);

  const settings = await open({ credentialsDescribe: () => ({ ok: true, value: baseline }) });
  tree = await stageKey(settings);
  switchOf(anchorIn(tree, 'crawl4aiFetchEnabled')).props.onClick();
  tree = await settings.settle();
  saveOf(tree).props.onClick();
  tree = await settings.settle();
  if (settings.harness.credentialSetCalls.length !== 1) problems.push('a settings-only change elsewhere blocked the key write');
  if (warned(tree) !== undefined) problems.push('a settings-only change elsewhere warned about a credential change');

  let orphaned: Record<string, { configured: boolean }> = {
    CRAWL4AI_API_KEY: { configured: true },
    ORPHAN_API_KEY: { configured: true },
  };
  const orphan = await open({ credentialsDescribe: () => ({ ok: true, value: orphaned }) });
  tree = await stageKey(orphan);
  orphaned = { CRAWL4AI_API_KEY: { configured: true }, ORPHAN_API_KEY: { configured: false } };
  saveOf(tree).props.onClick();
  tree = await orphan.settle();
  if (orphan.harness.credentialSetCalls.length !== 0) problems.push('a save behind an unowned drift still wrote a key');
  const orphanNote = findNode(tree, (entry) => entry.props?.['data-key-conflict'] === true);
  if (orphanNote === undefined || !/changed elsewhere/u.test(textOf(orphanNote)))
    problems.push('a save behind an unowned drift said nothing');
  const keptOrphan = findNode(
    findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0],
    (entry) => entry.type === 'input',
  );
  if (keptOrphan === undefined || keptOrphan.props.value !== 'fresh-key') problems.push('a save behind an unowned drift dropped the draft');

  let unreadable = false;
  const blind = await open({ credentialsDescribe: () => (unreadable ? { ok: false } : { ok: true, value: {} }) });
  tree = await stageKey(blind);
  unreadable = true;
  saveOf(tree).props.onClick();
  tree = await blind.settle();
  if (blind.harness.credentialSetCalls.length !== 0) problems.push('a save that could not re-read the store still wrote a key');
  if (blind.harness.credentialUnsetCalls.length !== 0) problems.push('a save that could not re-read the store still cleared a key');
  const blindNote = findNode(tree, (entry) => entry.props?.['data-key-conflict'] === true);
  if (blindNote === undefined || !/Could not confirm/u.test(textOf(blindNote)))
    problems.push('a save that could not re-read the store said nothing');
  const keptBlind = findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0], (entry) => entry.type === 'input');
  if (keptBlind === undefined || keptBlind.props.value !== 'fresh-key')
    problems.push('a save that could not re-read the store dropped the draft');

  let stored: Record<string, { configured: boolean }> = { CRAWL4AI_API_KEY: { configured: true } };
  let failedOnce = false;
  const retryWrite = await open({
    credentialsDescribe: () => ({ ok: true, value: stored }),
    setCredential: (ref) => {
      if (ref === 'CRAWL4AI_API_KEY_3' && !failedOnce) {
        failedOnce = true;
        return { ok: false };
      }
      stored = { ...stored, [ref]: { configured: true } };
      return { ok: true };
    },
  });
  tree = await revealBackend(retryWrite, 'crawl4ai');
  addKeyOf(tree, 'crawl4ai').props.onClick();
  tree = await retryWrite.settle();
  addKeyOf(tree, 'crawl4ai').props.onClick();
  tree = await retryWrite.settle();
  for (const [slot, value] of [
    [2, 'key-two'],
    [3, 'key-three'],
  ] as Array<[number, string]>) {
    inputOf(findAll(tree, (entry) => entry.props?.['data-secret'] === `crawl4ai:${slot}`)[0]).props.onChange({
      target: { value },
    });
    tree = await retryWrite.settle();
  }
  saveOf(tree).props.onClick();
  tree = await retryWrite.settle();
  saveOf(tree).props.onClick();
  tree = await retryWrite.settle();
  if (retryWrite.harness.credentialSetCalls.length !== 3)
    problems.push(`a retry after a partial write made ${retryWrite.harness.credentialSetCalls.length} set calls instead of 3`);
  if (warned(tree) !== undefined) problems.push('a retry after a partial write was blocked by its own earlier write');

  let clearable: Record<string, { configured: boolean }> = {
    CRAWL4AI_API_KEY: { configured: true },
    CRAWL4AI_API_KEY_2: { configured: true },
  };
  let unsetFailedOnce = false;
  const retryClear = await open({
    credentialsDescribe: () => ({ ok: true, value: clearable }),
    unsetCredential: (ref) => {
      if (ref === 'CRAWL4AI_API_KEY_2' && !unsetFailedOnce) {
        unsetFailedOnce = true;
        return { ok: false };
      }
      const next = { ...clearable };
      delete next[ref];
      clearable = next;
      return { ok: true };
    },
  });
  const clearTree = await revealBackend(retryClear, 'crawl4ai');
  const marks = findAll(clearTree, (entry) => entry.type === 'button' && textOf(entry) === 'Remove');
  assert.equal(marks.length, 2, 'each configured Crawl4AI key must offer Remove');
  for (const mark of marks) clickable(mark, 'each Remove control must be clickable').props.onClick();
  tree = await retryClear.settle();
  saveOf(tree).props.onClick();
  tree = await retryClear.settle();
  saveOf(tree).props.onClick();
  tree = await retryClear.settle();
  if (retryClear.harness.credentialUnsetCalls.length !== 3)
    problems.push(`a retry after a partial clear made ${retryClear.harness.credentialUnsetCalls.length} unset calls instead of 3`);
  if (warned(tree) !== undefined) problems.push('a retry after a partial clear was blocked by its own earlier clear');

  report(problems, 'a key save re-reads the credentials and stops before writing when another page moved one');
});

invariant('C621', async () => {
  const referencePattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;
  const badReference = 'bad-name';
  const invalidShortEnglish = 'Invalid reference name.';
  const invalidEnglish = 'Start with a letter or underscore and use only letters, digits, and underscores. Leave blank to use the default.';
  const invalidChinese = '以英文字母或下划线开头，只能包含英文字母、数字和下划线。留空使用默认名称。';
  const problems: string[] = [];
  const record = (name: string, issues: string[]) => {
    if (issues.length > 0) problems.push(`${name}: ${issues.join('; ')}`);
  };
  const describeWith = (configured: ReadonlySet<string>) => (refs: string[]) => {
    if (refs.some((ref) => !referencePattern.test(ref))) return { ok: false };
    return {
      ok: true,
      value: Object.fromEntries(refs.filter((ref) => configured.has(ref)).map((ref) => [ref, { configured: true }])),
    };
  };
  const invalidDescribe = (page: Awaited<ReturnType<typeof open>>) =>
    page.harness.credentialsDescribeCalls.some((refs) =>
      refs.some((ref) => !referencePattern.test(ref) || ref === badReference || ref.startsWith(`${badReference}_`)),
    );
  const openAdvanced = async (page: Awaited<ReturnType<typeof open>>, id: string) => {
    let tree = await revealBackend(page, id);
    const panel = findNode(tree, (entry) => entry.props?.['data-service-advanced-panel'] === id);
    if (panel?.props.inert === true) {
      clickable(
        findNode(tree, (entry) => entry.props?.['data-service-advanced-toggle'] === id),
        `${id} must expose an advanced settings toggle`,
      ).props.onClick();
      tree = await page.settle();
    }
    return tree;
  };
  const fieldError = (tree: FixtureElement, key: string) => {
    const node = findNode(anchorIn(tree, key), (entry) => entry.type === 'p' && entry.props?.['data-invalid'] === true);
    return node === undefined ? '' : textOf(node);
  };
  const credentialBlockOf = (tree: FixtureElement, id: string) => findNode(tree, (entry) => entry.props?.['data-key-block'] === id);
  const configuredBlock = (tree: FixtureElement, id: string) => {
    const block = credentialBlockOf(tree, id);
    return block !== undefined && textOf(block).includes('Configured');
  };
  const credentialWrites = (page: Awaited<ReturnType<typeof open>>) =>
    page.harness.credentialSetCalls.length + page.harness.credentialUnsetCalls.length;
  const setField = async (page: Awaited<ReturnType<typeof open>>, key: string, value: string) => {
    inputOf(anchorIn(page.getTree(), key)).props.onChange({ target: { value } });
    return page.settle();
  };

  {
    const issues: string[] = [];
    const page = await open({ credentialsDescribe: describeWith(new Set()) });
    await openAdvanced(page, 'tinyfish');
    await setField(page, 'tinyfishApiKeyEnv', '9bad');
    await setField(page, 'tinyfishApiKeyEnv', 'bad-');
    let tree = await setField(page, 'tinyfishApiKeyEnv', badReference);
    const message = fieldError(tree, 'tinyfishApiKeyEnv');
    if (message !== invalidEnglish) issues.push(`English error was ${JSON.stringify(message)}`);
    if (saveOf(tree).props.disabled !== true) issues.push('Save stayed enabled');
    await openAdvanced(page, 'tavily');
    tree = await setField(page, 'tavilyBaseURL', 'https://api.example.invalid');
    if (saveOf(tree).props.disabled !== true) issues.push('another edit made the invalid draft saveable');
    saveOf(tree).props.onClick();
    await page.settle();
    if (page.harness.formMutateCalls.length !== 0) issues.push('settings mutation ran');
    if (credentialWrites(page) !== 0) issues.push('credential writes ran');
    if (invalidDescribe(page)) issues.push('invalid reference reached credentials.describe');
    if (issues.length > 0) record('A-en', issues);
  }

  {
    const issues: string[] = [];
    const page = await open({ locale: 'zh', credentialsDescribe: describeWith(new Set()) });
    await openAdvanced(page, 'tinyfish');
    const tree = await setField(page, 'tinyfishApiKeyEnv', badReference);
    const message = fieldError(tree, 'tinyfishApiKeyEnv');
    if (message !== invalidChinese) issues.push(`Chinese error was ${JSON.stringify(message)}`);
    if (saveOf(tree).props.disabled !== true) issues.push('Save stayed enabled');
    if (issues.length > 0) record('A-zh', issues);
  }

  {
    const issues: string[] = [];
    const page = await open({
      section: settingsSection({ tinyfishApiKeyEnv: badReference }),
      credentialsDescribe: describeWith(new Set(['ANYSEARCH_API_KEY'])),
    });
    let tree = await openAdvanced(page, 'tinyfish');
    const message = fieldError(tree, 'tinyfishApiKeyEnv');
    if (message !== invalidEnglish) issues.push(`stored error was ${JSON.stringify(message)}`);
    const tinyfishBlock = credentialBlockOf(tree, 'tinyfish');
    if (tinyfishBlock === undefined) issues.push('TinyFish credential block was missing');
    else {
      const blockText = textOf(tinyfishBlock);
      if (!blockText.includes(invalidShortEnglish)) issues.push('invalid reference block lacked the short notice');
      if (blockText.includes(invalidEnglish)) issues.push('invalid reference block repeated the full guidance');
      if (findAll(tinyfishBlock, (entry) => typeof entry.props?.['data-secret'] === 'string').length !== 0)
        issues.push('invalid reference rendered key slots');
      if (findNode(tinyfishBlock, (entry) => entry.type === 'button' && textOf(entry) === 'Add key') !== undefined)
        issues.push('invalid reference kept Add key');
    }
    tree = await openAdvanced(page, 'anysearch');
    if (!configuredBlock(tree, 'anysearch')) issues.push('other service lost its configured state');
    if (textOf(tree).includes('The credential status could not be read')) issues.push('page showed a credential read failure');
    if (page.harness.formMutateCalls.length !== 0 || credentialWrites(page) !== 0) issues.push('opening the page wrote data');
    if (invalidDescribe(page)) issues.push('stored invalid reference reached credentials.describe');
    if (issues.length > 0) record('B', issues);
  }

  {
    const issues: string[] = [];
    const section = settingsSection({ tinyfishApiKeyEnv: badReference });
    const page = await open({ section, credentialsDescribe: describeWith(new Set(['ANYSEARCH_API_KEY'])) });
    let tree = page.getTree();
    switchOf(rowOf(tree, 'keenable')).props.onClick();
    tree = await page.settle();
    if (saveOf(tree).props.disabled !== false) issues.push('stored invalid reference blocked another service');
    saveOf(tree).props.onClick();
    await page.settle();
    const mutations = page.harness.formMutateCalls;
    const operation = mutations[0]?.ops[0];
    if (
      mutations.length !== 1 ||
      mutations[0]?.ops.length !== 1 ||
      operation?.op !== 'set' ||
      operation.path.join('.') !== 'keenableEnabled' ||
      operation.value !== false
    )
      issues.push('other-service save sent unexpected settings operations');
    if (credentialWrites(page) !== 0) issues.push('other-service save wrote credentials');
    if (section.value.tinyfishApiKeyEnv !== badReference) issues.push('stored invalid reference was rewritten');
    await page.remount();
    tree = await openAdvanced(page, 'tinyfish');
    if (fieldError(tree, 'tinyfishApiKeyEnv') !== invalidEnglish) issues.push('stored invalid reference lost its error');
    if (invalidDescribe(page)) issues.push('invalid reference reached credentials.describe');
    if (issues.length > 0) record('C', issues);
  }

  {
    const issues: string[] = [];
    const valid = await open({ credentialsDescribe: describeWith(new Set()) });
    await openAdvanced(valid, 'tinyfish');
    let tree = await setField(valid, 'tinyfishApiKeyEnv', 'CUSTOM_TINYFISH_KEY');
    if (fieldError(tree, 'tinyfishApiKeyEnv') !== '') issues.push('valid custom reference was rejected');
    if (saveOf(tree).props.disabled !== false) issues.push('valid custom reference disabled Save');
    addKeyOf(tree, 'tinyfish').props.onClick();
    tree = await valid.settle();
    const slotTwo = findAll(tree, (entry) => entry.props?.['data-secret'] === 'tinyfish:2')[0];
    if (slotTwo === undefined) issues.push('valid custom reference did not offer slot 2');
    else {
      inputOf(slotTwo).props.onChange({ target: { value: 'synthetic-slot-two' } });
      tree = await valid.settle();
      saveOf(tree).props.onClick();
      await valid.settle();
    }
    const validOperation = valid.harness.formMutateCalls[0]?.ops[0];
    if (
      valid.harness.formMutateCalls.length !== 1 ||
      validOperation?.op !== 'set' ||
      validOperation.path.join('.') !== 'tinyfishApiKeyEnv' ||
      validOperation.value !== 'CUSTOM_TINYFISH_KEY'
    )
      issues.push('valid custom reference did not save');
    const setCalls = valid.harness.credentialSetCalls;
    if (setCalls.length !== 1 || setCalls[0]?.[0] !== 'CUSTOM_TINYFISH_KEY_2' || setCalls[0]?.[1] !== 'synthetic-slot-two')
      issues.push('valid custom reference did not keep slot 2 writes');

    const section = settingsSection();
    const blank = await open({ section, credentialsDescribe: describeWith(new Set(['TINYFISH_API_KEY'])) });
    await openAdvanced(blank, 'tinyfish');
    tree = await setField(blank, 'tinyfishApiKeyEnv', '   ');
    if (fieldError(tree, 'tinyfishApiKeyEnv') !== '') issues.push('blank reference was rejected');
    if (saveOf(tree).props.disabled !== false) issues.push('blank reference disabled Save');
    saveOf(tree).props.onClick();
    await blank.settle();
    const blankOperation = blank.harness.formMutateCalls[0]?.ops[0];
    if (
      blank.harness.formMutateCalls.length !== 1 ||
      blankOperation?.op !== 'unset' ||
      blankOperation.path.join('.') !== 'tinyfishApiKeyEnv'
    )
      issues.push('blank reference did not send unset');
    if (credentialWrites(blank) !== 0) issues.push('blank reference wrote credentials');
    section.value = { ...section.value, tinyfishApiKeyEnv: 'TINYFISH_API_KEY' };
    blank.harness.notify();
    await blank.settle();
    tree = await openAdvanced(blank, 'tinyfish');
    if (inputOf(anchorIn(tree, 'tinyfishApiKeyEnv')).props.value !== 'TINYFISH_API_KEY')
      issues.push('host fallback to the default reference was not shown');
    const restoredBlock = credentialBlockOf(tree, 'tinyfish');
    if (restoredBlock === undefined || findNode(restoredBlock, (entry) => typeof entry.props?.['data-secret'] === 'string') === undefined)
      issues.push('host fallback did not restore the default key slot');

    const missingSection = settingsSection({ tinyfishEnabled: false });
    const missing = await open({ section: missingSection, credentialsDescribe: describeWith(new Set()) });
    tree = missing.getTree();
    switchOf(rowOf(tree, 'tinyfish')).props.onClick();
    tree = await missing.settle();
    if (saveOf(tree).props.disabled !== false) issues.push('missing key blocked enabling TinyFish');
    saveOf(tree).props.onClick();
    await missing.settle();
    const missingOperation = missing.harness.formMutateCalls[0]?.ops[0];
    if (
      missing.harness.formMutateCalls.length !== 1 ||
      missingOperation?.op !== 'set' ||
      missingOperation.path.join('.') !== 'tinyfishEnabled' ||
      missingOperation.value !== true
    )
      issues.push('missing key did not save only the enable switch');
    if (credentialWrites(missing) !== 0) issues.push('missing key save wrote credentials');
    if (issues.length > 0) record('D', issues);
  }

  {
    const issues: string[] = [];
    const configured = new Set(['ANYSEARCH_API_KEY', 'VALID_KEENABLE_KEY']);
    const section = settingsSection();
    const page = await open({ section, credentialsDescribe: describeWith(configured) });
    let tree = await openAdvanced(page, 'anysearch');
    if (!configuredBlock(tree, 'anysearch')) issues.push('initial AnySearch state was missing');
    section.value = { ...section.value, keenableApiKeyEnv: '9-bad' };
    page.harness.notify();
    await page.settle();
    tree = await openAdvanced(page, 'keenable');
    if (fieldError(tree, 'keenableApiKeyEnv') !== invalidEnglish) issues.push('hot invalid reference showed no error');
    tree = await openAdvanced(page, 'anysearch');
    if (!configuredBlock(tree, 'anysearch')) issues.push('hot invalid reference cleared another service');
    if (invalidDescribe(page)) issues.push('hot invalid reference reached credentials.describe');
    section.value = { ...section.value, keenableApiKeyEnv: 'VALID_KEENABLE_KEY' };
    page.harness.notify();
    await page.settle();
    tree = await openAdvanced(page, 'keenable');
    if (fieldError(tree, 'keenableApiKeyEnv') !== '') issues.push('hot valid reference kept its error');
    if (!configuredBlock(tree, 'keenable')) issues.push('hot valid reference did not read the new credential');
    if (!page.harness.credentialsDescribeCalls.flat().includes('VALID_KEENABLE_KEY'))
      issues.push('hot valid reference was not sent to credentials.describe');
    if (issues.length > 0) record('E', issues);
  }

  {
    const issues: string[] = [];
    const invalid = '9BAD-REF';
    const valid = 'DSH_REACH_34_VALID_REF';
    const previousInvalid = process.env[invalid];
    const previousValid = process.env[valid];
    try {
      process.env[invalid] = 'synthetic-env-invalid';
      process.env[valid] = 'synthetic-env-valid';
      const hostCalls: string[] = [];
      const resolver = createKeyResolver({
        credentials: {
          resolve: async (reference) => {
            hostCalls.push(String(reference));
            return { value: 'synthetic-host', source: 'file' };
          },
        },
      });
      const direct = await resolver(invalid);
      const all = await resolver.all(invalid);
      const detailed = resolver.resolveDetailed === undefined ? undefined : await resolver.resolveDetailed(invalid);
      if (direct !== undefined || all.length !== 0 || detailed !== undefined || hostCalls.length !== 0)
        issues.push('invalid reference reached the host or environment fallback');
      const fromHost = await resolver(valid);
      if (fromHost !== 'synthetic-host' || hostCalls.join(',') !== valid) issues.push('valid reference no longer reaches the host');
      const fromEnvironment = await createKeyResolver({})(valid);
      if (fromEnvironment !== 'synthetic-env-valid') issues.push('valid reference no longer uses the environment fallback');
    } finally {
      if (previousInvalid === undefined) delete process.env[invalid];
      else process.env[invalid] = previousInvalid;
      if (previousValid === undefined) delete process.env[valid];
      else process.env[valid] = previousValid;
    }
    if (issues.length > 0) record('runtime', issues);
  }

  report(problems, 'credential references must stay valid without disturbing other services');
});

invariant('C123', async () => {
  const page = await open({ formMutate: () => false });
  let tree = await revealSetting(page, 'qualityMaxEngines');
  const editInput = () => inputOf(anchorIn(tree, 'qualityMaxEngines'));
  const stored = editInput().props.value;
  editInput().props.onChange({ target: { value: '3' } });
  tree = await page.settle();
  assert.ok(
    findNode(anchorIn(tree, 'qualityMaxEngines'), (entry) => entry.props?.['data-overridden'] === true) !== undefined,
    'the edit must stage a draft before the refused save',
  );
  saveOf(tree).props.onClick();
  tree = await page.settle();
  assert.ok(refusalOf(tree) !== undefined, 'a refused save must show the failure banner before the remount can test it');
  tree = await page.remount();
  if (refusalOf(tree) !== undefined) throw new Error('the failure banner survived a remount, so it belongs to the previous page instance');
  if (saveOf(tree).props.disabled !== true) throw new Error('a remounted page with an empty draft must keep Save disabled');
  if (editInput().props.value !== stored) throw new Error(`a remounted page kept the draft value ${editInput().props.value}`);
  report([], 'the failure banner and the draft both end with the page instance that showed them');
});

invariant('C124', async () => {
  const page = await open();
  let tree = await revealSetting(page, 'qualityMaxEngines');
  const integerSpecs = SETTINGS_SPEC.filter(
    (spec) =>
      spec.kind === 'number' &&
      (spec.coerce === 'positive-integer' || spec.coerce === 'non-negative-integer') &&
      fieldAnchors(tree, spec.key).length === 1,
  );
  const decimalSpec = SETTINGS_SPEC.find(
    (spec) => spec.kind === 'number' && spec.coerce === 'ratio' && fieldAnchors(tree, spec.key).length === 1,
  );
  const problems = [];
  const editInputOf = (key: string) => inputOf(anchorIn(tree, key));
  const invalidNodeOf = (key: string) =>
    findNode(anchorIn(tree, key), (entry) => entry.type === 'p' && entry.props?.['data-invalid'] === true);
  const invalidOf = (key: string) => invalidNodeOf(key) !== undefined;
  const modeFor = (key: string) => {
    const row = SETTINGS_UI.find((entry) => entry.key === key);
    return row?.group === 'quality' && key.startsWith('fast') ? 'fast' : 'quality';
  };
  for (const spec of integerSpecs) {
    tree = await revealSetting(page, spec.key, modeFor(spec.key));
    editInputOf(spec.key).props.onChange({ target: { value: '2.5' } });
    tree = await page.settle();
    const invalidNode = invalidNodeOf(spec.key);
    if (invalidNode === undefined) problems.push(`${spec.key}: 2.5 carried no invalid mark`);
    else if (textOf(invalidNode) !== 'Enter a whole number.') {
      problems.push(`${spec.key}: 2.5 reported ${JSON.stringify(textOf(invalidNode))}`);
    }
    if (saveOf(tree).props.disabled !== true) problems.push(`${spec.key}: 2.5 left Save enabled`);
    editInputOf(spec.key).props.onChange({ target: { value: '3' } });
    tree = await page.settle();
    if (invalidOf(spec.key)) problems.push(`${spec.key}: 3 stayed invalid`);
    if (saveOf(tree).props.disabled !== false) problems.push(`${spec.key}: 3 left Save disabled`);
  }
  if (decimalSpec !== undefined) {
    tree = await revealSetting(page, decimalSpec.key);
    editInputOf(decimalSpec.key).props.onChange({ target: { value: '0.5' } });
    tree = await page.settle();
    if (invalidOf(decimalSpec.key)) problems.push(`${decimalSpec.key}: an integer rerun rejected a decimal field`);
  }
  const beyondSafe = integerSpecs.find((spec) => spec.max === undefined);
  if (beyondSafe !== undefined) {
    tree = await revealSetting(page, beyondSafe.key, modeFor(beyondSafe.key));
    editInputOf(beyondSafe.key).props.onChange({ target: { value: '1e21' } });
    tree = await page.settle();
    if (!invalidOf(beyondSafe.key)) problems.push(`${beyondSafe.key}: 1e21 is not a safe integer and stayed valid`);
    if (saveOf(tree).props.disabled !== true) problems.push(`${beyondSafe.key}: 1e21 left Save enabled`);
    editInputOf(beyondSafe.key).props.onChange({ target: { value: '3' } });
    tree = await page.settle();
    if (invalidOf(beyondSafe.key)) problems.push(`${beyondSafe.key}: 3 stayed invalid`);
  }
  report(problems, 'every integer field must reject 2.5 in the page and accept a whole number');
});

invariant('C125', async () => {
  const refused = await open({ formMutate: () => false });
  let tree = await stageEdit(refused);
  saveOf(tree).props.onClick();
  tree = await refused.settle();
  const refusedText = refusalTextOf(tree);
  if (!/refused the save/u.test(refusedText)) throw new Error(`a plain refusal reported ${JSON.stringify(refusedText)}`);
  if (/changed elsewhere/u.test(refusedText)) throw new Error('a plain refusal claimed the settings changed elsewhere');
  const section = settingsSection();
  const conflicted = await open({
    section,
    formMutate: () => {
      section.revision += 1;
      return false;
    },
  });
  tree = await stageEdit(conflicted);
  saveOf(tree).props.onClick();
  tree = await conflicted.settle();
  const conflictText = refusalTextOf(tree);
  if (!/changed elsewhere/u.test(conflictText)) throw new Error(`a revision conflict reported ${JSON.stringify(conflictText)}`);
  report([], 'a plain refusal never claims a conflict, and a stale write says the settings changed elsewhere');
});

invariant('C440', editDuringAcceptedSave);
invariant('C441', editDuringCleanSave);
invariant('C442', editDuringRefusedSave);
invariant('C443', editDuringLostSave);
invariant('C444', editDuringBlockedSave);
invariant('C445', editSameKeyDuringAcceptedSave);
invariant('C446', fenceAfterEmptySaveFollowsHostRevision);
invariant('C632', c632CredentialSaveInFlight);
invariant('C633', c633CredentialSaveRefusalRecovery);

invariant('C193', partialKeySave);
invariant('C194', probeSignals);
invariant('C195', keySlotCap);
invariant('C196', englishVerifyReason);

invariant('C627', async () => {
  type Locale = 'en' | 'zh';
  type VerifyKind = 'generic' | 'anonymous' | 'proxy' | 'rateLimited' | 'server';
  interface VerifyScenario {
    readonly name: string;
    readonly providerId: string;
    readonly keyed: boolean;
    readonly kind: VerifyKind;
    readonly status: string;
    readonly message: string;
  }

  const expectedCopy: Record<Locale, Record<VerifyKind, (status: string) => string>> = {
    en: {
      generic: (status) =>
        `Verify failed: The service rejected the request (HTTP ${status}). Check your access permissions. If you use an API key, make sure it is still valid.`,
      anonymous: (status) =>
        `Verify failed: The upstream service rejected the anonymous request (HTTP ${status}). If you use a VPN or proxy, check Firecrawl routing rules or use another provider.`,
      proxy: (status) =>
        `Verify failed: Firecrawl rejected the anonymous request from a suspected VPN or proxy exit (HTTP ${status}). Check Firecrawl routing rules or use another provider.`,
      rateLimited: (status) => `Verify failed: Rate limited (HTTP ${status}). Try again later.`,
      server: (status) => `Verify failed: Provider temporarily unavailable (HTTP ${status}). Try again later.`,
    },
    zh: {
      generic: (status) => `验证失败：服务拒绝了请求（HTTP ${status}）。请检查访问权限。如果使用了 Key，也请确认它仍然有效。`,
      anonymous: (status) =>
        `验证失败：上游服务拒绝了匿名请求（HTTP ${status}）。如使用 VPN 或代理，请检查 Firecrawl 的分流规则，或改用其他来源。`,
      proxy: (status) =>
        `验证失败：Firecrawl 疑似判定当前为 VPN 或代理出口，拒绝了匿名请求（HTTP ${status}）。请检查 Firecrawl 的分流规则，或改用其他来源。`,
      rateLimited: (status) => `验证失败：触发限流（HTTP ${status}），请稍后重试`,
      server: (status) => `验证失败：Provider 暂时不可用（HTTP ${status}），请稍后重试`,
    },
  };
  const scenarios: readonly VerifyScenario[] = [
    {
      name: 'AnySearch keyless HTTP 401',
      providerId: 'anysearch',
      keyed: false,
      kind: 'generic',
      status: '401',
      message: 'AnySearch search failed (HTTP 401)',
    },
    {
      name: 'AnySearch keyless HTTP 403',
      providerId: 'anysearch',
      keyed: false,
      kind: 'generic',
      status: '403',
      message: 'AnySearch search failed (HTTP 403)',
    },
    {
      name: 'Exa keyless HTTP 401',
      providerId: 'exa',
      keyed: false,
      kind: 'generic',
      status: '401',
      message: 'Exa search failed (HTTP 401)',
    },
    {
      name: 'Exa keyless HTTP 403',
      providerId: 'exa',
      keyed: false,
      kind: 'generic',
      status: '403',
      message: 'Exa search failed (HTTP 403)',
    },
    {
      name: 'Firecrawl generic anonymous HTTP 401',
      providerId: 'firecrawl',
      keyed: false,
      kind: 'generic',
      status: '401',
      message: 'Firecrawl search failed (HTTP 401)',
    },
    {
      name: 'Firecrawl generic anonymous HTTP 403',
      providerId: 'firecrawl',
      keyed: false,
      kind: 'generic',
      status: '403',
      message: 'Firecrawl search failed (HTTP 403)',
    },
    {
      name: 'TinyFish required key HTTP 401',
      providerId: 'tinyfish',
      keyed: true,
      kind: 'generic',
      status: '401',
      message: 'TinyFish search failed (HTTP 401)',
    },
    {
      name: 'TinyFish required key HTTP 403',
      providerId: 'tinyfish',
      keyed: true,
      kind: 'generic',
      status: '403',
      message: 'TinyFish search failed (HTTP 403)',
    },
    {
      name: 'Firecrawl anonymous HTTP 403',
      providerId: 'firecrawl',
      keyed: false,
      kind: 'anonymous',
      status: '403',
      message: 'Firecrawl search failed: the upstream service rejected the anonymous request (HTTP 403)',
    },
    {
      name: 'Firecrawl proxy HTTP 403',
      providerId: 'firecrawl',
      keyed: false,
      kind: 'proxy',
      status: '403',
      message: 'Firecrawl search failed: the upstream service rejected the anonymous request from a suspected VPN or proxy exit (HTTP 403)',
    },
    {
      name: 'Firecrawl HTTP 429',
      providerId: 'firecrawl',
      keyed: false,
      kind: 'rateLimited',
      status: '429',
      message: 'Firecrawl search rate limited (HTTP 429)',
    },
    {
      name: 'Firecrawl HTTP 503',
      providerId: 'firecrawl',
      keyed: false,
      kind: 'server',
      status: '503',
      message: 'Firecrawl search failed (HTTP 503)',
    },
  ];
  const locales: readonly Locale[] = ['en', 'zh'];
  const problems: string[] = [];

  for (const scenario of scenarios) {
    for (const locale of locales) {
      const requests: Array<{ readonly input: string; readonly body: unknown }> = [];
      const definition = loadClientDefinition({
        fetch: (input, init) => {
          const raw = typeof init?.body === 'string' ? init.body : '';
          let body: unknown;
          try {
            body = JSON.parse(raw);
          } catch {
            body = raw;
          }
          requests.push({ input: String(input), body });
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ok: false,
                providerId: scenario.providerId,
                code: scenario.kind === 'rateLimited' ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR',
                message: scenario.message,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          );
        },
      });
      assert.ok(definition, `C627 ${scenario.name} ${locale}: client definition must load`);
      const page = await open({
        definition,
        locale,
        section: settingsSection({ searchMode: 'quality', tinyfishEnabled: true }),
        credentialsDescribe: () => ({
          ok: true,
          value: scenario.keyed ? { TINYFISH_API_KEY: { configured: true } } : {},
        }),
      });
      const tree = await revealBackend(page, scenario.providerId);
      const probeId = `${scenario.providerId}:search`;
      const action = findNode(tree, (entry) => entry.props?.['data-probe'] === probeId);
      const button = findNode(action, (entry) => entry.type === 'button');
      const click = button?.props?.onClick;
      if (button === undefined || button.props?.disabled !== false || click === undefined) {
        problems.push(`${scenario.name} ${locale}: verify button was unavailable`);
        continue;
      }
      click();
      const settled = await page.settle();
      const settledAction = findNode(settled, (entry) => entry.props?.['data-probe'] === probeId);
      const status = findNode(settledAction, (entry) => entry.props?.role === 'status');
      const actual = status === undefined ? '' : textOf(status);
      const expected = expectedCopy[locale][scenario.kind](scenario.status);
      if (actual !== expected) {
        problems.push(`${scenario.name} ${locale}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
      if (requests.length !== 1) {
        problems.push(`${scenario.name} ${locale}: verify made ${requests.length} host requests`);
        continue;
      }
      const request = requests[0];
      if (request === undefined) {
        problems.push(`${scenario.name} ${locale}: host request was not recorded`);
        continue;
      }
      if (request.input !== '/dsh-reach/health') {
        problems.push(`${scenario.name} ${locale}: verify reached ${JSON.stringify(request.input)}`);
      }
      const expectedRequest = { providerId: scenario.providerId, capability: 'search' };
      if (JSON.stringify(request.body) !== JSON.stringify(expectedRequest)) {
        problems.push(
          `${scenario.name} ${locale}: verify sent ${JSON.stringify(request.body)} instead of ${JSON.stringify(expectedRequest)}`,
        );
      }
    }
  }

  report(
    problems,
    'generic 401/403 feedback states access status without inventing an expired credential, while specific failures keep their cause',
  );
});

invariant('C631', async () => {
  type Locale = 'en' | 'zh';
  interface HostRequest {
    readonly input: string;
    readonly body: unknown;
  }
  interface QuotaView {
    readonly state: unknown;
    readonly text: string;
    readonly button: ClickableFixtureNode;
  }

  const token = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const responseJson = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const statuses = [401, 403, 429, 502, 503] as const;
  type QuotaStatus = (typeof statuses)[number];
  const expectedCopy: Record<Locale, Record<QuotaStatus, string>> = {
    en: {
      401: 'Usage could not be read: The service rejected the request (HTTP 401). Check your access permissions. If you use an API key, make sure it is still valid.',
      403: 'Usage could not be read: The service rejected the request (HTTP 403). Check your access permissions. If you use an API key, make sure it is still valid.',
      429: 'Usage could not be read: Rate limited (HTTP 429). Try again later.',
      502: 'Usage could not be read: Provider temporarily unavailable (HTTP 502). Try again later.',
      503: 'Usage could not be read: Provider temporarily unavailable (HTTP 503). Try again later.',
    },
    zh: {
      401: '额度读取失败：服务拒绝了请求（HTTP 401）。请检查访问权限。如果使用了 Key，也请确认它仍然有效。',
      403: '额度读取失败：服务拒绝了请求（HTTP 403）。请检查访问权限。如果使用了 Key，也请确认它仍然有效。',
      429: '额度读取失败：触发限流（HTTP 429），请稍后重试',
      502: '额度读取失败：Provider 暂时不可用（HTTP 502），请稍后重试',
      503: '额度读取失败：Provider 暂时不可用（HTTP 503），请稍后重试',
    },
  };
  const genericUnavailable: Record<Locale, string> = {
    en: 'Quota unavailable for this slot',
    zh: '这个槽位的额度暂不可用',
  };
  const genericUnknown: Record<Locale, string> = {
    en: 'Unknown',
    zh: '未知',
  };
  const mountHost = (reference: string, secret: string) =>
    mountPlugin({
      config: {
        requestTimeoutMs: 2_000,
        keenableEnabled: true,
        keenableApiKeyEnv: reference,
        keenableBaseURL: 'https://api.keenable.ai',
        keenableNetworkMode: 'auto',
      },
      credentials: { resolve: async (name) => (name === reference ? { value: secret } : undefined) },
    });
  const wireClient = (host: ReturnType<typeof mountPlugin>, hostRequests: HostRequest[]) => {
    const routeFetch: typeof fetch = async (input, init) => {
      const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      let body: unknown;
      try {
        body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
      } catch {
        body = rawBody;
      }
      hostRequests.push({ input: path, body });
      const route = host.routes.get('/dsh-reach/quotas');
      assert.ok(route !== undefined, 'Keenable UI quota route must be registered');
      let status = 0;
      let raw = '';
      const request: RouteRequest = {
        method: init?.method ?? 'POST',
        headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(rawBody, 'utf8');
        },
      };
      const response: RouteResponse = {
        writeHead(code) {
          status = code;
        },
        end(payload) {
          raw = String(payload ?? '');
        },
      };
      await route.handler(request, response);
      return new Response(raw, { status, headers: { 'content-type': 'application/json' } });
    };
    const client = loadClientDefinition({ fetch: routeFetch });
    assert.ok(client !== undefined, 'Keenable UI client definition must load');
    return client;
  };
  const quotaView = (tree: FixtureElement, providerId: string, label: string): QuotaView => {
    const slot = findNode(tree, (entry) => entry.props?.['data-quota-slot'] === `${providerId}:0`);
    assert.ok(slot !== undefined, `${label}: quota slot must render`);
    const statusNode = findNode(slot, (entry) => entry.props?.role === 'status');
    assert.ok(statusNode !== undefined, `${label}: quota status must render`);
    const button = clickable(
      findNode(slot, (entry) => entry.type === 'button'),
      `${label}: quota button must be clickable`,
    );
    return { state: slot.props?.['data-state'], text: textOf(statusNode), button };
  };
  const clickQuota = async (page: Awaited<ReturnType<typeof open>>, providerId: string, label: string) => {
    const before = quotaView(page.getTree(), providerId, `${label} before click`);
    assert.equal(before.button.props.disabled, false, `${label}: quota button must be enabled`);
    before.button.props.onClick();
    return quotaView(await page.settle(), providerId, `${label} after click`);
  };
  const assertNoLeak = (text: string, needles: readonly string[], label: string) => {
    for (const needle of needles) {
      assert.equal(text.includes(needle), false, `${label}: must not reflect upstream content`);
    }
  };
  const assertBillingCalls = (
    calls: readonly { url: string; method: string; headers: RequestInit['headers'] }[],
    secret: string,
    count: number,
    label: string,
  ) => {
    assert.equal(calls.length, count, `${label}: upstream request count ${calls.length}, expected ${count}`);
    for (const call of calls) {
      assert.equal(call.url, 'https://api.keenable.ai/v1/billing', `${label}: official billing endpoint`);
      assert.equal(call.method, 'GET', `${label}: billing method`);
      const headers = new Headers(call.headers);
      assert.equal(headers.get('x-api-key'), secret, `${label}: configured slot credential is sent`);
      assert.equal(headers.has('authorization'), false, `${label}: Keenable uses its billing header`);
    }
  };
  const assertHostRequests = (requests: readonly HostRequest[], count: number, label: string) => {
    assert.equal(requests.length, count, `${label}: public quota route requests ${requests.length}, expected ${count}`);
    for (const request of requests) {
      assert.equal(request.input, '/dsh-reach/quotas', `${label}: public quota route path`);
      assert.deepEqual(request.body, { providerIds: ['keenable'], slot: 1 }, `${label}: public quota route payload`);
    }
  };

  for (const locale of ['zh', 'en'] as const) {
    for (const status of statuses) {
      const secret = token('TASK56_UI_KEY');
      const bodyMarker = token('TASK56_UI_BODY');
      const urlMarker = `https://${token('task56uiurl').toLowerCase()}.invalid/${token('path').toLowerCase()}`;
      const reference = token('DSH_REACH_56_UI_REF').toUpperCase();
      const label = `Keenable UI ${locale} HTTP ${status} independent state`;
      const host = mountHost(reference, secret);
      const hostRequests: HostRequest[] = [];
      const client = wireClient(host, hostRequests);
      const page = await open({
        definition: client,
        locale,
        credentialsDescribe: () => ({ ok: true, value: { KEENABLE_API_KEY: { configured: true } } }),
      });
      await revealBackend(page, 'keenable');
      assert.equal(hostRequests.length, 0, `${label}: opening settings must not query quota`);
      const run = await withRecordingFetch(() => clickQuota(page, 'keenable', label), {
        responder: () =>
          responseJson(
            {
              error: `forged HTTP 200 expired key ${bodyMarker}`,
              detail: `${secret} ${urlMarker}`,
            },
            status,
          ),
      });
      assertBillingCalls(run.calls, secret, 1, label);
      assertHostRequests(hostRequests, 1, label);
      assert.equal(run.value.state, 'error', `${label}: error state`);
      assert.equal(run.value.text, expectedCopy[locale][status], `${label}: exact localized feedback`);
      assertNoLeak(run.value.text, [bodyMarker, secret, urlMarker, 'forged HTTP 200'], label);
    }

    {
      const secret = token('TASK56_UI_CACHE_KEY');
      const reference = token('DSH_REACH_56_UI_CACHE_REF').toUpperCase();
      const firstMarker = token('TASK56_UI_CACHE_FIRST');
      const expiryMarker = token('TASK56_UI_CACHE_EXPIRY');
      const urlMarker = `https://${token('task56uicacheurl').toLowerCase()}.invalid/${token('path').toLowerCase()}`;
      const label = `Keenable UI ${locale} same-root cache`;
      let fakeNow = 1_800_000_000_000;
      const mountAtFakeClock = () => {
        const realDateNow = Date.now;
        Date.now = () => fakeNow;
        try {
          return mountHost(reference, secret);
        } finally {
          Date.now = realDateNow;
        }
      };
      const host = mountAtFakeClock();
      const hostRequests: HostRequest[] = [];
      const client = wireClient(host, hostRequests);
      const page = await open({
        definition: client,
        locale,
        credentialsDescribe: () => ({ ok: true, value: { KEENABLE_API_KEY: { configured: true } } }),
      });
      await revealBackend(page, 'keenable');
      assert.equal(hostRequests.length, 0, `${label}: opening settings must not query quota`);
      let upstreamIndex = 0;
      const run = await withRecordingFetch(
        async () => {
          fakeNow = 1_800_000_000_000;
          const first = await clickQuota(page, 'keenable', `${label} first`);
          fakeNow = 1_800_000_002_999;
          const cached = await clickQuota(page, 'keenable', `${label} cached`);
          fakeNow = 1_800_000_003_000;
          const expired = await clickQuota(page, 'keenable', `${label} expired`);
          return { first, cached, expired };
        },
        {
          responder: () => {
            const index = upstreamIndex;
            upstreamIndex += 1;
            return index === 0
              ? responseJson({ message: firstMarker }, 401)
              : responseJson({ message: `${expiryMarker} ${urlMarker}` }, 503);
          },
        },
      );
      assertBillingCalls(run.calls, secret, 2, label);
      assertHostRequests(hostRequests, 3, label);
      assert.equal(run.value.first.state, 'error', `${label}: first click error state`);
      assert.equal(run.value.cached.state, 'error', `${label}: cached click error state`);
      assert.equal(run.value.expired.state, 'error', `${label}: expired click error state`);
      assert.equal(run.value.first.text, expectedCopy[locale][401], `${label}: first click exact feedback`);
      assert.equal(run.value.cached.text, expectedCopy[locale][401], `${label}: cached click exact feedback`);
      assert.equal(run.value.expired.text, expectedCopy[locale][503], `${label}: expired click exact feedback`);
      assert.equal(run.value.cached.text, run.value.first.text, `${label}: cache hit shows the same feedback`);
      assert.equal(run.value.expired.text === run.value.first.text, false, `${label}: cache expiry uses the new response`);
      for (const [index, view] of [run.value.first, run.value.cached, run.value.expired].entries()) {
        assertNoLeak(view.text, [firstMarker, expiryMarker, secret, urlMarker, 'forged HTTP 200'], `${label} view ${index}`);
      }
    }

    const reasonCases: readonly {
      readonly name: string;
      readonly providerId: 'keenable' | 'tavily';
      readonly reference: string;
      readonly reason: (marker: string) => string;
      readonly expected: string;
    }[] = [
      {
        name: 'Keenable arbitrary reason',
        providerId: 'keenable',
        reference: 'KEENABLE_API_KEY',
        reason: (marker) => `upstream ${marker}`,
        expected: genericUnavailable[locale],
      },
      {
        name: 'Keenable forged HTTP reason',
        providerId: 'keenable',
        reference: 'KEENABLE_API_KEY',
        reason: (marker) => `Keenable billing failed (HTTP 401). Check the API key and permissions, then try again. ${marker}`,
        expected: genericUnavailable[locale],
      },
      {
        name: 'non-Keenable arbitrary reason',
        providerId: 'tavily',
        reference: 'TAVILY_API_KEY',
        reason: (marker) => `upstream ${marker}`,
        expected: genericUnknown[locale],
      },
    ];
    for (const reasonCase of reasonCases) {
      const marker = token('TASK56_REASON_MARKER');
      const requests: HostRequest[] = [];
      const label = `C631 ${locale} ${reasonCase.name}`;
      const client = loadClientDefinition({
        fetch: async (input, init) => {
          const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const rawBody = typeof init?.body === 'string' ? init.body : '';
          let body: unknown;
          try {
            body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
          } catch {
            body = rawBody;
          }
          requests.push({ input: path, body });
          if (path === '/dsh-reach/tavily-confirmation') {
            return responseJson({ confirmed: false, token: '' }, 200);
          }
          return responseJson(
            {
              ok: true,
              providers: {
                [reasonCase.providerId]: {
                  ok: false,
                  providerId: reasonCase.providerId,
                  slot: 1,
                  scope: reasonCase.providerId === 'keenable' ? 'organization' : 'account',
                  status: 'unavailable',
                  reason: reasonCase.reason(marker),
                  freeEligible: false,
                },
              },
            },
            200,
          );
        },
      });
      assert.ok(client !== undefined, `${label}: client definition must load`);
      const page = await open({
        definition: client,
        locale,
        credentialsDescribe: () => ({ ok: true, value: { [reasonCase.reference]: { configured: true } } }),
      });
      await revealBackend(page, reasonCase.providerId);
      const view = await clickQuota(page, reasonCase.providerId, label);
      const quotaRequests = requests.filter((request) => request.input === '/dsh-reach/quotas');
      assert.equal(quotaRequests.length, 1, `${label}: one public quota request`);
      assert.deepEqual(quotaRequests[0]?.body, { providerIds: [reasonCase.providerId], slot: 1 }, `${label}: public quota payload`);
      assert.equal(view.state, 'error', `${label}: error state`);
      assert.equal(view.text, reasonCase.expected, `${label}: exact safe fallback`);
      assertNoLeak(view.text, [marker, 'HTTP 401', 'Check the API key'], label);
    }
  }
});

invariant('C636', async () => {
  type Locale = 'en' | 'zh';
  type Capability = 'search' | 'fetch';
  type ExpectedKind = 'paused' | 'zhihuQuota' | 'tinyfishBalance' | 'httpAuth' | 'httpRateLimited' | 'generic';
  interface HealthScenario {
    readonly name: string;
    readonly backendId: string;
    readonly probeKey: string;
    readonly requestProviderId: string;
    readonly capability: Capability;
    readonly responseProviderId: string;
    readonly code: string;
    readonly message: (marker: string) => string;
    readonly expected: ExpectedKind;
    readonly status?: string;
  }

  const pausedMessage =
    'DSH-Reach paused verification after an earlier request failed. No new search or fetch request was sent. Try again later.';
  const zhihuQuotaMessage =
    'DSH-Reach could not confirm available free quota for Zhihu. No search request was sent. Check your quota or try again later.';
  const tinyfishBalanceMessage =
    'DSH-Reach could not confirm an available TinyFish balance. No search or fetch request was sent. Check your balance or try again later.';
  const expectedCopy: Record<Locale, Record<ExpectedKind, (status: string) => string>> = {
    en: {
      paused: () =>
        'Verify failed: DSH-Reach paused verification after an earlier request failed. No new search or fetch request was sent. Try again later.',
      zhihuQuota: () =>
        'Verify failed: DSH-Reach could not confirm available free quota for Zhihu. No search request was sent. Check your quota or try again later.',
      tinyfishBalance: () =>
        'Verify failed: DSH-Reach could not confirm an available TinyFish balance. No search or fetch request was sent. Check your balance or try again later.',
      httpAuth: (status) =>
        `Verify failed: The service rejected the request (HTTP ${status}). Check your access permissions. If you use an API key, make sure it is still valid.`,
      httpRateLimited: (status) => `Verify failed: Rate limited (HTTP ${status}). Try again later.`,
      generic: () => 'Verify failed. Check the network and try again.',
    },
    zh: {
      paused: () => '验证失败：DSH-Reach 此前请求失败后已在本机暂停验证。本次未发送新的搜索或抓取请求。请稍后再试。',
      zhihuQuota: () => '验证失败：DSH-Reach 无法确认知乎当前有可用的免费额度。本次未发送搜索请求。请查看额度或稍后再试。',
      tinyfishBalance: () => '验证失败：DSH-Reach 无法确认 TinyFish 当前有可用余额。本次未发送搜索或抓取请求。请查看余额或稍后再试。',
      httpAuth: (status) => `验证失败：服务拒绝了请求（HTTP ${status}）。请检查访问权限。如果使用了 Key，也请确认它仍然有效。`,
      httpRateLimited: (status) => `验证失败：触发限流（HTTP ${status}），请稍后重试`,
      generic: () => '验证失败，请检查网络后重试。',
    },
  };
  const scenarios: readonly HealthScenario[] = [
    {
      name: 'Zhihu global local pause',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu:search',
      requestProviderId: 'zhihu',
      capability: 'search',
      responseProviderId: 'zhihu',
      code: 'WEB_RATE_LIMITED',
      message: () => pausedMessage,
      expected: 'paused',
    },
    {
      name: 'Zhihu site local pause',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu-site:search',
      requestProviderId: 'zhihu-site',
      capability: 'search',
      responseProviderId: 'zhihu-site',
      code: 'WEB_RATE_LIMITED',
      message: () => pausedMessage,
      expected: 'paused',
    },
    {
      name: 'TinyFish search local pause',
      backendId: 'tinyfish',
      probeKey: 'tinyfish:search',
      requestProviderId: 'tinyfish',
      capability: 'search',
      responseProviderId: 'tinyfish',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => pausedMessage,
      expected: 'paused',
    },
    {
      name: 'TinyFish fetch local pause',
      backendId: 'tinyfish',
      probeKey: 'tinyfish:fetch',
      requestProviderId: 'tinyfish',
      capability: 'fetch',
      responseProviderId: 'tinyfish',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => pausedMessage,
      expected: 'paused',
    },
    {
      name: 'Zhihu global free quota unconfirmed',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu:search',
      requestProviderId: 'zhihu',
      capability: 'search',
      responseProviderId: 'zhihu',
      code: 'WEB_RATE_LIMITED',
      message: () => zhihuQuotaMessage,
      expected: 'zhihuQuota',
    },
    {
      name: 'Zhihu site free quota unconfirmed',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu-site:search',
      requestProviderId: 'zhihu-site',
      capability: 'search',
      responseProviderId: 'zhihu-site',
      code: 'WEB_RATE_LIMITED',
      message: () => zhihuQuotaMessage,
      expected: 'zhihuQuota',
    },
    {
      name: 'TinyFish search balance unconfirmed',
      backendId: 'tinyfish',
      probeKey: 'tinyfish:search',
      requestProviderId: 'tinyfish',
      capability: 'search',
      responseProviderId: 'tinyfish',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => tinyfishBalanceMessage,
      expected: 'tinyfishBalance',
    },
    {
      name: 'TinyFish fetch balance unconfirmed',
      backendId: 'tinyfish',
      probeKey: 'tinyfish:fetch',
      requestProviderId: 'tinyfish',
      capability: 'fetch',
      responseProviderId: 'tinyfish',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => tinyfishBalanceMessage,
      expected: 'tinyfishBalance',
    },
    {
      name: 'Zhihu HTTP 401 stays auth feedback',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu:search',
      requestProviderId: 'zhihu',
      capability: 'search',
      responseProviderId: 'zhihu',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `Zhihu failed (HTTP 401). Check the API key and permissions, then try again. ${marker}`,
      expected: 'httpAuth',
      status: '401',
    },
    {
      name: 'TinyFish HTTP 403 stays auth feedback',
      backendId: 'tinyfish',
      probeKey: 'tinyfish:search',
      requestProviderId: 'tinyfish',
      capability: 'search',
      responseProviderId: 'tinyfish',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `TinyFish failed (HTTP 403). Check the API key and permissions, then try again. ${marker}`,
      expected: 'httpAuth',
      status: '403',
    },
    {
      name: 'Zhihu HTTP 429 stays rate-limit feedback',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu-site:search',
      requestProviderId: 'zhihu-site',
      capability: 'search',
      responseProviderId: 'zhihu-site',
      code: 'WEB_RATE_LIMITED',
      message: (marker) => `Zhihu site rate limited (HTTP 429). Try again later. ${marker}`,
      expected: 'httpRateLimited',
      status: '429',
    },
    {
      name: 'Paused message with HTTP suffix stays rate-limit feedback',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu:search',
      requestProviderId: 'zhihu',
      capability: 'search',
      responseProviderId: 'zhihu',
      code: 'WEB_RATE_LIMITED',
      message: (marker) => `${pausedMessage} (HTTP 429) ${marker}`,
      expected: 'httpRateLimited',
      status: '429',
    },
    ...['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa', 'crawl4ai'].map((id): HealthScenario => ({
      name: id + ' local pause',
      backendId: id,
      probeKey: id + ':search',
      requestProviderId: id,
      capability: 'search',
      responseProviderId: id,
      code: id === 'crawl4ai' ? 'WEB_PROVIDER_UNAVAILABLE' : 'WEB_RATE_LIMITED',
      message: () => pausedMessage,
      expected: 'paused',
    })),
    {
      name: 'Unrelated source paused message uses generic feedback',
      backendId: 'http',
      probeKey: 'http:fetch',
      requestProviderId: 'http',
      capability: 'fetch',
      responseProviderId: 'http',
      code: 'WEB_RATE_LIMITED',
      message: () => pausedMessage,
      expected: 'generic',
    },
    {
      name: 'Keenable pause with the wrong code uses generic feedback',
      backendId: 'keenable',
      probeKey: 'keenable:search',
      requestProviderId: 'keenable',
      capability: 'search',
      responseProviderId: 'keenable',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => pausedMessage,
      expected: 'generic',
    },
    {
      name: 'Unrelated source Zhihu quota message uses generic feedback',
      backendId: 'keenable',
      probeKey: 'keenable:search',
      requestProviderId: 'keenable',
      capability: 'search',
      responseProviderId: 'keenable',
      code: 'WEB_RATE_LIMITED',
      message: () => zhihuQuotaMessage,
      expected: 'generic',
    },
    {
      name: 'Unrelated source TinyFish balance message uses generic feedback',
      backendId: 'keenable',
      probeKey: 'keenable:search',
      requestProviderId: 'keenable',
      capability: 'search',
      responseProviderId: 'keenable',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => tinyfishBalanceMessage,
      expected: 'generic',
    },
    {
      name: 'Matching source and wrong code uses generic feedback',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu:search',
      requestProviderId: 'zhihu',
      capability: 'search',
      responseProviderId: 'zhihu',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => pausedMessage,
      expected: 'generic',
    },
    {
      name: 'Matching source and code with arbitrary text uses generic feedback',
      backendId: 'zhihu',
      probeKey: 'zhihu:zhihu:search',
      requestProviderId: 'zhihu',
      capability: 'search',
      responseProviderId: 'zhihu',
      code: 'WEB_RATE_LIMITED',
      message: (marker) => `upstream detail ${marker}`,
      expected: 'generic',
    },
    {
      name: 'Matching source and code with trailing whitespace uses generic feedback',
      backendId: 'tinyfish',
      probeKey: 'tinyfish:search',
      requestProviderId: 'tinyfish',
      capability: 'search',
      responseProviderId: 'tinyfish',
      code: 'WEB_PROVIDER_UNAVAILABLE',
      message: () => `${tinyfishBalanceMessage} `,
      expected: 'generic',
    },
  ];
  const section = settingsSection({
    searchMode: 'quality',

    zhihuEnabled: true,
    zhihuSearchEnabled: true,
    tinyfishEnabled: true,
    tinyfishSearchEnabled: true,
    tinyfishFetchEnabled: true,
    anysearchEnabled: true,
    anysearchSearchEnabled: true,
    tavilyEnabled: true,
    tavilySearchEnabled: true,
    firecrawlEnabled: true,
    firecrawlSearchEnabled: true,
    exaEnabled: true,
    exaSearchEnabled: true,
    crawl4aiEnabled: true,
    crawl4aiSearchEnabled: true,
    httpEnabled: true,
    keenableEnabled: true,
    keenableSearchEnabled: true,
  });

  for (const locale of ['zh', 'en'] as const) {
    for (const scenario of scenarios) {
      const marker = `TASK61_HEALTH_MARKER_${randomUUID().replaceAll('-', '')}`;
      const requests: Array<{ readonly input: string; readonly body: unknown }> = [];
      const client = loadClientDefinition({
        fetch: (input, init) => {
          const path = String(input);
          const rawBody = typeof init?.body === 'string' ? init.body : '';
          let body: unknown;
          try {
            body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
          } catch {
            body = rawBody;
          }
          requests.push({ input: path, body });
          if (path === '/dsh-reach/tavily-confirmation') {
            return Promise.resolve(
              new Response(JSON.stringify({ confirmed: false, token: '' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ok: false,
                providerId: scenario.responseProviderId,
                code: scenario.code,
                message: scenario.message(marker),
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          );
        },
      });
      const label = `C636 ${locale} ${scenario.name}`;
      assert.ok(client, `${label}: client definition must load`);
      const page = await open({
        definition: client,
        locale,
        section,
        credentialsDescribe: (refs) => ({
          ok: true,
          value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])),
        }),
      });
      const tree = await revealBackend(page, scenario.backendId);
      const action = findNode(tree, (entry) => entry.props?.['data-probe'] === scenario.probeKey);
      assert.ok(action, `${label}: verify action must render`);
      const button = clickable(
        findNode(action, (entry) => entry.type === 'button'),
        `${label}: verify button must be clickable`,
      );
      assert.equal(button.props.disabled, false, `${label}: verify button must be enabled`);
      button.props.onClick();
      const settled = await page.settle();
      const healthRequests = requests.filter((request) => request.input === '/dsh-reach/health');
      assert.equal(healthRequests.length, 1, `${label}: one public health request`);
      assert.deepEqual(
        healthRequests[0]?.body,
        { providerId: scenario.requestProviderId, capability: scenario.capability },
        `${label}: public health payload`,
      );
      const settledAction = findNode(settled, (entry) => entry.props?.['data-probe'] === scenario.probeKey);
      assert.ok(settledAction, `${label}: verify action must remain rendered`);
      assert.equal(settledAction.props?.['data-state'], 'error', `${label}: failed verification state`);
      const status = findNode(settledAction, (entry) => entry.props?.role === 'status');
      assert.ok(status, `${label}: verify status must render`);
      const actual = textOf(status);
      assert.equal(actual, expectedCopy[locale][scenario.expected](scenario.status ?? ''), `${label}: exact localized feedback`);
      assert.equal(actual.includes(marker), false, `${label}: response detail must not be echoed`);
    }
  }
});

invariant('C637', async () => {
  type Locale = 'en' | 'zh';
  type OutcomeKind = 'accountQuota' | 'httpTimeout' | 'configuration';
  interface MountedScenario {
    readonly name: string;
    readonly status: 302 | 304 | 402 | 404 | 408;
    readonly expected: OutcomeKind;
    readonly backendMessage: string;
  }
  interface ForgedScenario {
    readonly name: string;
    readonly providerId: string;
    readonly code: string;
    readonly message: (marker: string) => string;
  }

  const expectedCopy: Record<Locale, Record<OutcomeKind, (status: string) => string>> = {
    en: {
      accountQuota: (status) =>
        `Verify failed: The service request failed (HTTP ${status}). Check the account credits or quota, then try again.`,
      httpTimeout: (status) => `Verify failed: The service request timed out (HTTP ${status}). Try again later.`,
      configuration: (status) =>
        `Verify failed: The service request failed (HTTP ${status}). Check the service configuration and try again.`,
    },
    zh: {
      accountQuota: (status) => `验证失败：服务请求失败（HTTP ${status}）。请检查账户余额或额度后重试。`,
      httpTimeout: (status) => `验证失败：服务请求超时（HTTP ${status}），请稍后重试。`,
      configuration: (status) => `验证失败：服务请求失败（HTTP ${status}）。请检查服务配置后重试。`,
    },
  };
  const genericCopy: Record<Locale, string> = {
    en: 'Verify failed. Check the network and try again.',
    zh: '验证失败，请检查网络后重试。',
  };
  const mountedScenarios: readonly MountedScenario[] = [
    {
      name: 'Firecrawl search HTTP 402',
      status: 402,
      expected: 'accountQuota',
      backendMessage: 'Firecrawl search failed (HTTP 402). Check the account credits or quota, then try again.',
    },
    {
      name: 'Firecrawl search HTTP 408',
      status: 408,
      expected: 'httpTimeout',
      backendMessage: 'Firecrawl search timed out (HTTP 408). Try again later.',
    },
    {
      name: 'Firecrawl search HTTP 302 conditional controlled Response mapping',
      status: 302,
      expected: 'configuration',
      backendMessage: 'Firecrawl search failed (HTTP 302). Check the service configuration and try again.',
    },
    {
      name: 'Firecrawl search reachable HTTP 304',
      status: 304,
      expected: 'configuration',
      backendMessage: 'Firecrawl search failed (HTTP 304). Check the service configuration and try again.',
    },
    {
      name: 'Firecrawl search HTTP 404',
      status: 404,
      expected: 'configuration',
      backendMessage: 'Firecrawl search failed (HTTP 404). Check the service configuration and try again.',
    },
  ];
  const forgedScenarios: readonly ForgedScenario[] = [
    {
      name: 'safe 402 with trailing text',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `Firecrawl search failed (HTTP 402). Check the account credits or quota, then try again. ${marker}`,
    },
    {
      name: 'safe 404 with trailing text',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `Firecrawl search failed (HTTP 404). Check the service configuration and try again. ${marker}`,
    },
    {
      name: 'arbitrary HTTP 402 mention',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `Firecrawl search failed: upstream says HTTP 402 ${marker}`,
    },
    {
      name: 'business code 404',
      providerId: 'zhihu-site',
      code: 'WEB_RATE_LIMITED',
      message: (marker) => `Zhihu site search rate limit reached (business code 404). Try again later. ${marker}`,
    },
    {
      name: 'mismatched 402 advice',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: () => 'Firecrawl search failed (HTTP 402). Check the service configuration and try again.',
    },
  ];
  const section = settingsSection({
    searchMode: 'quality',

    firecrawlEnabled: true,
    firecrawlSearchEnabled: true,
  });

  for (const locale of ['zh', 'en'] as const) {
    for (const scenario of mountedScenarios) {
      const marker = `TASK65_UPSTREAM_${randomUUID().replaceAll('-', '')}`;
      const label = `C637 ${locale} ${scenario.name}`;
      const host = mountHealthHost();
      const hostRequests: HostRequest[] = [];
      const routeResponses: string[] = [];
      const client = wireHealthClient(host, hostRequests, routeResponses, label);
      const page = await open({
        definition: client,
        locale,
        section,
        credentialsDescribe: (refs) => ({
          ok: true,
          value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])),
        }),
      });
      const run = await withRecordingFetch(() => clickVerify(page, label), {
        responder: () =>
          scenario.status === 304
            ? new Response(null, { status: 304 })
            : new Response(JSON.stringify({ error: `upstream ${marker}`, detail: marker }), {
                status: scenario.status,
                headers: { 'content-type': 'application/json' },
              }),
      });
      assert.equal(run.calls.length, 1, `${label}: one controlled upstream request`);
      assert.equal(run.calls[0]?.url, 'https://api.firecrawl.dev/v2/search', `${label}: original Firecrawl search URL`);
      assert.equal(run.calls[0]?.method, 'POST', `${label}: original Firecrawl search method`);
      assert.equal(hostRequests.length, 1, `${label}: one public health request`);
      assert.deepEqual(
        hostRequests[0],
        { input: '/dsh-reach/health', body: { providerId: 'firecrawl', capability: 'search' } },
        `${label}: public health payload`,
      );
      assert.equal(routeResponses.length, 1, `${label}: one public health response`);
      const backend = jsonRecord(routeResponses[0] ?? '');
      assert.equal(backend.ok, false, `${label}: backend failure flag`);
      assert.equal(backend.providerId, 'firecrawl', `${label}: backend provider`);
      assert.equal(backend.code, 'WEB_PROVIDER_ERROR', `${label}: backend error code`);
      assert.equal(backend.message, scenario.backendMessage, `${label}: exact backend HTTP message`);
      assert.equal(
        run.value.actual,
        expectedCopy[locale][scenario.expected](String(scenario.status)),
        `${label}: exact localized feedback`,
      );
      assert.equal(run.value.actual.includes(marker), false, `${label}: upstream detail must not be echoed`);
    }

    for (const scenario of forgedScenarios) {
      const marker = `TASK65_FORGED_${randomUUID().replaceAll('-', '')}`;
      const label = `C637 ${locale} ${scenario.name}`;
      const requests: HostRequest[] = [];
      const client = loadClientDefinition({
        fetch: async (input, init) => {
          const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const rawBody = typeof init?.body === 'string' ? init.body : '';
          let body: unknown;
          try {
            body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
          } catch {
            body = rawBody;
          }
          if (path === '/dsh-reach/tavily-confirmation') {
            return new Response(JSON.stringify({ confirmed: false, token: '' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          requests.push({ input: path, body });
          return new Response(
            JSON.stringify({
              ok: false,
              providerId: scenario.providerId,
              code: scenario.code,
              message: scenario.message(marker),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
      });
      assert.ok(client !== undefined, `${label}: client definition must load`);
      const page = await open({
        definition: client,
        locale,
        section,
        credentialsDescribe: (refs) => ({
          ok: true,
          value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])),
        }),
      });
      const run = await clickVerify(page, label);
      assert.equal(requests.length, 1, `${label}: one public health request`);
      assert.deepEqual(
        requests[0],
        { input: '/dsh-reach/health', body: { providerId: 'firecrawl', capability: 'search' } },
        `${label}: public health payload`,
      );
      assert.equal(run.actual, genericCopy[locale], `${label}: exact generic fallback`);
      assert.equal(run.actual.includes(marker), false, `${label}: forged detail must not be echoed`);
    }
  }
});

invariant('C638', async () => {
  type Locale = 'en' | 'zh';
  interface ForgedScenario {
    readonly name: string;
    readonly providerId: string;
    readonly code: string;
    readonly message: (marker: string) => string;
  }

  const backendMessage = 'Firecrawl request failed. Check the service URL and network, then try again.';
  const expectedCopy: Record<Locale, string> = {
    en: 'Verify failed: The service request failed. Check the service address and network, then try again.',
    zh: '验证失败：服务请求失败，请检查服务地址和网络后重试。',
  };
  const genericCopy: Record<Locale, string> = {
    en: 'Verify failed. Check the network and try again.',
    zh: '验证失败，请检查网络后重试。',
  };
  const section = settingsSection({
    searchMode: 'quality',

    firecrawlEnabled: true,
    firecrawlSearchEnabled: true,
  });
  const forgedScenarios: readonly ForgedScenario[] = [
    {
      name: 'request failure message with trailing text',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `${backendMessage} ${marker}`,
    },
    {
      name: 'request failure message with wrong code',
      providerId: 'firecrawl',
      code: 'WEB_FETCH_TIMEOUT',
      message: () => backendMessage,
    },
    {
      name: 'request failure message with forged prefix',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `TASK70_${marker} request failed. Check the service URL and network, then try again.`,
    },
    {
      name: 'request failure message with different controlled provider label',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: () => 'Tavily request failed. Check the service URL and network, then try again.',
    },
    {
      name: 'forged message with HTTP and redirect content',
      providerId: 'firecrawl',
      code: 'WEB_PROVIDER_ERROR',
      message: (marker) => `Firecrawl request failed: HTTP 302 redirect ${marker}`,
    },
  ];

  for (const locale of ['zh', 'en'] as const) {
    const marker = `TASK70_FETCH_${randomUUID().replaceAll('-', '')}`;
    const label = `C638 ${locale} redirect error transport failure`;
    const host = mountHealthHost();
    const hostRequests: HostRequest[] = [];
    const routeResponses: string[] = [];
    const client = wireHealthClient(host, hostRequests, routeResponses, label);
    const page = await open({
      definition: client,
      locale,
      section,
      credentialsDescribe: (refs) => ({
        ok: true,
        value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])),
      }),
    });
    const run = await withRecordingFetch(() => clickVerify(page, label), {
      responder: (_url, _init, index) => {
        assert.equal(index, 0, `${label}: redirect failure must not repeat the request`);
        const failure = new TypeError(`fetch failed: redirect: error blocked HTTP 302 ${marker}`);
        assert.equal('status' in failure, false, `${label}: simulated TypeError must not carry status`);
        throw failure;
      },
    });
    assert.equal(run.calls.length, 1, `${label}: one controlled upstream request`);
    assert.equal(run.calls[0]?.url, 'https://api.firecrawl.dev/v2/search', `${label}: original Firecrawl search URL`);
    assert.equal(run.calls[0]?.method, 'POST', `${label}: original Firecrawl search method`);
    assert.equal(run.calls[0]?.redirect, 'error', `${label}: redirect must remain error`);
    const headerText = JSON.stringify(run.calls[0]?.headers ?? {}).toLowerCase();
    for (const forbidden of ['authorization', 'cookie', 'x-api-key', 'bearer', marker.toLowerCase()]) {
      assert.equal(headerText.includes(forbidden), false, `${label}: request headers must not carry ${forbidden}`);
    }
    assert.equal(hostRequests.length, 1, `${label}: one public health request`);
    assert.deepEqual(
      hostRequests[0],
      { input: '/dsh-reach/health', body: { providerId: 'firecrawl', capability: 'search' } },
      `${label}: public health payload`,
    );
    assert.equal(routeResponses.length, 1, `${label}: one public health response`);
    const backend = jsonRecord(routeResponses[0] ?? '');
    assert.deepEqual(
      backend,
      {
        ok: false,
        providerId: 'firecrawl',
        code: 'WEB_PROVIDER_ERROR',
        message: backendMessage,
      },
      `${label}: controlled backend must keep the fixed stateless failure`,
    );
    assert.equal(run.value.actual, expectedCopy[locale], `${label}: exact localized feedback`);
    assert.equal(
      run.value.actual.includes(locale === 'en' ? 'service address and network' : '服务地址和网络'),
      true,
      `${label}: feedback must retain the service address and network advice`,
    );
    for (const forbidden of [marker, 'HTTP', '302', 'redirect', '重定向', 'authorization', 'Bearer', 'cookie']) {
      assert.equal(run.value.actual.includes(forbidden), false, `${label}: feedback must not include ${forbidden}`);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    const settled = await page.settle();
    assert.equal(run.calls.length, 1, `${label}: redirect failure must not trigger follow-up requests`);
    assert.equal(routeResponses.length, 1, `${label}: no follow-up health response`);
    const action = findNode(settled, (entry) => entry.props?.['data-probe'] === 'firecrawl:search');
    const status = findNode(action, (entry) => entry.props?.role === 'status');
    assert.ok(status, `${label}: settled error status must remain rendered`);
    assert.equal(textOf(status), expectedCopy[locale], `${label}: settled feedback must stay unchanged`);
  }

  for (const locale of ['zh', 'en'] as const) {
    for (const scenario of forgedScenarios) {
      const marker = `TASK70_FORGED_${randomUUID().replaceAll('-', '')}`;
      const label = `C638 ${locale} ${scenario.name}`;
      const requests: HostRequest[] = [];
      const client = loadClientDefinition({
        fetch: async (input, init) => {
          const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const rawBody = typeof init?.body === 'string' ? init.body : '';
          let body: unknown;
          try {
            body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
          } catch {
            body = rawBody;
          }
          if (path === '/dsh-reach/tavily-confirmation') {
            return new Response(JSON.stringify({ confirmed: false, token: '' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          requests.push({ input: path, body });
          return new Response(
            JSON.stringify({
              ok: false,
              providerId: scenario.providerId,
              code: scenario.code,
              message: scenario.message(marker),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
      });
      assert.ok(client !== undefined, `${label}: client definition must load`);
      const page = await open({
        definition: client,
        locale,
        section,
        credentialsDescribe: (refs) => ({
          ok: true,
          value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])),
        }),
      });
      const run = await clickVerify(page, label);
      assert.equal(requests.length, 1, `${label}: one public health request`);
      assert.deepEqual(
        requests[0],
        { input: '/dsh-reach/health', body: { providerId: 'firecrawl', capability: 'search' } },
        `${label}: public health payload`,
      );
      assert.equal(run.actual, genericCopy[locale], `${label}: exact generic fallback`);
      assert.equal(run.actual.includes(marker), false, `${label}: forged detail must not be echoed`);
      for (const forbidden of ['HTTP', '302', 'redirect', '重定向']) {
        assert.equal(run.actual.includes(forbidden), false, `${label}: forged status must not be inferred`);
      }
    }
  }
});

invariant('C639', async () => {
  const problems = [];
  const rect = { left: 589.5, top: 110, width: 146, height: 44 };
  const rest: HoverVisualSample = {
    backgroundColor: 'rgba(38, 49, 72, 0.1)',
    rect,
    runningAnimations: 0,
  };
  const sequence: readonly HoverVisualSample[] = [
    { backgroundColor: 'rgba(38, 49, 72, 0.1)', rect, runningAnimations: 1 },
    { backgroundColor: 'rgba(38, 49, 72, 0.082)', rect, runningAnimations: 1 },
    { backgroundColor: 'rgba(38, 49, 72, 0.06)', rect, runningAnimations: 1 },
    { backgroundColor: 'rgba(38, 49, 72, 0.06)', rect, runningAnimations: 0 },
    { backgroundColor: 'rgba(38, 49, 72, 0.06)', rect, runningAnimations: 0 },
    { backgroundColor: 'rgba(38, 49, 72, 0.06)', rect, runningAnimations: 0 },
  ];
  const sampleAt = (index: number): HoverVisualSample => sequence[Math.min(index, sequence.length - 1)] ?? rest;
  if (sequence[0]?.backgroundColor !== rest.backgroundColor) {
    problems.push('the immediate hover read must still match the resting background to reproduce the 136 timing defect');
  }
  let frame = 0;
  const settled = await measureHoverTransition(
    rest,
    () => sampleAt(frame),
    async () => {
      frame += 1;
    },
    2,
    10,
  );
  if (!settled.changed || settled.hover.backgroundColor !== 'rgba(38, 49, 72, 0.06)') {
    problems.push(`hover measurement did not reach the settled background ${JSON.stringify(settled)}`);
  }
  if (settled.frames < 4) problems.push(`hover measurement settled before the transition sequence ${settled.frames}`);
  if (!settled.layoutStable) problems.push('hover measurement reported a layout shift for a stable hover target');
  let unchangedFrames = 0;
  const unchanged = await measureHoverTransition(
    rest,
    () => rest,
    async () => {
      unchangedFrames += 1;
    },
    2,
    8,
  );
  if (unchanged.changed) problems.push('missing hover styling was reported as a background change');
  if (unchangedFrames < 2) problems.push('stable-frame confirmation was skipped when no animation ran');
  const shifted = await measureHoverTransition(
    rest,
    () => ({
      backgroundColor: 'rgba(38, 49, 72, 0.06)',
      rect: { ...rect, left: rect.left + 1 },
      runningAnimations: 0,
    }),
    async () => undefined,
    2,
    8,
  );
  if (!shifted.changed || shifted.layoutStable) {
    problems.push(`layout jump was not detected ${JSON.stringify(shifted)}`);
  }
  let reducedFrames = 0;
  const reduced = await measureHoverTransition(
    rest,
    () => ({
      backgroundColor: 'rgba(38, 49, 72, 0.06)',
      rect,
      runningAnimations: 0,
    }),
    async () => {
      reducedFrames += 1;
    },
    2,
    8,
  );
  if (!reduced.changed || reducedFrames < 2) {
    problems.push(`reduced-motion hover did not confirm a stable frame ${JSON.stringify({ reduced, reducedFrames })}`);
  }
  await assert.rejects(
    () =>
      measureHoverTransition(
        rest,
        () => sequence[1] ?? rest,
        async () => undefined,
        2,
        3,
      ),
    /did not settle/u,
  );
  const smokeSource = readFileSync(`${ROOT}/e2e/ui-settings.ts`, 'utf8');
  if (!smokeSource.includes('measureHoverTransition(')) {
    problems.push('UI Smoke hover measurement must use the transition-aware helper');
  }
  if (/hoverChanges\s*=\s*restingBackground\s*!==/u.test(smokeSource)) {
    problems.push('UI Smoke still compares the hover background immediately after hover');
  }
  const scrollIntoViewIndex = smokeSource.indexOf('await disclosure.scrollIntoViewIfNeeded();');
  const restingIndex =
    scrollIntoViewIndex >= 0 ? smokeSource.indexOf('const resting = await hoverVisualSampleOf(', scrollIntoViewIndex) : -1;
  const hoverIndex = restingIndex >= 0 ? smokeSource.indexOf('await disclosure.hover();', restingIndex) : -1;
  const settleSource =
    scrollIntoViewIndex >= 0 && restingIndex > scrollIntoViewIndex ? smokeSource.slice(scrollIntoViewIndex, restingIndex) : '';
  const settleFrames = [...settleSource.matchAll(/await nextAnimationFrame\(page\);/gu)].length;
  if (scrollIntoViewIndex < 0) {
    problems.push('UI Smoke hover measurement must scroll the target into view before reading resting geometry');
  }
  if (settleFrames < 2) {
    problems.push('UI Smoke hover measurement must wait for stable frames after scrolling and before resting geometry');
  }
  if (!(scrollIntoViewIndex >= 0 && restingIndex > scrollIntoViewIndex && hoverIndex > restingIndex)) {
    problems.push('UI Smoke hover measurement must settle target position before resting sample and hover');
  }
  report(problems, 'hover smoke waits for real transition completion and stable frames without masking missing hover styling');
});

invariant('C640', async () => {
  const problems = [];
  for (const selector of ['.dshws-subgroup', '.dshws-global-advanced-body']) {
    if (styleRuleValue(selector, 'grid-template-columns') !== 'minmax(0, 1fr)') {
      problems.push(`${selector} must constrain its grid track to minmax(0, 1fr)`);
    }
  }
  for (const [selector, property, expected] of [
    ['.dshws-value-field > *', 'min-width', '0'],
    ['.dshws-value-field > *', 'max-width', '100%'],
    ['.dshws-value-field input', 'width', '100%'],
    ['.dshws-value-field input', 'min-width', '0'],
    ['.dshws-value-field input', 'max-width', '100%'],
    ['.dshws-value-field p', 'max-width', '100%'],
    ['.dshws-value-field p', 'overflow-wrap', 'anywhere'],
    ['.dshws-page > div > :last-child:has(> button)', 'flex-wrap', 'wrap'],
  ] as const) {
    if (styleRuleValue(selector, property) !== expected) {
      problems.push(`${selector} must declare ${property}: ${expected}`);
    }
  }
  const page = await open();
  let tree = await revealSetting(page, 'fetchOrder', 'auto');
  const original = inputOf(anchorIn(tree, 'fetchOrder')).props.value;
  assert.equal(typeof original, 'string', 'fetchOrder must expose its initial string value');
  const longValue = `dsh138${'X'.repeat(180)}`;
  inputOf(anchorIn(tree, 'fetchOrder')).props.onChange({ target: { value: longValue } });
  tree = await page.settle();
  const invalidField = anchorIn(tree, 'fetchOrder');
  const invalidInput = inputOf(invalidField);
  if (invalidInput.props.value !== longValue) problems.push('long invalid fetchOrder did not retain the full input value');
  if (invalidInput.props['aria-invalid'] !== true) problems.push('long invalid fetchOrder was not marked aria-invalid');
  const message = findNode(invalidField, (entry) => entry.props?.id === 'dsh-reach-fetchOrder-message');
  if (message === undefined || !textOf(message).includes(longValue)) {
    problems.push('long invalid fetchOrder did not render the full error message');
  }
  const undo = findNode(
    invalidField,
    (entry) => entry.type === 'button' && (textOf(entry) === '撤销' || textOf(entry).toLocaleLowerCase('en-US') === 'undo'),
  );
  if (!isClickable(undo)) {
    problems.push('long invalid fetchOrder did not expose an operable undo button');
  } else {
    undo.props.onClick();
    tree = await page.settle();
    const restoredField = anchorIn(tree, 'fetchOrder');
    if (inputOf(restoredField).props.value !== original) problems.push('undo did not restore the initial fetchOrder value');
    if (inputOf(restoredField).props['aria-invalid'] !== undefined) problems.push('undo did not clear aria-invalid');
    if (findNode(restoredField, (entry) => entry.props?.id === 'dsh-reach-fetchOrder-message') !== undefined) {
      problems.push('undo did not clear the long error message');
    }
    if (saveOf(tree).props.disabled !== true) problems.push('undo left Save enabled after restoring the stored fetchOrder value');
  }
  const realOverflow: LongErrorGeometry = {
    viewportWidth: 1728,
    root: { left: 115.5, top: -735, width: 880, height: 2776, right: 995.5, bottom: 2041, scrollWidth: 1636, clientWidth: 880 },
    field: { left: 131.5, top: 784, width: 1604.078125, height: 135, right: 1735.578125, bottom: 919 },
    input: { left: 131.5, top: 827, width: 1604.078125, height: 34, right: 1735.578125, bottom: 861, valueLength: 186 },
    message: {
      left: 131.5,
      top: 867,
      width: 1604.078125,
      height: 40,
      right: 1735.578125,
      bottom: 907,
      scrollWidth: 1604,
      clientWidth: 1604,
      lineHeight: 20,
    },
    undo: { left: 1707.578125, top: 799, width: 28, height: 20, right: 1735.578125, bottom: 819 },
    saveBar: { left: 115.5, top: 1993, width: 880, height: 40, right: 995.5, bottom: 2033 },
    saveButton: { left: 937.5, top: 2001, width: 58, height: 32, right: 995.5, bottom: 2033 },
    clipped: ['div.X_2TxG_pageBody hidden'],
  };
  const overflowFailures = auditLongErrorGeometry(realOverflow);
  for (const expected of [
    'settings root scrolls horizontally',
    'field exceeds settings width',
    'error message exceeds settings width',
    'undo button exceeds settings width',
    'content is horizontally clipped',
  ]) {
    if (!overflowFailures.some((failure) => failure.includes(expected))) {
      problems.push(`136 long error geometry did not report ${expected}: ${overflowFailures.join(' | ')}`);
    }
  }
  const contained: LongErrorGeometry = {
    viewportWidth: 1728,
    root: { left: 115.5, top: -735, width: 880, height: 2776, right: 995.5, bottom: 2041, scrollWidth: 880, clientWidth: 880 },
    field: { left: 131.5, top: 784, width: 848, height: 155, right: 979.5, bottom: 939 },
    input: { left: 131.5, top: 827, width: 848, height: 34, right: 979.5, bottom: 861, valueLength: 186 },
    message: {
      left: 131.5,
      top: 867,
      width: 848,
      height: 40,
      right: 979.5,
      bottom: 907,
      scrollWidth: 848,
      clientWidth: 848,
      lineHeight: 20,
    },
    undo: { left: 951.5, top: 799, width: 28, height: 20, right: 979.5, bottom: 819 },
    saveBar: { left: 115.5, top: 1993, width: 880, height: 40, right: 995.5, bottom: 2033 },
    saveButton: { left: 937.5, top: 2001, width: 58, height: 32, right: 995.5, bottom: 2033 },
    clipped: [],
  };
  assert.deepEqual(auditLongErrorGeometry(contained), [], 'contained long error geometry must pass the audit');
  const smokeSource = readFileSync(`${ROOT}/e2e/ui-settings.ts`, 'utf8');
  if (typeof checkLongErrorContainment !== 'function' || !smokeSource.includes('checkLongErrorContainment(')) {
    problems.push('UI Smoke must run the long error containment check through the public settings page');
  }
  report(problems, 'long unbroken errors stay inside the settings width, wrap readably and undo restores the initial value');
});

invariant('C641', async () => {
  const problems = [];
  const markWidth = styleRuleValue('.dshws-checks label span:has(> svg)', 'width');
  const markHeight = styleRuleValue('.dshws-checks label span:has(> svg)', 'height');
  const iconWidth = styleRuleValue('.dshws-checks label svg', 'width');
  const iconHeight = styleRuleValue('.dshws-checks label svg', 'height');
  if (markWidth !== '14px' || markHeight !== '14px') {
    problems.push(`panel checkbox mark must center a 14px icon, actual ${String(markWidth)}x${String(markHeight)}`);
  }
  if (iconWidth !== '14px' || iconHeight !== '14px') {
    problems.push(`panel checkbox icon must use 14px, actual ${String(iconWidth)}x${String(iconHeight)}`);
  }
  const page = await open();
  const tree = await revealSetting(page, 'fallbackFailureClasses');
  const checks = findNode(
    tree,
    (entry) => typeof entry.props?.className === 'string' && entry.props.className.split(/\s+/u).includes('dshws-checks'),
  );
  if (checks === undefined) {
    problems.push('panel checkbox group must remain identifiable by .dshws-checks');
  } else {
    const boxes = findAll(checks, (entry) => entry.type === 'input' && entry.props?.type === 'checkbox');
    if (boxes.length === 0) problems.push('panel checkbox group must render native checkboxes');
  }
  report(problems, 'panel-local checkbox styling reuses the host sprite at 14px without global pollution');
});

invariant('account-settings', async () => {
  const requests: string[] = [];
  const page = await open({
    credentialsDescribe: () => ({
      ok: true,
      value: {
        TINYFISH_API_KEY_3: { configured: true },
        TAVILY_API_KEY_2: { configured: true },
        EXA_API_KEY_4: { configured: true },
      },
    }),
    fetch: async (input) => {
      requests.push(String(input));
      return Response.json({ ok: true });
    },
  });
  for (const id of ['tinyfish', 'tavily', 'exa']) {
    const tree = await revealBackend(page, id);
    const action = findNode(tree, (entry) => entry.props['data-probe'] === id + ':search');
    const button = findNode(action, (entry) => entry.type === 'button');
    assert.ok(button, id + ' must show its search probe');
    assert.equal(button.props.disabled, false, id + ' must allow verification when a later slot is configured');
    const detail = findNode(tree, (entry) => entry.props['data-service-detail'] === id);
    assert.ok(detail);
    assert.equal(
      findNode(detail, (entry) => entry.props.className === 'dshws-detail-keyless'),
      undefined,
      'saved credentials must not be described as anonymous',
    );
    assert.equal(
      findNode(detail, (entry) => entry.props['data-paygo-slot'] !== undefined),
      undefined,
      'billing confirmation cannot gate a saved key',
    );
  }
  assert.deepEqual(requests, [], 'viewing account settings must never send quota or confirmation requests');
});

invariant('C584', async () => {
  const problems = [];
  if (SLOT_QUOTA_PROVIDERS.has('crawl4ai')) problems.push('Crawl4AI must not be in SLOT_QUOTA_PROVIDERS');
  const page = await open({
    credentialsDescribe: () => ({ ok: true, value: { CRAWL4AI_API_KEY: { configured: true, masked: 'c4_***' } } }),
  });
  const tree = await revealBackend(page, 'crawl4ai');
  const quotaSlots = findAll(tree, (entry) => String(entry.props?.['data-quota-slot'] ?? '').startsWith('crawl4ai:'));
  if (quotaSlots.length !== 0) problems.push(`Crawl4AI settings rendered ${quotaSlots.length} quota control(s)`);
  report(problems, 'Crawl4AI has no slot quota control because its official billing endpoint is closed');
});

function settingAt(path: string): unknown {
  let node: unknown = DEFAULT_SETTINGS;
  for (const part of path.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = Object.entries(node).find(([key]) => key === part)?.[1];
  }
  return node;
}

await runChecks(asEntries());
