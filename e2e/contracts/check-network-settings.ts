#!/usr/bin/env node

import type { PluginCtx } from '../../src/client/host.ts';
import { en, zh, fieldHintKey, fieldLabelKey, optionLabelKey } from '../../src/client/locale.ts';
import { PROVIDER_CATALOG } from '../../src/catalog.ts';
import { DEFAULT_SETTINGS, SETTINGS_SPEC, providerSettings, resolveSettings } from '../../src/settings.ts';
import {
  fieldAnchors,
  findNode,
  findAll,
  loadClientDefinition,
  openSettingsPage,
  revealBackend,
  saveOf,
  settingsSection,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import type { ClientDefinition, FixtureElement, FixtureNode, SettingsPage, SettingsSection } from '../../scripts/helpers/client-fixture.ts';
import { OFFLINE_FETCH_STUB, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const NETWORK_MODES: readonly string[] = ['auto', 'direct', 'host'];
const VISIBLE_SERVICES: readonly string[] = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'zhihu'];

function requireLoadedDefinition(): ClientDefinition {
  const definition = loadClientDefinition();
  if (definition === undefined) throw new Error('client definition must load');
  return definition;
}

const loadedDefinition = requireLoadedDefinition();
const { BACKENDS, SETTINGS_UI } = loadedDefinition;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valueAt(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split('.')) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

function expectedServices(): string[] {
  return [...new Set(PROVIDER_CATALOG.map((entry) => entry.settingsKey).filter((service) => service !== 'http'))];
}

function expectedNetworkKey(service: string): string {
  const enabled = SETTINGS_SPEC.find((spec) => spec.path === `${service}.enabled`);
  if (enabled === undefined || !enabled.key.endsWith('Enabled')) {
    throw new Error(`${service} must have an Enabled host key`);
  }
  return `${enabled.key.slice(0, -'Enabled'.length)}NetworkMode`;
}

function backendIdForService(service: string): string {
  const backend = BACKENDS.find((candidate) => candidate.id === service || candidate.providers.includes(service));
  if (backend === undefined) throw new Error(`${service} must have a service detail row`);
  return backend.id;
}

function dictionaryText(dictionary: Readonly<Record<string, string>>, key: string): string {
  const value = dictionary[key];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`missing dictionary text: ${key}`);
  return value;
}

function clickNode(node: FixtureNode | undefined, message: string): void {
  if (node === undefined) throw new Error(message);
  const handler = node.props.onClick;
  if (typeof handler !== 'function') throw new Error(message);
  handler();
}

function isPluginCtx(value: unknown): value is PluginCtx {
  if (!isRecord(value)) return false;
  const locale = value.locale;
  const slots = value.slots;
  const remote = value.remote;
  const configForms = value.configForms;
  if (!isRecord(locale) || !isRecord(slots) || !isRecord(remote) || !isRecord(configForms)) return false;
  const credentials = remote.credentials;
  if (!isRecord(credentials)) return false;
  return (
    typeof value.effect === 'function' &&
    typeof locale.register === 'function' &&
    typeof locale.bind === 'function' &&
    typeof slots.inject === 'function' &&
    typeof slots.register === 'function' &&
    typeof credentials.describe === 'function' &&
    typeof credentials.set === 'function' &&
    typeof credentials.unset === 'function' &&
    typeof configForms.get === 'function'
  );
}

function localizedDefinition(language: 'en' | 'zh'): ClientDefinition {
  return {
    ...loadedDefinition,
    factory(require) {
      const plugin = loadedDefinition.factory(require);
      return {
        inject: plugin.inject,
        apply(ctx) {
          if (!isPluginCtx(ctx)) throw new Error('the fixture must provide PluginCtx');
          const localizedCtx: PluginCtx = {
            ...ctx,
            locale: {
              ...ctx.locale,
              register(namespace: string, dictionaries: Record<string, unknown>) {
                const selected = dictionaries[language];
                ctx.locale.register(namespace, isRecord(selected) ? selected : dictionaries);
              },
            },
          };
          plugin.apply(localizedCtx);
        },
      };
    },
  };
}

async function openSourcePage(language: 'en' | 'zh', section: SettingsSection) {
  return openSettingsPage({ definition: localizedDefinition(language), section });
}

