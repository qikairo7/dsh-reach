import assert from 'node:assert/strict';
import { MAX_KEY_REFS, SETTINGS_SPEC } from '../../../src/settings.ts';
import {
  addKeyOf,
  anchorOf,
  findAll,
  findNode,
  loadClientDefinition,
  openSettingsPage,
  refusalOf,
  revealBackend,
  revealSetting,
  rowOf,
  saveOf,
  settingsSection,
  stageEdit,
  textOf,
} from '../../../scripts/helpers/client-fixture.ts';
import type { ClientFixtureOptions } from '../../../scripts/helpers/client-fixture.ts';

function open(options: ClientFixtureOptions = {}) {
  const definition = options.definition ?? loadClientDefinition();
  return openSettingsPage({ definition, section: settingsSection({ searchMode: 'quality' }), ...options });
}

const rowFields = new Set(['key', 'card', 'group', 'level', 'kind', 'control', 'options', 'min', 'max', 'fold']);

function assertProjection(rows) {
  const remaining = new Map(SETTINGS_SPEC.map((spec) => [spec.key, spec]));
  assert.ok(remaining.delete('semanticDedupThreshold'), 'the spec must declare the server-only semanticDedupThreshold');
  const seen = new Set();
  for (const row of rows) {
    const { key } = row;
    assert.ok(!seen.has(key), `${key}: duplicate settings row`);
    seen.add(key);
    const spec = remaining.get(key);
    assert.ok(spec, `${key}: unknown or server-only setting`);
    remaining.delete(key);
    for (const name of Object.keys(row)) assert.ok(rowFields.has(name), `${key}: unexpected property ${name}`);
    for (const name of ['card', 'level', 'control']) assert.equal(typeof row[name], 'string', `${key}: invalid ${name}`);
    assert.ok(row.group === null || typeof row.group === 'string', `${key}: invalid group`);
    for (const name of ['kind', 'min', 'max']) assert.equal(row[name], spec[name], `${key}: ${name} differs from the spec`);
    const options = Array.isArray(row.options) ? [...row.options] : row.options;
    assert.deepEqual(options, spec.values, `${key}: options differ from the spec`);
  }
  assert.equal(remaining.size, 0, `missing settings rows: ${[...remaining.keys()].join(', ')}`);
}

export function checkSettingsProjection(rows) {
  assertProjection(rows);
  const tag = rows.find((row) => row.key === 'anysearchTag');
  assert.ok(tag, 'anysearchTag must be available for the projection cases');
  assert.ok(!rows.some((row) => row.key === 'semanticDedupThreshold'), 'the server-only threshold stays hidden');
  const changed = (key, patch) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row));
  const hidden = { ...tag, key: 'semanticDedupThreshold', kind: 'number', min: 0, max: 1, control: 'number' };
  for (const [fault, invalid] of [
    ['missing anysearchTag', rows.filter((row) => row !== tag)],
    ['wrong kind', changed('anysearchTag', { kind: 'boolean' })],
    ['unknown key', [...rows, { ...tag, key: 'unknownSetting' }]],
    ['extra server-only row', [...rows, hidden]],
    ['duplicate anysearchTag', [...rows, { ...tag }]],
    ['extra property', changed('anysearchTag', { path: 'anysearch.tag' })],
    ['wrong min', changed('enrichTopN', { min: 1 })],
    ['wrong max', changed('enrichTopN', { max: 9 })],
    ['reordered options', changed('anysearchZone', { options: ['cn', 'auto', 'intl'] })],
    ['missing options', changed('anysearchZone', { options: undefined })],
    ['extra options', changed('anysearchTag', { options: [] })],
  ]) {
    assert.throws(() => assertProjection(invalid), assert.AssertionError, fault);
  }
}

