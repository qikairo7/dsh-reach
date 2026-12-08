#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PROVIDER_IDS, providerEntry } from '../src/catalog.ts';
import { DEFAULT_SETTINGS, MAX_KEY_REFS, SETTINGS_SPEC, resolveSettings } from '../src/settings.ts';
import { AnySearchProvider } from '../src/providers/anysearch.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { ExaProvider } from '../src/providers/exa.ts';
import { BingProvider } from '../src/providers/bing.ts';
import { GithubProvider } from '../src/providers/github.ts';
import { XProvider } from '../src/providers/x.ts';
import { BilibiliProvider } from '../src/providers/bilibili.ts';
import { XhsProvider } from '../src/providers/xhs.ts';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../src/providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../src/providers/zhihu.ts';
import { AihotProvider } from '../src/providers/aihot.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import {
  fieldAnchors,
  findAll,
  findNode,
  loadClientDefinition,
  openSettingsPage,
  settingsSection,
  textOf,
} from './helpers/client-fixture.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const definition = loadClientDefinition();
const { SETTINGS_UI, BACKENDS, CARDS } = definition;
const checks = [];

function invariant(id, body) {
  checks.push({ id, body });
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

function anchorIn(tree, key) {
  const anchors = fieldAnchors(tree, key);
  assert.equal(anchors.length, 1, `${key} must render exactly one anchor`);
  return anchors[0];
}

function saveOf(tree) {
  return findNode(tree, (entry) => entry.type === 'button' && (textOf(entry) === 'Save' || textOf(entry) === 'Saving…'));
}

function refusalOf(tree) {
  return findNode(tree, (entry) => entry.props?.['data-save-failure'] === true);
}

function rowOf(tree, id) {
  const row = findAll(tree, (entry) => entry.props?.['data-backend'] === id)[0];
  assert.ok(row, `the ${id} row must render`);
  return row;
}

function toggleOf(tree, id) {
  return findNode(rowOf(tree, id), (entry) => entry.type === 'button' && entry.props?.role === 'switch');
}

function addKeyOf(tree, id) {
  const actions = findAll(tree, (entry) => entry.props?.['data-backend-actions'] === id)[0];
  const button = actions === undefined ? undefined : findNode(actions, (entry) => entry.type === 'button' && textOf(entry) === 'Add key');
  assert.ok(button, `the ${id} row must offer Add key`);
  return button;
}

async function stageEdit(page, id = 'github') {
  toggleOf(page.getTree(), id).props.onClick();
  return page.settle();
}

function settingsStyle() {
  const source = readFileSync(`${ROOT}/src/client/index.ts`, 'utf8');
  const marker = 'const SETTINGS_STYLE = `';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'src/client/index.ts must declare SETTINGS_STYLE');
  return source.slice(start + marker.length, source.indexOf('`;', start + marker.length));
}

function selfWrittenShadows(css) {
  const offenders = [];
  for (const match of css.matchAll(/box-shadow\s*:\s*([^;}]+)/gu)) {
    for (const layer of match[1]
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)) {
      if (!/^var\(\s*--dsw-elevation-[a-z0-9-]+\s*\)$/iu.test(layer)) offenders.push(layer);
    }
  }
  return offenders;
}

function namedColorLiterals(css) {
  const offenders = [];
  for (const match of css.matchAll(/(?:^|[;{}\s])(color|background|background-color|border-color|fill|stroke)\s*:\s*([^;{}]+)/giu)) {
    const value = match[2].replace(/var\(\s*--[\w-]+\s*(?:,\s*([^()]*))?\)/gu, '$1');
    if (/\b(?:white|black)\b/iu.test(value)) offenders.push(`${match[1]}: ${match[2].trim()}`);
  }
  return offenders;
}