async function revealNetworkField(page: SettingsPage, backendId: string, key: string) {
  let tree = await revealBackend(page, backendId);
  const detail = findNode(tree, (entry) => entry.props['data-service-detail'] === backendId);
  if (detail === undefined) throw new Error(`${backendId} must render a service detail`);
  const group = findNode(detail, (entry) => entry.props['data-service-advanced'] === backendId);
  if (group === undefined) throw new Error(`${backendId} must render an advanced group`);
  const panel = findNode(group, (entry) => entry.props['data-service-advanced-panel'] === backendId);
  if (panel === undefined) throw new Error(`${backendId} must render an advanced panel`);
  if (panel.props.inert === true) {
    const toggle = findNode(group, (entry) => entry.type === 'button' && entry.props['data-service-advanced-toggle'] === backendId);
    clickNode(toggle, `${backendId} advanced settings must be expandable`);
    tree = await page.settle();
  }
  const currentDetail = findNode(tree, (entry) => entry.props['data-service-detail'] === backendId);
  const anchors = fieldAnchors(currentDetail ?? tree, key);
  if (anchors.length !== 1) throw new Error(`${backendId} must render one ${key} field, got ${anchors.length}`);
  const field = anchors[0];
  if (field.props.hidden === true) throw new Error(`${backendId} ${key} must be visible`);
  return { tree, field };
}

function singleField(tree: FixtureElement, key: string): FixtureNode {
  const anchors = fieldAnchors(tree, key);
  if (anchors.length !== 1) throw new Error(`expected one ${key} field, got ${anchors.length}`);
  return anchors[0];
}

function menuAnchor(field: FixtureNode): FixtureNode {
  const menu = findNode(field, (entry) => entry.props['data-menu'] === true);
  if (menu === undefined) throw new Error('network mode field must render a menu');
  const button = findNode(menu, (entry) => entry.type === 'button' && entry.props.role === undefined);
  if (button === undefined) throw new Error('network mode menu must have an anchor button');
  return button;
}

async function chooseNetworkMode(page: SettingsPage, backendId: string, key: string, mode: string) {
  let opened = await revealNetworkField(page, backendId, key);
  clickNode(menuAnchor(opened.field), 'network mode menu must open');
  let tree = await page.settle();
  const field = singleField(tree, key);
  const items = findAll(field, (entry) => entry.type === 'button' && entry.props.role === 'menuitem');
  const target = items.find((entry) => entry.props['data-id'] === mode);
  clickNode(target, `${backendId} network mode menu must offer ${mode}`);
  tree = await page.settle();
  opened = { tree, field: singleField(tree, key) };
  return opened;
}

function menuLabel(field: FixtureNode): string {
  return textOf(menuAnchor(field)).trim();
}

function lastMutation(page: SettingsPage) {
  const call = page.harness.formMutateCalls.at(-1);
  if (call === undefined) throw new Error('saving must call formMutate');
  return call;
}

async function savePage(page: SettingsPage): Promise<FixtureElement> {
  clickNode(saveOf(page.getTree()), 'Save must be clickable');
  return page.settle();
}

async function n01DefaultsAndScope() {
  const services = expectedServices();
  equal(services.length, 8, 'network mode must cover eight independent external services');
  for (const service of VISIBLE_SERVICES) ok(services.includes(service), `${service} must be a network mode service`);
  const resolved = resolveSettings();
  for (const service of services) {
    equal(valueAt(resolved, `${service}.networkMode`), 'auto', `${service} must default to auto`);
    equal(valueAt(DEFAULT_SETTINGS, `${service}.networkMode`), 'auto', `${service} default tree must contain auto`);
  }
  ok(valueAt(resolved, 'http') !== undefined && !('networkMode' in Object(resolved.http)), 'http must not receive networkMode');
  equal(valueAt(resolved, 'fetchViaHostProxy'), false, 'http must keep fetchViaHostProxy');
}

async function n02SpecsResolutionAndIsolation() {
  const services = expectedServices();
  for (const service of services) {
    const key = expectedNetworkKey(service);
    const spec = SETTINGS_SPEC.find((candidate) => candidate.key === key);
    if (spec === undefined) throw new Error(`${key} must be declared`);
    equal(spec.kind, 'enum', `${key} must be an enum`);
    equal(spec.path, `${service}.networkMode`, `${key} must map to ${service}.networkMode`);
    if (spec.kind !== 'enum') throw new Error(`${key} must expose enum values`);
    same(spec.values, NETWORK_MODES, `${key} must offer auto, direct, host`);
    for (const mode of NETWORK_MODES) {
      const resolved = resolveSettings({ [key]: mode });
      equal(valueAt(resolved, `${service}.networkMode`), mode, `${key}=${mode} must reach its own service`);
      for (const other of services) {
        if (other !== service) equal(valueAt(resolved, `${other}.networkMode`), 'auto', `${key}=${mode} must not affect ${other}`);
      }
      equal(valueAt(resolved, 'fetchViaHostProxy'), false, `${key}=${mode} must not affect http`);
    }
    for (const invalid of ['proxy', '', null, 7, {}, []]) {
      equal(valueAt(resolveSettings({ [key]: invalid }), `${service}.networkMode`), 'auto', `${key} invalid input must fall back`);
    }
  }
  const zhihu = resolveSettings({ zhihuNetworkMode: 'host' });
  equal(providerSettings(zhihu, 'zhihu')?.networkMode, 'host', 'zhihu must read its own mode');
  equal(providerSettings(zhihu, 'zhihu-site')?.networkMode, 'host', 'zhihu-site must share the zhihu mode');
  const legacy = resolveSettings({ searchMode: 'quality', fetchMode: 'clean', fetchViaHostProxy: true });
  equal(legacy.searchMode, 'quality', 'legacy searchMode must keep working');
  equal(legacy.fetchMode, 'clean', 'legacy fetchMode must keep working');
  equal(legacy.fetchViaHostProxy, true, 'legacy fetchViaHostProxy must keep working');
}

