#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { PROVIDER_IDS, providerEntry } from '../../src/catalog.ts';
import { DEFAULT_SETTINGS, SETTINGS_SPEC, resolveSettings } from '../../src/settings.ts';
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
import { runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry } from '../../scripts/gates-lib.mjs';
import {
  addKeyOf,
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
  saveOf,
  settingsSection,
  stageEdit,
  textOf,
} from '../../scripts/helpers/client-fixture.mjs';
import {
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
} from './helpers/ui-cases.mjs';

globalThis.fetch = OFFLINE_FETCH_STUB;

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const definition = loadClientDefinition();
const { SETTINGS_UI, BACKENDS, CARDS } = definition;
const { invariant, asEntries } = createInvariantRegistry();

function clientSource() {
  return readdirSync(`${ROOT}/src/client`)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => readFileSync(`${ROOT}/src/client/${name}`, 'utf8'))
    .join('\n');
}

function report(problems, message) {
  if (problems.length > 0) throw new Error(`${message} (${problems.slice(0, 8).join(' | ')})`);
}

function plainFromSandbox(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function open(options = {}) {
  return openSettingsPage({ definition, section: settingsSection(), ...options });
}

invariant('A18', async () => {
  const problems = [];
  for (const spec of SETTINGS_SPEC) {
    if (spec.role === undefined) continue;
    if (spec.role !== 'credential-ref') problems.push(`${spec.key}: role ${spec.role} is not a known role`);
    if (spec.kind !== 'string') problems.push(`${spec.key}: role credential-ref sits on a ${spec.kind} field`);
    if (typeof DEFAULT_SETTINGS[spec.path] !== 'string' && typeof settingAt(spec.path) !== 'string') {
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

invariant('A20', () => {
  const problems = [];
  const specKeys = SETTINGS_SPEC.map((spec) => spec.key);
  const uiKeys = [...SETTINGS_UI.map((row) => row.key)];
  for (const key of uiKeys.filter((key) => !specKeys.includes(key))) problems.push(`a row names ${key}, which the spec does not declare`);
  for (const spec of SETTINGS_SPEC) {
    const row = SETTINGS_UI.find((entry) => entry.key === spec.key);
    if (row === undefined) continue;
    if (row.kind !== spec.kind) problems.push(`${spec.key}: kind ${row.kind} != ${spec.kind}`);
    if (row.min !== spec.min) problems.push(`${spec.key}: min ${String(row.min)} != ${String(spec.min)}`);
    if (row.max !== spec.max) problems.push(`${spec.key}: max ${String(row.max)} != ${String(spec.max)}`);
    const options = plainFromSandbox(row.options);
    if (spec.values === undefined && options !== undefined) problems.push(`${spec.key}: the row declares options the spec does not`);
    if (spec.values !== undefined && JSON.stringify(options) !== JSON.stringify([...spec.values])) {
      problems.push(`${spec.key}: options ${JSON.stringify(options)} != ${JSON.stringify([...spec.values])}`);
    }
  }
  report(problems, 'the page field table must mirror the spec field for field, in both directions');
});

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
  const rendered = [...new Set(fields.map((entry) => entry.props['data-field']))];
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
  let definition;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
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
  for (const id of unique) if (!PROVIDER_IDS.includes(id)) problems.push(`${id} is not a catalog provider`);
  if (claimed.length !== unique.size) problems.push('two rows claim the same provider id');
  if (plainFromSandbox(BACKENDS.find((backend) => backend.id === 'zhihu')?.providers).join() !== 'zhihu,zhihu-site') {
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
  const probe = async (text) => {
    const page = await open();
    let tree = await revealSetting(page, 'defaultSearchOrder');
    findNode(anchorIn(tree, 'defaultSearchOrder'), (entry) => entry.type === 'input').props.onChange({ target: { value: text } });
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
  const settings = () => resolveSettings();
  const resolveKey = async () => undefined;
  const factories = {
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
  const order = [];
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
  findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0], (entry) => entry.type === 'input').props.onChange({
    target: { value: 'fresh-key' },
  });
  tree = await page.settle();
  findNode(anchorIn(tree, 'cloudFetchEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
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
  findNode(
    findAll(refusedTree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0],
    (entry) => entry.type === 'input',
  ).props.onChange({
    target: { value: 'fresh-key' },
  });
  refusedTree = await refused.settle();
  findNode(anchorIn(refusedTree, 'cloudFetchEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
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
  findNode(rowOf(tree, 'exa'), (entry) => entry.type === 'button' && entry.props?.role === 'switch').props.onClick();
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
  findNode(rowOf(tree, 'exa'), (entry) => entry.type === 'button' && entry.props?.role === 'switch').props.onClick();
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
  const fresh = (await open()).getTree();
  const zhihuDefault = rowOf(fresh, 'zhihu');
  const zhihuStatus = findNode(zhihuDefault, (entry) => entry.props?.role === 'status');
  if (!/Key to fill/u.test(zhihuStatus === undefined ? '' : textOf(zhihuStatus)))
    problems.push('a required backend must say the key is to fill');
  const warningTone = (node) =>
    findNode(node, (entry) => String(entry.props?.className ?? '').includes('dshws-service-row-status-warning'));
  if (warningTone(zhihuDefault) === undefined) problems.push('a required backend without a key must wear the warning state');
  const anysearch = rowOf(fresh, 'anysearch');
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
    advancedToggle.props.onClick();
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
      tab.props.onClick();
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
    alternative.props.onClick();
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
  const cloud = anchorIn(tree, 'cloudFetchEnabled');
  if (findAll(cloud, (entry) => entry.props?.role === 'switch').length !== 1) {
    problems.push('cloudFetchEnabled must own one independent switch');
  }
  report(problems, 'search mode uses one three-tab segmented control and cloud fetch keeps its own switch');
});

invariant('C548', async () => {
  const page = await open();
  const visibleDetails = (tree) =>
    findAll(
      tree,
      (entry) =>
        typeof entry.props?.['data-service-detail'] === 'string' && entry.props?.['aria-hidden'] !== true && entry.props?.inert !== true,
    ).map((entry) => entry.props['data-service-detail']);
  const pressedChoices = (tree) =>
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
  const switchOf = (node) => findNode(node, (entry) => entry.props?.role === 'switch');
  const detailsOf = (node) =>
    findAll(node, (entry) => typeof entry.props?.['data-service-detail'] === 'string')
      .map((entry) => entry.props['data-service-detail'])
      .join();
  const before = switchOf(rowOf(tree, 'keenable'))?.props['aria-checked'];
  const detailsBefore = detailsOf(tree);
  switchOf(rowOf(tree, 'keenable')).props.onClick();
  tree = await page.settle();
  const after = switchOf(rowOf(tree, 'keenable'))?.props['aria-checked'];
  if (after === before) throw new Error('the backend switch did not change state');
  if (detailsBefore !== 'keenable' || detailsOf(tree) !== detailsBefore)
    throw new Error('the backend switch changed which service detail is shown');
  report([], 'each service switch changes only that service state and leaves the shown detail alone');
});
invariant('C550', async () => {
  const page = await open();
  let tree = await selectBackend(page, 'keenable');
  const detailOf = (node) => findNode(node, (entry) => entry.props?.['data-service-detail'] === 'keenable');
  const groupOf = (node) => findNode(detailOf(node), (entry) => entry.props?.['data-service-advanced'] === 'keenable');
  const group = groupOf(tree);
  assert.ok(group, 'keenable must render an advanced group');
  const toggles = findAll(group, (entry) => entry.type === 'button' && typeof entry.props?.['aria-controls'] === 'string');
  if (toggles.length !== 1) throw new Error(`keenable advanced uses ${toggles.length} controlled disclosures`);
  const field = SETTINGS_UI.find((row) => row.group === 'backend:keenable' && row.level === 'advanced' && row.key !== 'keenableApiKeyEnv');
  assert.ok(field, 'keenable must declare an advanced field');
  toggles[0].props.onClick();
  tree = await page.settle();
  const openGroup = groupOf(tree);
  const openToggles = findAll(openGroup, (entry) => entry.type === 'button' && typeof entry.props?.['aria-controls'] === 'string');
  if (openToggles.length !== 1 || openToggles[0].props?.['aria-expanded'] !== true)
    throw new Error('the advanced disclosure did not report its open state');
  const controlled = findNode(tree, (entry) => entry.props?.id === openToggles[0].props?.['aria-controls']);
  if (controlled === undefined || controlled.props?.['aria-hidden'] === true || controlled.props?.inert === true) {
    throw new Error('the advanced disclosure did not expose its controlled body');
  }
  if (fieldAnchors(openGroup, field.key).length !== 1) throw new Error(`${field.key} did not appear after opening advanced`);
  report([], 'service advanced settings use one disclosure and expose their fields only when open');
});
invariant('C551', async () => {
  const section = settingsSection();
  const page = await open({ section });
  let tree = page.getTree();
  const switchOf = (node) => findNode(rowOf(node, 'keenable'), (entry) => entry.props?.role === 'switch');
  const initial = switchOf(tree).props['aria-checked'];
  switchOf(tree).props.onClick();
  tree = await page.settle();
  if (saveOf(tree).props.disabled !== false) throw new Error('an unsaved switch left Save disabled');
  tree = await page.remount();
  if (saveOf(tree).props.disabled !== true) throw new Error('a remount kept an abandoned draft');
  if (switchOf(tree).props['aria-checked'] !== initial) throw new Error('a remount changed the stored switch value');
  if (page.harness.formMutateCalls.length !== 0) throw new Error('a discarded draft reached the host');
  switchOf(tree).props.onClick();
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const saved = switchOf(tree).props['aria-checked'];
  tree = await page.remount();
  if (switchOf(tree).props['aria-checked'] !== saved) throw new Error('a saved switch value did not survive remount');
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
    const wrapper = findNode(
      rowOf(tree, backend.id),
      (entry) => entry.props?.['aria-hidden'] === 'true' && entry.props?.dangerouslySetInnerHTML?.__html === backend.logo,
    );
    if (wrapper === undefined) problems.push(`${backend.id}: the mark does not render`);
    else if (wrapper.props['aria-hidden'] !== 'true') problems.push(`${backend.id}: the mark is not hidden from assistive tech`);
  }
  report(problems, 'every backend row draws one inlined, aria-hidden mark that arrives with the page');
});

invariant('C111', async () => {
  const problems = [];
  const baseline = { CRAWL4AI_API_KEY: { configured: true } };
  const stageKey = async (page) => {
    const revealed = await revealBackend(page, 'crawl4ai');
    addKeyOf(revealed, 'crawl4ai').props.onClick();
    const tree = await page.settle();
    findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0], (entry) => entry.type === 'input').props.onChange({
      target: { value: 'fresh-key' },
    });
    return page.settle();
  };
  const warned = (tree) =>
    findNode(tree, (entry) => typeof entry.props?.['data-message'] === 'string' && /changed elsewhere/u.test(textOf(entry)));

  const fenced = await open({ credentialsDescribe: () => ({ ok: true, value: baseline }) });
  let tree = await stageKey(fenced);
  saveOf(tree).props.onClick();
  tree = await fenced.settle();
  if (fenced.harness.credentialSetCalls.length !== 1)
    problems.push(`a save over an unchanged store wrote ${fenced.harness.credentialSetCalls.length} keys`);
  if (fenced.harness.credentialSetCalls[0]?.[0] !== 'CRAWL4AI_API_KEY_2') problems.push('a fenced save wrote the wrong reference');
  if (warned(tree) !== undefined) problems.push('a save over an unchanged store warned about a change that did not happen');

  let live = { ...baseline };
  const blocked = await open({ credentialsDescribe: () => ({ ok: true, value: live }) });
  tree = await stageKey(blocked);
  findNode(anchorIn(tree, 'cloudFetchEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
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
  findNode(anchorIn(tree, 'cloudFetchEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
  tree = await settings.settle();
  saveOf(tree).props.onClick();
  tree = await settings.settle();
  if (settings.harness.credentialSetCalls.length !== 1) problems.push('a settings-only change elsewhere blocked the key write');
  if (warned(tree) !== undefined) problems.push('a settings-only change elsewhere warned about a credential change');

  let orphaned = { CRAWL4AI_API_KEY: { configured: true }, ORPHAN_API_KEY: { configured: true } };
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

  let stored = { CRAWL4AI_API_KEY: { configured: true } };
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
  ]) {
    findNode(
      findAll(tree, (entry) => entry.props?.['data-secret'] === `crawl4ai:${slot}`)[0],
      (entry) => entry.type === 'input',
    ).props.onChange({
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

  let clearable = { CRAWL4AI_API_KEY: { configured: true }, CRAWL4AI_API_KEY_2: { configured: true } };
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
  for (const mark of marks) mark.props.onClick();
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

invariant('C123', async () => {
  const page = await open({ formMutate: () => false });
  let tree = await revealSetting(page, 'qualityMaxEngines');
  const inputOf = () => findNode(anchorIn(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input');
  const stored = inputOf().props.value;
  inputOf().props.onChange({ target: { value: '3' } });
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
  if (inputOf().props.value !== stored) throw new Error(`a remounted page kept the draft value ${inputOf().props.value}`);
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
  const inputOf = (key) => findNode(anchorIn(tree, key), (entry) => entry.type === 'input');
  const invalidNodeOf = (key) => findNode(anchorIn(tree, key), (entry) => entry.type === 'p' && entry.props?.['data-invalid'] === true);
  const invalidOf = (key) => invalidNodeOf(key) !== undefined;
  const modeFor = (key) => {
    const row = SETTINGS_UI.find((entry) => entry.key === key);
    return row?.group === 'quality' && key.startsWith('fast') ? 'fast' : 'quality';
  };
  for (const spec of integerSpecs) {
    tree = await revealSetting(page, spec.key, modeFor(spec.key));
    inputOf(spec.key).props.onChange({ target: { value: '2.5' } });
    tree = await page.settle();
    const invalidNode = invalidNodeOf(spec.key);
    if (invalidNode === undefined) problems.push(`${spec.key}: 2.5 carried no invalid mark`);
    else if (textOf(invalidNode) !== 'Enter a whole number.') {
      problems.push(`${spec.key}: 2.5 reported ${JSON.stringify(textOf(invalidNode))}`);
    }
    if (saveOf(tree).props.disabled !== true) problems.push(`${spec.key}: 2.5 left Save enabled`);
    inputOf(spec.key).props.onChange({ target: { value: '3' } });
    tree = await page.settle();
    if (invalidOf(spec.key)) problems.push(`${spec.key}: 3 stayed invalid`);
    if (saveOf(tree).props.disabled !== false) problems.push(`${spec.key}: 3 left Save disabled`);
  }
  if (decimalSpec !== undefined) {
    tree = await revealSetting(page, decimalSpec.key);
    inputOf(decimalSpec.key).props.onChange({ target: { value: '0.5' } });
    tree = await page.settle();
    if (invalidOf(decimalSpec.key)) problems.push(`${decimalSpec.key}: an integer rerun rejected a decimal field`);
  }
  const beyondSafe = integerSpecs.find((spec) => spec.max === undefined);
  if (beyondSafe !== undefined) {
    tree = await revealSetting(page, beyondSafe.key, modeFor(beyondSafe.key));
    inputOf(beyondSafe.key).props.onChange({ target: { value: '1e21' } });
    tree = await page.settle();
    if (!invalidOf(beyondSafe.key)) problems.push(`${beyondSafe.key}: 1e21 is not a safe integer and stayed valid`);
    if (saveOf(tree).props.disabled !== true) problems.push(`${beyondSafe.key}: 1e21 left Save enabled`);
    inputOf(beyondSafe.key).props.onChange({ target: { value: '3' } });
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
  const refusedText = refusalOf(tree) === undefined ? '' : textOf(refusalOf(tree));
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
  const conflictText = refusalOf(tree) === undefined ? '' : textOf(refusalOf(tree));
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

invariant('C193', partialKeySave);
invariant('C194', probeSignals);
invariant('C195', keySlotCap);
invariant('C196', englishVerifyReason);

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

function settingAt(path) {
  let node = DEFAULT_SETTINGS;
  for (const part of path.split('.')) node = node?.[part];
  return node;
}

await runChecks(asEntries());