function hoverOutsideHoverMedia(css) {
  const ranges = [];
  let cursor = css.indexOf('@media (hover: hover)');
  while (cursor !== -1) {
    const brace = css.indexOf('{', cursor);
    let depth = 0;
    let end = -1;
    for (let index = brace; index < css.length; index += 1) {
      if (css[index] === '{') depth += 1;
      else if (css[index] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end === -1) break;
    ranges.push([brace, end]);
    cursor = css.indexOf('@media (hover: hover)', end);
  }
  const offenders = [];
  let found = css.indexOf(':hover');
  while (found !== -1) {
    if (!ranges.some(([from, to]) => found > from && found < to)) offenders.push(css.slice(Math.max(0, found - 60), found + 7));
    found = css.indexOf(':hover', found + 1);
  }
  return offenders;
}

function styleBlockOf(svg) {
  const match = /<style>([\s\S]*?)<\/style>/u.exec(svg);
  assert.notEqual(match, null, 'the SVG carries no <style> block, so no palette can switch with the theme');
  return match[1];
}

function paletteOf(css) {
  return [...new Set(css.match(/#[0-9a-fA-F]{3,8}\b/gu) ?? [])].map((hex) => hex.toLowerCase()).sort();
}

function themeProblems(svg) {
  const problems = [];
  const drawing = svg.replace(/<style>[\s\S]*?<\/style>/u, '');
  if (/#[0-9a-fA-F]{3,8}\b/u.test(drawing)) problems.push('a colour literal sits outside the <style> block');
  if (/currentColor/u.test(svg)) problems.push('currentColor has no parent to inherit when the host renders through <img>');
  const css = styleBlockOf(svg);
  const at = css.indexOf('@media (prefers-color-scheme: dark)');
  if (at === -1) return [...problems, 'no prefers-color-scheme: dark branch'];
  const open = css.indexOf('{', at);
  let depth = 0;
  let end = -1;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    else if (css[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (end === -1) return [...problems, 'the dark branch never closes'];
  const light = paletteOf(css.slice(0, at));
  const dark = paletteOf(css.slice(open + 1, end));
  if (light.length === 0) problems.push('the light branch paints nothing');
  if (dark.length === 0) problems.push('the dark branch paints nothing');
  if (light.join() === dark.join()) problems.push('the dark branch repeats the light palette');
  return problems;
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
  const source = readFileSync(`${ROOT}/src/client/index.ts`, 'utf8');
  for (const match of source.matchAll(/credentials\[[^\]]*\](\??\.[\w$]+)?/gu)) {
    if (match[1] !== '?.configured')
      problems.push(`src/client/index.ts reads ${match[0]}, and the page may only ask whether a credential is configured`);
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
  if (SETTINGS_UI.length !== SETTINGS_SPEC.length)
    problems.push(`the page carries ${SETTINGS_UI.length} rows for ${SETTINGS_SPEC.length} fields`);
  const specKeys = SETTINGS_SPEC.map((spec) => spec.key);
  const uiKeys = [...SETTINGS_UI.map((row) => row.key)];
  for (const key of specKeys.filter((key) => !uiKeys.includes(key))) problems.push(`no row for ${key}`);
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
  if (fields.length !== SETTINGS_SPEC.length) problems.push(`${fields.length} field anchors for ${SETTINGS_SPEC.length} fields`);
  for (const key of SETTINGS_SPEC.map((spec) => spec.key)) {
    const anchors = fieldAnchors(tree, key);
    if (anchors.length !== 1) problems.push(`${key}: ${anchors.length} anchors`);
    const helps = findAll(
      anchors[0],
      (entry) =>
        entry.type === 'button' &&
        String(entry.props?.className ?? '')
          .split(' ')
          .includes('dshws-help'),
    );
    if (helps.length !== 1) problems.push(`${key}: ${helps.length} help buttons`);
    else if (typeof helps[0].props?.['aria-label'] !== 'string' || helps[0].props['aria-label'].trim() === '')
      problems.push(`${key}: the help button has no accessible name`);
  }
  report(problems, 'every field must own exactly one anchor and one named help button');
});

invariant('B11', () => {
  const problems = [];
  const source = readFileSync(`${ROOT}/src/client/index.ts`, 'utf8');
  const required = [...source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/gu)].map((match) => match[1]);
  for (const name of new Set(required)) {
    if (name !== 'react' && name !== '@deepseek-ai/dsh-client-ui-primitives') problems.push(`src/client/index.ts requires ${name}`);
  }
  const css = settingsStyle();
  if (/#[0-9a-f]{3,8}\b/iu.test(css)) problems.push('the stylesheet uses a hex colour literal');
  if (/\brgba?\(/iu.test(css)) problems.push('the stylesheet uses rgb()/rgba()');
  for (const literal of namedColorLiterals(css)) problems.push(`named colour: ${literal}`);
  for (const shadow of selfWrittenShadows(css)) problems.push(`self-written shadow: ${shadow}`);
  for (const hover of hoverOutsideHoverMedia(css)) problems.push(`:hover outside @media (hover: hover): ${hover}`);
  for (const weight of [...css.matchAll(/font-weight:\s*(\d+)/gu)].map((match) => Number(match[1]))) {
    if (weight > 500) problems.push(`font-weight ${weight}`);
  }
  if (/\b(?:bold|bolder)\b/u.test(css)) problems.push('a bold keyword');
  if (/data-ds-dark-theme|data-ds-theme-source/u.test(source)) problems.push('the script branches on a host theme attribute');
  if (!/h\(UI\./u.test(source)) problems.push('the page never calls h(Comp, props) on a host primitive');
  report(problems, 'the page uses the host module table only and takes every colour and elevation from a host token');
});

invariant('C64', () => {
  const problems = [];
  for (const file of ['assets/icon.png']) {
    const icon = readFileSync(`${ROOT}/${file}`);
    if (icon.length > 256 * 1024) problems.push(`${file}: over the 256 KiB host limit`);
    if (file.endsWith('.svg')) for (const problem of themeProblems(icon.toString('utf8'))) problems.push(`${file}: ${problem}`);
  }
  report(problems, 'the package icon must stay inside the host size limit');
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
  if (
    plainFromSandbox(BACKENDS.filter((backend) => backend.providers.length === 0).map((backend) => backend.id)).join() !== 'siliconflow'
  ) {
    problems.push('SiliconFlow is the model service and the only row that claims no provider id');
  }
  report(problems, 'the union of the rows provider lists must be the catalog, each id claimed once');
});

invariant('C96', async () => {
  const problems = [];
  const probe = async (text) => {
    const page = await open();
    findNode(anchorIn(page.getTree(), 'defaultSearchOrder'), (entry) => entry.type === 'input').props.onChange({ target: { value: text } });
    const tree = await page.settle();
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
  const cased = await probe('GitHub');
  if (cased.message !== '') problems.push(`the page rejects ${JSON.stringify(cased.message)}, the resolver would have accepted it`);
  report(problems, 'an order field must name the ids it does not know and let the resolver normalise the ones it does');
});

invariant('C99', async () => {
  const settings = () => resolveSettings({ xToolsEnabled: true });
  const resolveKey = async () => undefined;
  const factories = {
    anysearch: () => new AnySearchProvider({ settings, resolveKey }),
    keenable: () => new KeenableProvider({ settings, resolveKey }),
    tavily: () => new TavilyProvider({ settings, resolveKey }),
    firecrawl: () => new FirecrawlProvider({ settings, resolveKey }),
    crawl4ai: () => new crawl4aiProvider({ settings, resolveKey }),
    zhihu: () => new ZhihuProvider({ settings, resolveKey }),
    'zhihu-site': () => new ZhihuSiteProvider({ settings, resolveKey }),
    aihot: () => new AihotProvider({ settings }),
    exa: () => new ExaProvider({ settings, resolveKey }),
    bing: () => new BingProvider({ settings }),
    github: () => new GithubProvider({ settings, resolveKey }),
    x: () => new XProvider({ settings, resolveKey }),
    bilibili: () => new BilibiliProvider({ settings, resolveKey }),
    xhs: () => new XhsProvider({ settings, resolveKey }),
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
    if (ready !== keyless) problems.push(`${backend.id} says ${backend.keyKind} but ready() answered ${ready} without a credential`);
  }
  report(problems, 'the keyless badge on a row must be what the provider does without a credential');
});

invariant('C8', async () => {
  const problems = [];
  const order = [];
  const page = await open({
    credentialsDescribe: () => ({ ok: true, value: { KEENABLE_API_KEY: { configured: true, masked: 'ke_***' } } }),
    formMutate: () => {
      order.push('settings');
      return true;
    },
    setCredential: () => {
      order.push('credential');
      return { ok: true };
    },
  });
  let tree = page.getTree();
  addKeyOf(tree, 'keenable').props.onClick();
  tree = await page.settle();
  findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'keenable:2')[0], (entry) => entry.type === 'input').props.onChange({
    target: { value: 'fresh-key' },
  });
  tree = await page.settle();
  findNode(anchorIn(tree, 'officialDocsEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
  tree = await page.settle();
  saveOf(tree).props.onClick();
  await page.settle();
  if (order.join() !== 'settings,credential') problems.push(`one save wrote ${JSON.stringify(order)}`);
  const refused = await open({
    credentialsDescribe: () => ({ ok: true, value: { KEENABLE_API_KEY: { configured: true, masked: 'ke_***' } } }),
    formMutate: () => false,
    setCredential: () => ({ ok: true }),
  });
  let refusedTree = refused.getTree();
  addKeyOf(refusedTree, 'keenable').props.onClick();
  refusedTree = await refused.settle();
  findNode(
    findAll(refusedTree, (entry) => entry.props?.['data-secret'] === 'keenable:2')[0],
    (entry) => entry.type === 'input',
  ).props.onChange({
    target: { value: 'fresh-key' },
  });
  refusedTree = await refused.settle();
  findNode(anchorIn(refusedTree, 'officialDocsEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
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
  const github = rowOf(tree, 'github');
  findNode(github, (entry) => entry.type === 'button' && entry.props?.role === 'switch').props.onClick();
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
  findNode(rowOf(tree, 'github'), (entry) => entry.type === 'button' && entry.props?.role === 'switch').props.onClick();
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
    const status = findNode(row, (entry) =>
      String(entry.props?.className ?? '')
        .split(' ')
        .includes('dshws-status'),
    );
    if (status === undefined) problems.push(`${backend.id}: no status word`);
    else if (textOf(status).trim() === '') problems.push(`${backend.id}: an empty status word`);
    if (typeof row.props['data-key-tier'] !== 'string') problems.push(`${backend.id}: no credential tier on the row`);
  }
  report(problems, 'every backend row states its state in words beside its switch');
});

invariant('C103', async () => {
  const problems = [];
  const fresh = (await open()).getTree();
  const exaDefault = rowOf(fresh, 'exa');
  if (!/Key to fill/u.test(textOf(exaDefault))) problems.push('a backend nobody touched must say the key is to fill');
  if (findNode(exaDefault, (entry) => entry.props?.['data-state'] !== undefined) !== undefined) {
    problems.push('a backend still at its factory default must not wear a state dot');
  }
  const section = settingsSection();
  section.value = { ...section.value, xToolsEnabled: true };
  const touched = (await open({ section })).getTree();
  const xRow = rowOf(touched, 'x');
  if (!/Key to fill/u.test(textOf(xRow))) problems.push('turning a backend on must not change the words');
  if (findNode(xRow, (entry) => entry.props?.['data-state'] === 'warning') === undefined) {
    problems.push('a backend the user turned on without a key must wear the warning state');
  }
  report(problems, 'only a backend the user actually touched warns about its missing credential');
});

invariant('C104', async () => {
  const tree = (await open()).getTree();
  const problems = [];
  if (BACKENDS.length !== 15) problems.push(`${BACKENDS.length} backend rows, the page keeps a list of fifteen`);
  for (const backend of BACKENDS) {
    const row = rowOf(tree, backend.id);
    const switches = findAll(row, (entry) => entry.props?.role === 'switch');
    if (switches.length !== 1) problems.push(`${backend.id}: ${switches.length} enable switches`);
    if (findAll(row, (entry) => entry.props?.['data-field'] === backend.toggleKey).length !== 1)
      problems.push(`${backend.id}: the switch has no field anchor`);
  }
  for (const card of CARDS.map((entry) => entry.id).filter((id) => id !== 'backends')) {
    const node = findNode(tree, (entry) => entry.props?.['data-card'] === card);
    if (node === undefined) problems.push(`card ${card} does not render`);
    else if (findNode(node, (entry) => entry.type === 'button' && entry.props?.['aria-controls'] !== undefined) === undefined) {
      problems.push(`card ${card} has no summary row`);
    }
  }
  report(problems, 'thirteen backend rows carry one enable switch each, and every folded card keeps a summary row');
});

invariant('C105', async () => {
  const problems = [];
  const specKeys = new Set(SETTINGS_SPEC.map((spec) => spec.key));
  const presets = plainFromSandbox(definition.PRESETS);
  if (presets.length === 0) problems.push('the page ships no preset');
  for (const preset of presets) {
    for (const key of Object.keys(preset.values)) if (!specKeys.has(key)) problems.push(`${preset.id}: ${key} is not a declared field`);
    if (Object.keys(preset.values).length === 0) problems.push(`${preset.id}: writes nothing`);
    if (SETTINGS_UI.some((row) => String(row.key).startsWith('preset'))) problems.push('a preset must not be a stored field');
  }
  report(problems, 'a preset is a write set over declared fields only');
  const page = await open();
  let tree = page.getTree();
  const easy = findNode(
    findAll(tree, (entry) => entry.props?.['data-preset'] === 'easy')[0],
    (entry) => entry.type === 'input' && entry.props?.type === 'radio',
  );
  easy.props.onChange();
  tree = await page.settle();
  saveOf(tree).props.onClick();
  await page.settle();
  const calls = page.harness.formMutateCalls;
  if (calls.length !== 1) problems.push(`picking a preset wrote ${calls.length} mutations`);
  const written = new Set((calls[0]?.ops ?? []).map((operation) => operation.path[0]));
  const covered = presets.find((preset) => preset.id === 'easy').values;
  if (written.size === 0) problems.push('picking a preset wrote nothing');
  for (const key of written) if (!(key in covered)) problems.push(`${key} was written but the preset does not cover it`);
  for (const [key, value] of Object.entries(covered)) {
    if (page.harness.section.value[key] !== value)
      problems.push(`${key} landed on ${String(page.harness.section.value[key])}, not ${String(value)}`);
  }
  report(problems, 'a preset is a write set over declared fields and writes only what it covers');
});

invariant('C108', async () => {
  const tree = (await open()).getTree();
  const problems = [];
  const optional = BACKENDS.filter((backend) => backend.keyKind === 'optional');
  if (optional.length === 0) problems.push('no optional backend to check');
  for (const backend of optional) {
    const text = textOf(rowOf(tree, backend.id));
    if (!/Keyless, may be limited/u.test(text)) problems.push(`${backend.id}: no English "Keyless, may be limited"`);
    if (text.includes('匿名可用')) problems.push(`${backend.id}: the row promises anonymous access`);
  }
  const none = BACKENDS.filter((backend) => backend.keyKind === 'none');
  for (const backend of none) {
    const text = textOf(rowOf(tree, backend.id));
    if (!/No key needed/u.test(text)) problems.push(`${backend.id}: a keyless backend must say so`);
  }
  report(problems, 'the optional tier says it may be limited and never promises anonymous access');
});

invariant('C109', async () => {
  const tree = (await open()).getTree();
  const problems = [];
  for (const backend of BACKENDS) {
    const actions = findAll(tree, (entry) => entry.props?.['data-backend-actions'] === backend.id)[0];
    if (actions === undefined) {
      problems.push(`${backend.id}: no action row`);
      continue;
    }
    const labels = findAll(actions, (entry) => entry.type === 'button').map((entry) => textOf(entry));
    const probe = labels.filter((label) => label.startsWith('Verify '));
    if (backend.canVerify !== true) {
      if (probe.length !== 0) problems.push(`${backend.id}: a row that cannot be probed offers ${probe[0]}`);
      continue;
    }
    const searches = plainFromSandbox(backend.providers).some((id) => providerEntry(id)?.capabilities?.includes('search') === true);
    if (probe.length !== 1) problems.push(`${backend.id}: ${probe.length} verify buttons`);
    else if (searches && backend.capability === 'fetch')
      problems.push(`${backend.id}: the row probes fetch but its provider answers search`);
    else if (searches && probe[0] !== 'Verify search') problems.push(`${backend.id}: probes search but the button says ${probe[0]}`);
    else if (!searches && probe[0] !== 'Verify fetch')
      problems.push(`${backend.id}: a fetch-only row must say Verify fetch, not ${probe[0]}`);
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
    const wrapper = findNode(rowOf(tree, backend.id), (entry) =>
      String(entry.props?.className ?? '')
        .split(' ')
        .includes('dshws-backend-logo'),
    );
    if (wrapper === undefined) problems.push(`${backend.id}: the mark does not render`);
    else if (wrapper.props['aria-hidden'] !== 'true') problems.push(`${backend.id}: the mark is not hidden from assistive tech`);
  }
  report(problems, 'every backend row draws one inlined, aria-hidden mark that arrives with the page');
});

invariant('C111', async () => {
  const problems = [];
  const baseline = { KEENABLE_API_KEY: { configured: true }, EXA_API_KEY: { configured: true } };
  const stageKey = async (page) => {
    addKeyOf(page.getTree(), 'keenable').props.onClick();
    const tree = await page.settle();
    findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'keenable:2')[0], (entry) => entry.type === 'input').props.onChange({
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
  if (fenced.harness.credentialSetCalls[0]?.[0] !== 'KEENABLE_API_KEY_2') problems.push('a fenced save wrote the wrong reference');
  if (warned(tree) !== undefined) problems.push('a save over an unchanged store warned about a change that did not happen');

  let live = { ...baseline };
  const blocked = await open({ credentialsDescribe: () => ({ ok: true, value: live }) });
  tree = await stageKey(blocked);
  findNode(anchorIn(tree, 'officialDocsEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
  tree = await blocked.settle();
  live = { KEENABLE_API_KEY: { configured: true }, EXA_API_KEY: { configured: false } };
  saveOf(tree).props.onClick();
  tree = await blocked.settle();
  if (blocked.harness.credentialSetCalls.length !== 0) problems.push('a save behind a broken fence still wrote a key');
  if (blocked.harness.credentialUnsetCalls.length !== 0) problems.push('a save behind a broken fence still cleared a key');
  if (warned(tree) === undefined) problems.push('a save behind a broken fence said nothing');
  const kept = findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'keenable:2')[0], (entry) => entry.type === 'input');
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
  findNode(anchorIn(tree, 'officialDocsEnabled'), (entry) => entry.props?.role === 'switch').props.onClick();
  tree = await settings.settle();
  saveOf(tree).props.onClick();
  tree = await settings.settle();
  if (settings.harness.credentialSetCalls.length !== 1) problems.push('a settings-only change elsewhere blocked the key write');
  if (warned(tree) !== undefined) problems.push('a settings-only change elsewhere warned about a credential change');

  let orphaned = { KEENABLE_API_KEY: { configured: true }, EXA_API_KEY: { configured: true }, ORPHAN_API_KEY: { configured: true } };
  const orphan = await open({ credentialsDescribe: () => ({ ok: true, value: orphaned }) });
  tree = await stageKey(orphan);
  orphaned = { KEENABLE_API_KEY: { configured: true }, EXA_API_KEY: { configured: true }, ORPHAN_API_KEY: { configured: false } };
  saveOf(tree).props.onClick();
  tree = await orphan.settle();
  if (orphan.harness.credentialSetCalls.length !== 0) problems.push('a save behind an unowned drift still wrote a key');
  const orphanNote = findNode(tree, (entry) => entry.props?.['data-key-conflict'] === true);
  if (orphanNote === undefined || !/changed elsewhere/u.test(textOf(orphanNote)))
    problems.push('a save behind an unowned drift said nothing');
  const keptOrphan = findNode(
    findAll(tree, (entry) => entry.props?.['data-secret'] === 'keenable:2')[0],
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
  const keptBlind = findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'keenable:2')[0], (entry) => entry.type === 'input');
  if (keptBlind === undefined || keptBlind.props.value !== 'fresh-key')
    problems.push('a save that could not re-read the store dropped the draft');

  let stored = { KEENABLE_API_KEY: { configured: true } };
  let failedOnce = false;
  const retryWrite = await open({
    credentialsDescribe: () => ({ ok: true, value: stored }),
    setCredential: (ref) => {
      if (ref === 'KEENABLE_API_KEY_3' && !failedOnce) {
        failedOnce = true;
        return { ok: false };
      }
      stored = { ...stored, [ref]: { configured: true } };
      return { ok: true };
    },
  });
  addKeyOf(retryWrite.getTree(), 'keenable').props.onClick();
  tree = await retryWrite.settle();
  addKeyOf(tree, 'keenable').props.onClick();
  tree = await retryWrite.settle();
  for (const [slot, value] of [
    [2, 'key-two'],
    [3, 'key-three'],
  ]) {
    findNode(
      findAll(tree, (entry) => entry.props?.['data-secret'] === `keenable:${slot}`)[0],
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

  let clearable = { KEENABLE_API_KEY: { configured: true }, KEENABLE_API_KEY_2: { configured: true } };
  let unsetFailedOnce = false;
  const retryClear = await open({
    credentialsDescribe: () => ({ ok: true, value: clearable }),
    unsetCredential: (ref) => {
      if (ref === 'KEENABLE_API_KEY_2' && !unsetFailedOnce) {
        unsetFailedOnce = true;
        return { ok: false };
      }
      const next = { ...clearable };
      delete next[ref];
      clearable = next;
      return { ok: true };
    },
  });
  const clearRow = rowOf(retryClear.getTree(), 'keenable');
  const mark = findNode(clearRow, (entry) => entry.type === 'button' && textOf(entry) === 'Mark for clearing');
  assert.ok(mark, 'the configured keenable row must offer Mark for clearing');
  mark.props.onClick();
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

invariant('C112', () => {
  const source = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8').trim();
  assert.ok(
    /^[\s\S]*\(\(\)\s*=>\s*\{/u.test(source) && /\}\)\(\);\s*$/u.test(source),
    'the client bundle must keep its runtime declarations inside an IIFE: sibling bundles are classic scripts sharing one global lexical scope',
  );
  report([], 'the client bundle wraps its runtime declarations in an IIFE');
});

invariant('C123', async () => {
  const page = await open({ formMutate: () => false });
  let tree = page.getTree();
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
  const integerSpecs = SETTINGS_SPEC.filter(
    (spec) => spec.kind === 'number' && (spec.coerce === 'positive-integer' || spec.coerce === 'non-negative-integer'),
  );
  const decimalSpec = SETTINGS_SPEC.find((spec) => spec.kind === 'number' && spec.coerce === 'number');
  const problems = [];
  if (integerSpecs.length !== 15) problems.push(`${integerSpecs.length} integer-coerce fields in the spec, expected 15`);
  const page = await open();
  let tree = page.getTree();
  const inputOf = (key) => findNode(anchorIn(tree, key), (entry) => entry.type === 'input');
  const invalidNodeOf = (key) => findNode(anchorIn(tree, key), (entry) => entry.type === 'p' && entry.props?.['data-invalid'] === true);
  const invalidOf = (key) => invalidNodeOf(key) !== undefined;
  for (const spec of integerSpecs) {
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
    inputOf(decimalSpec.key).props.onChange({ target: { value: '0.5' } });
    tree = await page.settle();
    if (invalidOf(decimalSpec.key)) problems.push(`${decimalSpec.key}: an integer rerun rejected a decimal field`);
  }
  const beyondSafe = integerSpecs.find((spec) => spec.max === undefined);
  if (beyondSafe !== undefined) {
    inputOf(beyondSafe.key).props.onChange({ target: { value: '1e21' } });
    tree = await page.settle();
    if (!invalidOf(beyondSafe.key)) problems.push(`${beyondSafe.key}: 1e21 is not a safe integer and stayed valid`);
    if (saveOf(tree).props.disabled !== true) problems.push(`${beyondSafe.key}: 1e21 left Save enabled`);
    inputOf(beyondSafe.key).props.onChange({ target: { value: '3' } });
    tree = await page.settle();
    if (invalidOf(beyondSafe.key)) problems.push(`${beyondSafe.key}: 3 stayed invalid`);
  }
  report(problems, 'the 15 integer fields must reject 2.5 in the page and accept a whole number');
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

invariant('C126', async () => {
  let stored = {};
  const page = await open({
    credentialsDescribe: () => ({ ok: true, value: stored }),
    setCredential: (ref) => {
      if (ref === 'ZHIHU_API_KEY') {
        stored = { ...stored, [ref]: { configured: true } };
        return { ok: true };
      }
      return { ok: false };
    },
  });
  let tree = page.getTree();
  addKeyOf(tree, 'zhihu').props.onClick();
  tree = await page.settle();
  addKeyOf(tree, 'zhihu').props.onClick();
  tree = await page.settle();
  for (const [slot, value] of [
    [1, 'key-one'],
    [2, 'key-two'],
  ]) {
    findNode(
      findAll(tree, (entry) => entry.props?.['data-secret'] === `zhihu:${slot}`)[0],
      (entry) => entry.type === 'input',
    ).props.onChange({ target: { value } });
    tree = await page.settle();
  }
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const calls = page.harness.credentialSetCalls.map(([ref]) => ref);
  if (calls.join(',') !== 'ZHIHU_API_KEY,ZHIHU_API_KEY_2') {
    throw new Error(`the partial key save wrote ${calls.join(',')}`);
  }
  const first = findAll(tree, (entry) => entry.props?.['data-secret'] === 'zhihu:1')[0];
  if (findNode(first, (entry) => entry.type === 'input') !== undefined) {
    throw new Error('the first key was saved but kept its input box');
  }
  if (!/configured/u.test(textOf(first))) throw new Error('the saved first key does not read as configured');
  const second = findAll(tree, (entry) => entry.props?.['data-secret'] === 'zhihu:2')[0];
  const secondInput = findNode(second, (entry) => entry.type === 'input');
  if (secondInput?.props.value !== 'key-two') throw new Error('the failed second key lost its draft');
  const row = rowOf(tree, 'zhihu');
  const message = findAll(row, (entry) => typeof entry.props?.['data-message'] === 'string')[0];
  if (message === undefined || !/could not be saved/u.test(textOf(message))) {
    throw new Error('the failed second key reported no failure message');
  }
  report([], 'a partial key save drops the saved slots and reports only the failed one');
});

invariant('C127', async () => {
  const calls = [];
  const definitionWithFetch = loadClientDefinition({
    fetch: (input, init) => {
      calls.push({ input: String(input), init });
      return Promise.reject(new Error('gate host offline'));
    },
  });
  const page = await open({ definition: definitionWithFetch });
  const probe = findNode(page.getTree(), (entry) => entry.type === 'button' && textOf(entry) === 'Verify search');
  assert.ok(probe, 'the page must offer a Verify search button');
  probe.props.onClick();
  const tree = await page.settle();
  if (calls.length === 0) throw new Error('the verify probe reached no host request');
  for (const call of calls) {
    if (!(call.init?.signal instanceof AbortSignal)) throw new Error(`${call.input} did not carry an AbortSignal`);
  }
  const row = rowOf(tree, 'anysearch');
  if (/Verifying/u.test(textOf(row))) throw new Error('a failed host probe left the row saying Verifying');
  report([], 'every host probe carries an AbortSignal and a failed probe releases the busy state');
});

invariant('C128', async () => {
  const refs = {};
  for (let slot = 1; slot <= MAX_KEY_REFS; slot += 1) {
    refs[slot === 1 ? 'ZHIHU_API_KEY' : `ZHIHU_API_KEY_${slot}`] = { configured: true };
  }
  const page = await open({ credentialsDescribe: () => ({ ok: true, value: refs }) });
  const row = rowOf(page.getTree(), 'zhihu');
  const slots = findAll(row, (entry) => String(entry.props?.['data-secret'] ?? '').startsWith('zhihu:'));
  if (MAX_KEY_REFS !== 8) throw new Error(`the shared key cap moved to ${MAX_KEY_REFS}`);
  if (slots.length !== MAX_KEY_REFS) throw new Error(`the page rendered ${slots.length} key slots for a cap of ${MAX_KEY_REFS}`);
  report([], `the page renders the ${MAX_KEY_REFS} slots that the resolver reads`);
});

function settingAt(path) {
  let node = DEFAULT_SETTINGS;
  for (const part of path.split('.')) node = node?.[part];
  return node;
}

let passed = 0;
let failed = 0;
const skipped = 0;
for (const check of checks) {
  try {
    await check.body();
    passed += 1;
    console.log(`${check.id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${check.id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