async function n03UiProjectionAndBilingualCopy() {
  const services = expectedServices();
  for (const service of services) {
    const key = expectedNetworkKey(service);
    const row = SETTINGS_UI.find((candidate) => candidate.key === key);
    if (row === undefined) throw new Error(`${key} must have a settings row`);
    equal(row.card, 'backends', `${key} must live on the services card`);
    equal(row.group, `backend:${backendIdForService(service)}`, `${key} must live in its service detail`);
    equal(row.level, 'advanced', `${key} must be an advanced setting`);
    equal(row.control, 'menu', `${key} must use a menu`);
    equal(row.kind, 'enum', `${key} must project an enum`);
    same(row.options, NETWORK_MODES, `${key} must expose three options`);
    for (const dictionary of [en, zh]) {
      dictionaryText(dictionary, fieldLabelKey(key));
      dictionaryText(dictionary, fieldHintKey(key));
    }
  }
  ok(!SETTINGS_UI.some((row) => row.key.toLowerCase().includes('httpnetworkmode')), 'http must not get a network mode row');
  for (const option of NETWORK_MODES) {
    const english = dictionaryText(en, optionLabelKey(option));
    const chinese = dictionaryText(zh, optionLabelKey(option));
    ok(english.trim() !== '' && chinese.trim() !== '', `${option} must have both labels`);
  }
  const englishHint = dictionaryText(en, fieldHintKey(expectedNetworkKey(services[0])));
  const chineseHint = dictionaryText(zh, fieldHintKey(expectedNetworkKey(services[0])));
  ok(
    /direct/i.test(englishHint) &&
      /host/i.test(englishHint) &&
      /proxy/i.test(englishHint) &&
      /NO_PROXY/.test(englishHint) &&
      /VPN/i.test(englishHint) &&
      /TUN/i.test(englishHint),
    'English hint must explain direct, host, proxy, NO_PROXY and system VPN or TUN',
  );
  ok(
    /直连/.test(chineseHint) &&
      /宿主/.test(chineseHint) &&
      /代理/.test(chineseHint) &&
      /NO_PROXY/.test(chineseHint) &&
      /VPN/.test(chineseHint) &&
      /TUN/.test(chineseHint),
    'Chinese hint must explain direct, host, proxy, NO_PROXY and system VPN or TUN',
  );
  ok(
    !/resend|retry|重发|重试/i.test(englishHint) && !/resend|retry|重发|重试/i.test(chineseHint),
    'hint must not overstate retry behavior',
  );
  ok(!/[\u3400-\u9fff]/u.test(englishHint), 'English hint must not contain Chinese text');
  ok(/[\u3400-\u9fff]/u.test(chineseHint), 'Chinese hint must contain Chinese text');
  equal(dictionaryText(en, optionLabelKey('direct')), 'App direct', 'English direct label must be clear');
  equal(dictionaryText(en, optionLabelKey('host')), 'Follow host', 'English host label must be clear');
  equal(dictionaryText(zh, optionLabelKey('direct')), '应用直连', 'Chinese direct label must be clear');
  equal(dictionaryText(zh, optionLabelKey('host')), '跟随宿主', 'Chinese host label must be clear');
}

async function n04DetailAdvancedMenus() {
  const section = settingsSection();
  const page = await openSourcePage('en', section);
  for (const service of expectedServices()) {
    const backendId = backendIdForService(service);
    const key = expectedNetworkKey(service);
    const opened = await revealNetworkField(page, backendId, key);
    equal(menuLabel(opened.field), 'Auto', `${service} must show Auto before any change`);
    clickNode(menuAnchor(opened.field), `${service} network mode menu must open`);
    const tree = await page.settle();
    const field = singleField(tree, key);
    const items = findAll(field, (entry) => entry.type === 'button' && entry.props.role === 'menuitem');
    same(
      items.map((entry) => entry.props['data-id']),
      NETWORK_MODES,
      `${service} menu must list auto, direct, host in order`,
    );
    same(
      items.map((entry) => textOf(entry)),
      ['Auto', 'App direct', 'Follow host'],
      `${service} menu must use the English option labels`,
    );
    clickNode(
      items.find((entry) => entry.props['data-id'] === 'auto'),
      `${service} must close its menu`,
    );
    await page.settle();
  }
}