export async function partialKeySave() {
  let stored = {};
  const page = await open({
    credentialsDescribe: () => ({ ok: true, value: stored }),
    setCredential: (ref) => {
      if (ref === 'CRAWL4AI_API_KEY') {
        stored = { ...stored, [ref]: { configured: true } };
        return { ok: true };
      }
      return { ok: false };
    },
  });
  let tree = await revealBackend(page, 'crawl4ai');
  addKeyOf(tree, 'crawl4ai').props.onClick();
  tree = await page.settle();
  addKeyOf(tree, 'crawl4ai').props.onClick();
  tree = await page.settle();
  for (const [slot, value] of [
    [1, 'key-one'],
    [2, 'key-two'],
  ] as Array<[number, string]>) {
    findNode(
      findAll(tree, (entry) => entry.props?.['data-secret'] === `crawl4ai:${slot}`)[0],
      (entry) => entry.type === 'input',
    ).props.onChange({ target: { value } });
    tree = await page.settle();
  }
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const calls = page.harness.credentialSetCalls.map(([ref]) => ref);
  if (calls.join(',') !== 'CRAWL4AI_API_KEY,CRAWL4AI_API_KEY_2') throw new Error(`the partial key save wrote ${calls.join(',')}`);
  const first = findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:1')[0];
  if (findNode(first, (entry) => entry.type === 'input') !== undefined) throw new Error('the first key was saved but kept its input box');
  if (!/configured/u.test(textOf(first))) throw new Error('the saved first key does not read as configured');
  const secondInput = findNode(
    findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0],
    (entry) => entry.type === 'input',
  );
  if (secondInput?.props.value !== 'key-two') throw new Error('the failed second key lost its draft');
  const message = findAll(tree, (entry) => entry.props?.['data-message'] === 'crawl4ai')[0];
  if (message === undefined || !/could not be saved/u.test(textOf(message)))
    throw new Error('the failed second key reported no failure message');
}

export async function probeSignals() {
  const calls = [];
  const definition = loadClientDefinition({
    fetch: (input, init) => {
      calls.push({ input: String(input), init });
      return Promise.reject(new Error('gate host offline'));
    },
  });
  const page = await open({ definition });
  const probe = findAll(
    page.getTree(),
    (entry) => entry.type === 'button' && textOf(entry) === 'Verify search' && entry.props?.disabled === false,
  )[0];
  assert.ok(probe, 'the page must offer a Verify search button');
  probe.props.onClick();
  const tree = await page.settle();
  if (calls.length === 0) throw new Error('the verify probe reached no host request');
  for (const call of calls) {
    if (!(call.init?.signal instanceof AbortSignal)) throw new Error(`${call.input} did not carry an AbortSignal`);
  }
  if (/Verifying/u.test(textOf(rowOf(tree, 'anysearch')))) throw new Error('a failed host probe left the row saying Verifying');
}

export async function keySlotCap() {
  const refs = {};
  for (let slot = 1; slot <= MAX_KEY_REFS; slot += 1) {
    refs[slot === 1 ? 'CRAWL4AI_API_KEY' : `CRAWL4AI_API_KEY_${slot}`] = { configured: true };
  }
  const page = await open({ credentialsDescribe: () => ({ ok: true, value: refs }) });
  const tree = await revealBackend(page, 'crawl4ai');
  const detail = findNode(tree, (entry) => entry.props?.['data-service-detail'] === 'crawl4ai');
  const slots = findAll(detail, (entry) => String(entry.props?.['data-secret'] ?? '').startsWith('crawl4ai:'));
  if (MAX_KEY_REFS !== 8) throw new Error(`the shared key cap moved to ${MAX_KEY_REFS}`);
  if (slots.length !== MAX_KEY_REFS) throw new Error(`the page rendered ${slots.length} key slots for a cap of ${MAX_KEY_REFS}`);
  await sparseKeySlots();
}

async function sparseKeySlots() {
  const stored = {};
  const sparse = await open({
    credentialsDescribe: () => ({ ok: true, value: stored }),
    setCredential: (key) => {
      stored[key] = { configured: true };
      return { ok: true };
    },
  });
  let sparseTree = await revealBackend(sparse, 'crawl4ai');
  for (let i = 0; i < 2; i += 1) {
    addKeyOf(sparseTree, 'crawl4ai').props.onClick();
    sparseTree = await sparse.settle();
  }
  for (const slot of [1, 3]) {
    const field = findNode(sparseTree, (node) => node.props?.['data-secret'] === 'crawl4ai:' + slot);
    findNode(field, (node) => node.type === 'input').props.onChange({ target: { value: 'fixture' } });
    sparseTree = await sparse.settle();
  }
  saveOf(sparseTree).props.onClick();
  const after = await sparse.settle();
  assert.equal(
    findAll(after, (node) => String(node.props?.['data-secret'] ?? '').startsWith('crawl4ai:')).length,
    3,
    'saving must not append blank slots',
  );

  const page = await open({
    credentialsDescribe: () => ({
      ok: true,
      value: { CRAWL4AI_API_KEY: { configured: true }, CRAWL4AI_API_KEY_3: { configured: true } },
    }),
    setCredential: () => ({ ok: page.harness.credentialSetCalls.length > 1 }),
  });
  let tree = await revealBackend(page, 'crawl4ai');
  const secret = (slot) => findNode(tree, (node) => node.props?.['data-secret'] === 'crawl4ai:' + slot);
  const third = secret(3);
  findNode(secret(2), (node) => node.type === 'input').props.onChange({ target: { value: 'fixture' } });
  tree = await page.settle();
  const save = saveOf(tree);
  for (let i = 0; i < 10; i += 1) save.props.onClick();
  tree = await page.settle();
  assert.equal(page.harness.credentialSetCalls.length, 1);
  assert.ok(third, 'a gap must not hide a later credential');
  assert.equal(saveOf(tree).props.disabled, false);
  saveOf(tree).props.onClick();
  tree = await page.settle();
  assert.equal(page.harness.credentialSetCalls.length, 2);
  assert.equal(saveOf(tree).props.disabled, true);
}