async function n05ChinesePageLabels() {
  const section = settingsSection();
  const page = await openSourcePage('zh', section);
  const service = 'anysearch';
  const backendId = backendIdForService(service);
  const key = expectedNetworkKey(service);
  const opened = await revealNetworkField(page, backendId, key);
  ok(textOf(opened.field).includes('网络模式'), 'Chinese detail must show the network mode label');
  equal(menuLabel(opened.field), '自动', 'Chinese menu must show 自动 by default');
  clickNode(menuAnchor(opened.field), 'Chinese network mode menu must open');
  const tree = await page.settle();
  const field = singleField(tree, key);
  const items = findAll(field, (entry) => entry.type === 'button' && entry.props.role === 'menuitem');
  same(
    items.map((entry) => textOf(entry)),
    ['自动', '应用直连', '跟随宿主'],
    'Chinese menu must use clear option labels',
  );
  ok(/NO_PROXY/.test(dictionaryText(zh, fieldHintKey(key))), 'Chinese copy must mention NO_PROXY');
  clickNode(
    items.find((entry) => entry.props['data-id'] === 'auto'),
    'Chinese menu must close',
  );
  await page.settle();
}

async function n06SaveReloadAndRestoreAuto() {
  const section = settingsSection();
  let page = await openSourcePage('en', section);
  const service = 'anysearch';
  const backendId = backendIdForService(service);
  const key = expectedNetworkKey(service);
  const otherKey = expectedNetworkKey('keenable');
  for (const mode of ['direct', 'host', 'auto']) {
    const opened = await chooseNetworkMode(page, backendId, key, mode);
    equal(menuLabel(opened.field), dictionaryText(en, optionLabelKey(mode)), `${service} must display ${mode} after selection`);
    await savePage(page);
    const call = lastMutation(page);
    same(call.ops, [{ op: 'set', path: [key], value: mode }], `saving ${mode} must write only ${key}`);
    equal(section.value[key], mode, `${key} must persist ${mode}`);
    equal(section.value[otherKey], 'auto', `${key} save must not touch ${otherKey}`);
    equal(section.value.fetchViaHostProxy, false, `${key} save must not touch fetchViaHostProxy`);
    page = await openSourcePage('en', section);
    const reloaded = await revealNetworkField(page, backendId, key);
    equal(menuLabel(reloaded.field), dictionaryText(en, optionLabelKey(mode)), `${key} must survive reload as ${mode}`);
  }
}

async function n07EveryServicePersistsAndRestores() {
  const section = settingsSection();
  let page = await openSourcePage('en', section);
  const services = expectedServices();
  const chosen = services.map((service, index) => ({
    service,
    backendId: backendIdForService(service),
    key: expectedNetworkKey(service),
    mode: index % 2 === 0 ? 'direct' : 'host',
  }));
  for (const entry of chosen) {
    await chooseNetworkMode(page, entry.backendId, entry.key, entry.mode);
    await savePage(page);
    const call = lastMutation(page);
    same(call.ops, [{ op: 'set', path: [entry.key], value: entry.mode }], `saving ${entry.key} must write one operation`);
    equal(section.value[entry.key], entry.mode, `${entry.key} must persist ${entry.mode}`);
  }
  page = await openSourcePage('en', section);
  for (const entry of chosen) {
    const opened = await revealNetworkField(page, entry.backendId, entry.key);
    equal(menuLabel(opened.field), dictionaryText(en, optionLabelKey(entry.mode)), `${entry.key} must reload as ${entry.mode}`);
  }
  for (const entry of chosen) {
    await chooseNetworkMode(page, entry.backendId, entry.key, 'auto');
    await savePage(page);
    const call = lastMutation(page);
    same(call.ops, [{ op: 'set', path: [entry.key], value: 'auto' }], `restoring ${entry.key} must write one operation`);
    equal(section.value[entry.key], 'auto', `${entry.key} must restore auto`);
  }
  page = await openSourcePage('en', section);
  for (const entry of chosen) {
    const opened = await revealNetworkField(page, entry.backendId, entry.key);
    equal(menuLabel(opened.field), 'Auto', `${entry.key} must reload as Auto after restore`);
  }
  for (const entry of chosen) equal(section.value[entry.key], 'auto', `${entry.key} must remain auto`);
}

await runChecks([
  ['N01', n01DefaultsAndScope],
  ['N02', n02SpecsResolutionAndIsolation],
  ['N03', n03UiProjectionAndBilingualCopy],
  ['N04', n04DetailAdvancedMenus],
  ['N05', n05ChinesePageLabels],
  ['N06', n06SaveReloadAndRestoreAuto],
  ['N07', n07EveryServicePersistsAndRestores],
]);