export async function englishVerifyReason() {
  const definition = loadClientDefinition({
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: false, code: 'WEB_PROVIDER_ERROR', message: 'probe upstream HTTP 500' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      ),
  });
  const page = await open({ definition });
  const probe = findAll(
    page.getTree(),
    (entry) => entry.type === 'button' && textOf(entry) === 'Verify search' && entry.props?.disabled === false,
  )[0];
  assert.ok(probe, 'the page must offer a Verify search button');
  probe.props.onClick();
  const tree = await page.settle();
  const message = findAll(
    tree,
    (entry) => typeof entry.props?.role === 'string' && entry.props.role === 'status' && textOf(entry).startsWith('Verify failed'),
  )
    .map((entry) => textOf(entry))
    .find((text) => text.startsWith('Verify failed'));
  if (message === undefined) throw new Error('the failed verify probe left no message');
  if (/[\u4e00-\u9fff]/u.test(message)) throw new Error(`the English page leaked a Chinese reason: ${message}`);
  if (!/temporarily unavailable/u.test(message)) throw new Error(`the English reason lost its wording: ${message}`);
}

export async function editDuringAcceptedSave() {
  const section = settingsSection();
  let calls = 0;
  let release;
  const page = await open({
    section,
    formMutate: () => {
      calls += 1;
      if (calls === 1)
        return new Promise((resolve) => {
          release = resolve;
        });
      section.revision += 1;
      return false;
    },
  });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  release(true);
  tree = await page.settle();
  const inputOf = () => findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input');
  if (inputOf().props.value !== '6')
    throw new Error(`an edit made while the save was in flight was cleared (input reads ${JSON.stringify(inputOf().props.value)})`);
  if (saveOf(tree).props.disabled !== false) throw new Error('an edit made while the save was in flight left Save disabled');
  if (page.harness.formMutateCalls.length !== 1)
    throw new Error(`the accepted save issued ${page.harness.formMutateCalls.length} mutations`);
  const fenced = section.revision;
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry === undefined) throw new Error('the edit kept after the save could not be saved again');
  if (retry.expectedRevision !== fenced)
    throw new Error(`the next save fenced with ${retry.expectedRevision} instead of the post-save revision ${fenced}`);
  if (!retry.ops.some((op) => op.path[0] === 'qualityMaxEngines')) throw new Error('the next save dropped the edit made during the wait');
  const refusal = refusalOf(tree);
  if (refusal === undefined || !/changed elsewhere/u.test(textOf(refusal)))
    throw new Error(`a conflict after the save reported ${refusal === undefined ? 'nothing' : JSON.stringify(textOf(refusal))}`);
}

export async function editDuringCleanSave() {
  let release;
  const page = await open({
    credentialsDescribe: () => ({ ok: true, value: {} }),
    setCredential: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  let tree = await revealBackend(page, 'crawl4ai');
  addKeyOf(tree, 'crawl4ai').props.onClick();
  tree = await page.settle();
  findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0], (entry) => entry.type === 'input').props.onChange({
    target: { value: 'fresh-key' },
  });
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  tree = await revealSetting(page, 'qualityMaxEngines');
  findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  if (page.harness.formMutateCalls.length !== 0)
    throw new Error(`a save with only a key edit issued ${page.harness.formMutateCalls.length} settings mutations`);
  release({ ok: true });
  tree = await page.settle();
  const inputOf = () => findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input');
  if (inputOf().props.value !== '6')
    throw new Error(`an edit made while the key write was in flight was cleared (input reads ${JSON.stringify(inputOf().props.value)})`);
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[0];
  if (retry === undefined || retry.expectedRevision !== 1)
    throw new Error(`the next save after a clean save fenced with ${retry?.expectedRevision} instead of 1`);
  if (!retry.ops.some((op) => op.path[0] === 'qualityMaxEngines'))
    throw new Error('the next save dropped the edit made during the key write');
}

export async function editDuringRefusedSave() {
  let calls = 0;
  let release;
  const page = await open({
    formMutate: () => {
      calls += 1;
      if (calls === 1)
        return new Promise((resolve) => {
          release = resolve;
        });
      return true;
    },
  });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  release(false);
  tree = await page.settle();
  const refusal = refusalOf(tree);
  if (refusal === undefined || !/refused the save/u.test(textOf(refusal)))
    throw new Error(
      `a refused save with an edit in flight reported ${refusal === undefined ? 'nothing' : JSON.stringify(textOf(refusal))}`,
    );
  if (findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.value !== '6')
    throw new Error('a refused save cleared an edit made while it was in flight');
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry === undefined) throw new Error('a retry after a refusal never reached the host');
  if (retry.expectedRevision !== 1)
    throw new Error(`the retry after a refusal fenced with ${retry.expectedRevision} instead of the host revision 1`);
  if (retry.ops.length !== 2) throw new Error(`the retry after a refusal carried ${retry.ops.length} operations instead of both edits`);
}

export async function editDuringLostSave() {
  let calls = 0;
  let release;
  const page = await open({
    formMutate: () => {
      calls += 1;
      if (calls === 1)
        return new Promise((_resolve, reject) => {
          release = reject;
        });
      return true;
    },
  });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  release(new Error('wire down'));
  tree = await page.settle();
  const failure = refusalOf(tree);
  if (failure === undefined || !/Could not reach the host/u.test(textOf(failure)))
    throw new Error('a lost write with an edit in flight was not reported as unreachable');
  if (findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.value !== '6')
    throw new Error('a lost write cleared an edit made while it was in flight');
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry?.expectedRevision !== 1)
    throw new Error(`the retry after a lost write fenced with ${retry?.expectedRevision} instead of keeping its fence 1`);
}

export async function editDuringBlockedSave() {
  let release;
  const page = await open({
    formMutate: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  if (page.harness.formMutateCalls.length !== 1)
    throw new Error(`a save blocked by an in-flight save issued ${page.harness.formMutateCalls.length} mutations`);
  release(true);
  tree = await page.settle();
  if (findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.value !== '6')
    throw new Error('the edit made during the wait was cleared even though the blocked save wrote nothing');
}

export async function editSameKeyDuringAcceptedSave() {
  let release;
  const page = await open({
    formMutate: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const switchOf = (tree) => findNode(rowOf(tree, 'keenable'), (entry) => entry.type === 'button' && entry.props?.role === 'switch');
  const initial = switchOf(page.getTree()).props['aria-checked'] === true;
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  switchOf(tree).props.onClick();
  tree = await page.settle();
  release(true);
  tree = await page.settle();
  const committed = page.harness.formMutateCalls[0].ops[0];
  if (committed.value === initial) throw new Error(`the committed save wrote ${committed.value}, the value the switch already held`);
  if (switchOf(tree).props['aria-checked'] === committed.value)
    throw new Error('the newer edit of the key being saved was replaced by the committed value');
  if (saveOf(tree).props.disabled !== false) throw new Error('the newer edit of the key being saved left Save disabled');
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry === undefined) throw new Error('the newer edit of the key being saved could not be saved again');
  if (!retry.ops.some((op) => op.path[0] === committed.path[0] && op.value === initial))
    throw new Error(`the next save sent ${JSON.stringify(retry.ops)} instead of the newer edit ${initial}`);
}

export async function fenceAfterEmptySaveFollowsHostRevision() {
  const section = settingsSection();
  const page = await open({ section });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  tree = await page.settle();
  if (page.harness.formMutateCalls.length !== 1)
    throw new Error(`the accepted save issued ${page.harness.formMutateCalls.length} mutations`);
  if (saveOf(tree).props.disabled !== true) throw new Error('this case needs an accepted save that empties the draft');
  section.revision += 7;
  const bumped = section.revision;
  findNode(anchorOf(tree, 'qualityMaxEngines'), (entry) => entry.type === 'input').props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry?.expectedRevision !== bumped)
    throw new Error(`the first edit after an accepted save fenced with ${retry?.expectedRevision} instead of the host revision ${bumped}`);
}
