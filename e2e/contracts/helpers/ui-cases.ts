import assert from 'node:assert/strict';
import type { SettingsRow } from '../../../src/client/catalog.ts';
import { MAX_KEY_REFS, SETTINGS_SPEC } from '../../../src/settings.ts';
import {
  addKeyOf as findAddKeyOf,
  anchorOf,
  findAll,
  findNode,
  loadClientDefinition,
  openSettingsPage,
  refusalOf,
  revealBackend,
  revealSetting,
  rowOf,
  saveOf as findSaveOf,
  settingsSection,
  stageEdit,
  textOf,
} from '../../../scripts/helpers/client-fixture.ts';
import type { ClientFixtureOptions, FixtureElement, FixtureNode, FixtureProps } from '../../../scripts/helpers/client-fixture.ts';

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

function secretInputOf(tree: FixtureElement, id: string, slot = 1): ChangeableFixtureNode {
  const slotNode = findAll(tree, (entry) => entry.props?.['data-secret'] === `${id}:${slot}`)[0];
  assert.ok(slotNode, `${id} must render key slot ${slot}`);
  return inputOf(slotNode, `${id} key slot ${slot} must render an editable input`);
}

function open(options: ClientFixtureOptions = {}) {
  const definition = options.definition ?? loadClientDefinition();
  return openSettingsPage({ definition, section: settingsSection({ searchMode: 'quality' }), ...options });
}

const rowFields = new Set(['key', 'card', 'group', 'level', 'kind', 'control', 'options', 'min', 'max', 'fold']);
const stringRowFields: readonly (keyof SettingsRow)[] = ['card', 'level', 'control'];
const specRowFields: readonly ('kind' | 'min' | 'max')[] = ['kind', 'min', 'max'];

function assertProjection(rows: readonly SettingsRow[]) {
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
    for (const name of stringRowFields) assert.equal(typeof row[name], 'string', `${key}: invalid ${name}`);
    assert.ok(row.group === null || typeof row.group === 'string', `${key}: invalid group`);
    for (const name of specRowFields) assert.equal(row[name], spec[name], `${key}: ${name} differs from the spec`);
    const options = Array.isArray(row.options) ? [...row.options] : row.options;
    assert.deepEqual(options, spec.values, `${key}: options differ from the spec`);
  }
  assert.equal(remaining.size, 0, `missing settings rows: ${[...remaining.keys()].join(', ')}`);
}

export function checkSettingsProjection(rows: readonly SettingsRow[]) {
  assertProjection(rows);
  const tag = rows.find((row) => row.key === 'anysearchTag');
  assert.ok(tag, 'anysearchTag must be available for the projection cases');
  assert.ok(!rows.some((row) => row.key === 'semanticDedupThreshold'), 'the server-only threshold stays hidden');
  const changed = (key: string, patch: Record<string, unknown>) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row));
  const hidden: SettingsRow = { ...tag, key: 'semanticDedupThreshold', kind: 'number', min: 0, max: 1, control: 'number' };
  const faults: ReadonlyArray<readonly [string, readonly SettingsRow[]]> = [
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
  ];
  for (const [fault, invalid] of faults) {
    assert.throws(() => assertProjection(invalid), assert.AssertionError, fault);
  }
}

export async function partialKeySave() {
  let stored: Record<string, { configured: boolean }> = {};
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
    inputOf(findAll(tree, (entry) => entry.props?.['data-secret'] === `crawl4ai:${slot}`)[0]).props.onChange({
      target: { value },
    });
    tree = await page.settle();
  }
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const calls = page.harness.credentialSetCalls.map(([ref]) => ref);
  if (calls.join(',') !== 'CRAWL4AI_API_KEY,CRAWL4AI_API_KEY_2') throw new Error(`the partial key save wrote ${calls.join(',')}`);
  const first = findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:1')[0];
  if (findNode(first, (entry) => entry.type === 'input') !== undefined) throw new Error('the first key was saved but kept its input box');
  if (!/configured/u.test(textOf(first))) throw new Error('the saved first key does not read as configured');
  const secondInput = inputOf(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0]);
  if (secondInput?.props.value !== 'key-two') throw new Error('the failed second key lost its draft');
  const message = findAll(tree, (entry) => entry.props?.['data-message'] === 'crawl4ai')[0];
  if (message === undefined || !/could not be saved/u.test(textOf(message)))
    throw new Error('the failed second key reported no failure message');
}

export async function probeSignals() {
  const calls: Array<{ input: string; init?: RequestInit }> = [];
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
  clickable(probe, 'the Verify search button must be clickable').props.onClick();
  const tree = await page.settle();
  if (calls.length === 0) throw new Error('the verify probe reached no host request');
  for (const call of calls) {
    if (!(call.init?.signal instanceof AbortSignal)) throw new Error(`${call.input} did not carry an AbortSignal`);
  }
  if (/Verifying/u.test(textOf(rowOf(tree, 'anysearch')))) throw new Error('a failed host probe left the row saying Verifying');
}

export async function keySlotCap() {
  const refs: Record<string, { configured: boolean }> = {};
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
  const stored: Record<string, { configured: boolean }> = {};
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
    inputOf(field).props.onChange({ target: { value: 'fixture' } });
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
  const secret = (slot: number) => findNode(tree, (node) => node.props?.['data-secret'] === 'crawl4ai:' + slot);
  const third = secret(3);
  inputOf(secret(2)).props.onChange({ target: { value: 'fixture' } });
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
  clickable(probe, 'the Verify search button must be clickable').props.onClick();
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
  let release: ((value: boolean) => void) | undefined;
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
  inputOf(anchorOf(tree, 'qualityMaxEngines')).props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  assert.ok(release, 'the accepted save must wait for the test release');
  release(true);
  tree = await page.settle();
  const editInput = () => inputOf(anchorOf(tree, 'qualityMaxEngines'));
  if (editInput().props.value !== '6')
    throw new Error(`an edit made while the save was in flight was cleared (input reads ${JSON.stringify(editInput().props.value)})`);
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
  let release: ((value: unknown) => void) | undefined;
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
  inputOf(findAll(tree, (entry) => entry.props?.['data-secret'] === 'crawl4ai:2')[0]).props.onChange({
    target: { value: 'fresh-key' },
  });
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  tree = await revealSetting(page, 'qualityMaxEngines');
  inputOf(anchorOf(tree, 'qualityMaxEngines')).props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  if (page.harness.formMutateCalls.length !== 0)
    throw new Error(`a save with only a key edit issued ${page.harness.formMutateCalls.length} settings mutations`);
  assert.ok(release, 'the key write must wait for the test release');
  release({ ok: true });
  tree = await page.settle();
  const editInput = () => inputOf(anchorOf(tree, 'qualityMaxEngines'));
  if (editInput().props.value !== '6')
    throw new Error(`an edit made while the key write was in flight was cleared (input reads ${JSON.stringify(editInput().props.value)})`);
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
  let release: ((value: boolean) => void) | undefined;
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
  inputOf(anchorOf(tree, 'qualityMaxEngines')).props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  assert.ok(release, 'the refused save must wait for the test release');
  release(false);
  tree = await page.settle();
  const refusal = refusalOf(tree);
  if (refusal === undefined || !/refused the save/u.test(textOf(refusal)))
    throw new Error(
      `a refused save with an edit in flight reported ${refusal === undefined ? 'nothing' : JSON.stringify(textOf(refusal))}`,
    );
  if (inputOf(anchorOf(tree, 'qualityMaxEngines')).props.value !== '6')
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
  let release: ((reason?: unknown) => void) | undefined;
  const page = await open({
    formMutate: () => {
      calls += 1;
      if (calls === 1)
        return new Promise<boolean>((_resolve, reject) => {
          release = reject;
        });
      return true;
    },
  });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  inputOf(anchorOf(tree, 'qualityMaxEngines')).props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  assert.ok(release, 'the lost save must wait for the test release');
  release(new Error('wire down'));
  tree = await page.settle();
  const failure = refusalOf(tree);
  if (failure === undefined || !/Could not reach the host/u.test(textOf(failure)))
    throw new Error('a lost write with an edit in flight was not reported as unreachable');
  if (inputOf(anchorOf(tree, 'qualityMaxEngines')).props.value !== '6')
    throw new Error('a lost write cleared an edit made while it was in flight');
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry?.expectedRevision !== 1)
    throw new Error(`the retry after a lost write fenced with ${retry?.expectedRevision} instead of keeping its fence 1`);
}

export async function editDuringBlockedSave() {
  let release: ((value: boolean) => void) | undefined;
  const page = await open({
    formMutate: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  inputOf(anchorOf(tree, 'qualityMaxEngines')).props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  if (page.harness.formMutateCalls.length !== 1)
    throw new Error(`a save blocked by an in-flight save issued ${page.harness.formMutateCalls.length} mutations`);
  assert.ok(release, 'the blocked save must wait for the test release');
  release(true);
  tree = await page.settle();
  if (inputOf(anchorOf(tree, 'qualityMaxEngines')).props.value !== '6')
    throw new Error('the edit made during the wait was cleared even though the blocked save wrote nothing');
}

export async function editSameKeyDuringAcceptedSave() {
  let release: ((value: boolean) => void) | undefined;
  const page = await open({
    formMutate: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const switchOf = (tree: FixtureElement) =>
    clickable(
      findNode(rowOf(tree, 'keenable'), (entry) => entry.type === 'button' && entry.props?.role === 'switch'),
      'keenable must render a clickable switch',
    );
  const initial = switchOf(page.getTree()).props['aria-checked'] === true;
  let tree = await stageEdit(page);
  saveOf(tree).props.onClick();
  switchOf(tree).props.onClick();
  tree = await page.settle();
  assert.ok(release, 'the accepted key save must wait for the test release');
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
  inputOf(anchorOf(tree, 'qualityMaxEngines')).props.onChange({ target: { value: '6' } });
  tree = await page.settle();
  saveOf(tree).props.onClick();
  tree = await page.settle();
  const retry = page.harness.formMutateCalls[1];
  if (retry?.expectedRevision !== bumped)
    throw new Error(`the first edit after an accepted save fenced with ${retry?.expectedRevision} instead of the host revision ${bumped}`);
}

export async function c632CredentialSaveInFlight() {
  const oldValue = 'synthetic-old';
  const newValue = 'synthetic-new';
  const section = settingsSection({ searchMode: 'quality' });
  const stored: Record<string, { configured: boolean }> = {};
  let holdDescribe = false;
  let releaseDescribe: ((value: unknown) => void) | undefined;
  let releaseSet: (() => void) | undefined;
  let setAttempts = 0;
  const page = await open({
    section,
    credentialsDescribe: () => {
      if (holdDescribe) {
        holdDescribe = false;
        return new Promise<unknown>((resolve) => {
          releaseDescribe = resolve;
        });
      }
      return { ok: true, value: { ...stored } };
    },
    setCredential: (ref) => {
      setAttempts += 1;
      if (setAttempts === 1) {
        return new Promise<unknown>((resolve) => {
          releaseSet = () => {
            stored[ref] = { configured: true };
            resolve({ ok: true });
          };
        });
      }
      stored[ref] = { configured: true };
      return { ok: true };
    },
  });
  const backend = page.definition.BACKENDS.find(
    (candidate) => candidate.freeAccess === undefined && candidate.keyKind === 'required' && candidate.refKey !== null,
  );
  assert.ok(backend, 'a required-key backend must be available');
  const refKey = backend.refKey;
  assert.ok(refKey !== null, 'the required-key backend must expose a credential reference');
  const ref = String(section.value[refKey] ?? '').trim();
  assert.ok(ref.length > 0, 'the required-key backend must resolve a credential reference');
  let tree = await revealBackend(page, backend.id);
  tree = await page.settle();
  const initialInput = secretInputOf(tree, backend.id);
  if (initialInput.props.disabled === true) throw new Error('the initial key input must be editable');
  initialInput.props.onChange({ target: { value: oldValue } });
  tree = await page.settle();
  const startSave = saveOf(tree);
  if (startSave.props.disabled === true) throw new Error('a pending key edit must enable Save');
  holdDescribe = true;
  startSave.props.onClick();
  tree = await page.settle();
  const finishDescribe = releaseDescribe;
  assert.ok(finishDescribe, 'saving a credential must read credential status');
  const problems: string[] = [];
  const note = (problem: string) => {
    if (!problems.includes(problem)) problems.push(problem);
  };
  const readSave = saveOf(tree);
  if (textOf(readSave) !== 'Saving…') note('Save did not show the saving label during the credential read');
  if (readSave.props.disabled !== true) {
    note('Save stayed enabled during the credential read');
    readSave.props.onClick();
    tree = await page.settle();
  }
  finishDescribe({ ok: true, value: { ...stored } });
  releaseDescribe = undefined;
  tree = await page.settle();
  const finishWrite = releaseSet;
  assert.ok(finishWrite, 'the delayed credential write must be in flight');
  const writeSave = saveOf(tree);
  if (textOf(writeSave) !== 'Saving…') note('Save did not show the saving label during the credential write');
  if (writeSave.props.disabled !== true) {
    note('Save stayed enabled during the credential write');
    writeSave.props.onClick();
    tree = await page.settle();
  }
  const writeInput = secretInputOf(tree, backend.id);
  const editableDuringWrite = writeInput.props.disabled !== true;
  if (editableDuringWrite) {
    writeInput.props.onChange({ target: { value: newValue } });
    tree = await page.settle();
    const editedSave = saveOf(tree);
    if (textOf(editedSave) !== 'Saving…') note('Save stopped showing the saving label after a same-slot edit');
    if (editedSave.props.disabled !== true) note('Save became enabled after a same-slot edit during the credential write');
  }
  finishWrite();
  tree = await page.settle();
  assert.equal(page.harness.credentialSetCalls.length, 1, 'the first credential write must be issued once');
  assert.equal(page.harness.credentialUnsetCalls.length, 0, 'a key save must not unset another credential');
  assert.equal(page.harness.formMutateCalls.length, 0, 'a key-only save must not mutate settings');
  if (Object.keys(stored).length !== 1 || stored[ref]?.configured !== true)
    note('the first credential write did not finish with one configured credential');
  if (editableDuringWrite) {
    const preservedSlot = findAll(tree, (entry) => entry.props?.['data-secret'] === `${backend.id}:1`)[0];
    const preserved = preservedSlot === undefined ? undefined : findNode(preservedSlot, (entry) => entry.type === 'input');
    if (!isChangeable(preserved) || preserved.props.disabled === true || preserved.props.value !== newValue) {
      note('a newer same-slot draft was not preserved after the credential write succeeded');
    } else {
      const retry = saveOf(tree);
      if (retry.props.disabled === true) {
        note('the preserved same-slot draft left Save disabled');
      } else {
        retry.props.onClick();
        tree = await page.settle();
        const calls = page.harness.credentialSetCalls;
        if (calls.length !== 2) note(`the preserved draft issued ${calls.length} credential writes instead of two`);
        else if (calls[0]?.[0] !== ref || calls[0]?.[1] !== oldValue || calls[1]?.[0] !== ref || calls[1]?.[1] !== newValue)
          note('the preserved draft did not save only the newer value');
      }
    }
  } else {
    const slot = findAll(tree, (entry) => entry.props?.['data-secret'] === `${backend.id}:1`)[0];
    const action =
      slot === undefined ? undefined : findNode(slot, (entry) => entry.type === 'button' && typeof entry.props.onClick === 'function');
    if (action === undefined || action.props.disabled === true)
      note('the key controls did not become operable after the credential write completed');
  }
  assert.equal(page.harness.credentialUnsetCalls.length, 0, 'a key save must not unset another credential');
  assert.equal(page.harness.formMutateCalls.length, 0, 'a key-only save must not mutate settings');
  assert.equal(problems.length, 0, problems.join('; '));
}

export async function c633CredentialSaveRefusalRecovery() {
  const oldValue = 'synthetic-old';
  const newValue = 'synthetic-new';
  const section = settingsSection({ searchMode: 'quality' });
  const stored: Record<string, { configured: boolean }> = {};
  let releaseFirst: ((value: unknown) => void) | undefined;
  let setAttempts = 0;
  const page = await open({
    section,
    credentialsDescribe: () => ({ ok: true, value: { ...stored } }),
    setCredential: (ref) => {
      setAttempts += 1;
      if (setAttempts === 1) {
        return new Promise<unknown>((resolve) => {
          releaseFirst = resolve;
        });
      }
      stored[ref] = { configured: true };
      return { ok: true };
    },
  });
  const backend = page.definition.BACKENDS.find(
    (candidate) => candidate.freeAccess === undefined && candidate.keyKind === 'required' && candidate.refKey !== null,
  );
  assert.ok(backend, 'a required-key backend must be available');
  const refKey = backend.refKey;
  assert.ok(refKey !== null, 'the required-key backend must expose a credential reference');
  const ref = String(section.value[refKey] ?? '').trim();
  assert.ok(ref.length > 0, 'the required-key backend must resolve a credential reference');
  let tree = await revealBackend(page, backend.id);
  tree = await page.settle();
  const initialInput = secretInputOf(tree, backend.id);
  if (initialInput.props.disabled === true) throw new Error('the initial key input must be editable');
  initialInput.props.onChange({ target: { value: oldValue } });
  tree = await page.settle();
  const startSave = saveOf(tree);
  if (startSave.props.disabled === true) throw new Error('a pending key edit must enable Save');
  startSave.props.onClick();
  tree = await page.settle();
  const finishFirst = releaseFirst;
  assert.ok(finishFirst, 'the first credential write must be in flight');
  const duringWrite = secretInputOf(tree, backend.id);
  let expectedPending = oldValue;
  if (duringWrite.props.disabled !== true) {
    duringWrite.props.onChange({ target: { value: newValue } });
    expectedPending = newValue;
    tree = await page.settle();
  }
  finishFirst({ ok: false });
  tree = await page.settle();
  const afterRefusal = secretInputOf(tree, backend.id);
  if (afterRefusal.props.disabled === true) throw new Error('the key input must be editable after a refused write');
  if (afterRefusal.props.value !== expectedPending) throw new Error('the refused write lost the pending same-slot value');
  if (refusalOf(tree) === undefined) throw new Error('a refused credential write did not show a failure alert');
  const retry = saveOf(tree);
  if (retry.props.disabled === true) throw new Error('a refused credential write left Save disabled');
  retry.props.onClick();
  tree = await page.settle();
  const setCalls = page.harness.credentialSetCalls;
  assert.equal(setCalls.length, 2, 'refusal recovery must issue exactly two credential writes');
  if (setCalls[0]?.[0] !== ref || setCalls[1]?.[0] !== ref) throw new Error('refusal recovery wrote an unexpected credential reference');
  if (setCalls[0]?.[1] !== oldValue) throw new Error('the first credential write did not carry the original pending value');
  if (setCalls[1]?.[1] !== expectedPending) throw new Error('the retry did not carry the retained same-slot pending value');
  assert.equal(page.harness.credentialUnsetCalls.length, 0, 'refusal recovery must not unset another credential');
  assert.equal(page.harness.formMutateCalls.length, 0, 'refusal recovery must not mutate settings');
  if (Object.keys(stored).length !== 1 || stored[ref]?.configured !== true)
    throw new Error('refusal recovery did not finish with one configured credential');
  if (refusalOf(tree) !== undefined) throw new Error('a successful retry left the previous failure alert visible');
  if (findNode(tree, (entry) => entry.props?.['data-message'] !== undefined) === undefined)
    throw new Error('a successful retry did not show a result message');
  const finalSlot = findAll(tree, (entry) => entry.props?.['data-secret'] === `${backend.id}:1`)[0];
  if (
    finalSlot === undefined ||
    findNode(finalSlot, (entry) => String(entry.props?.className ?? '').includes('dshws-key-saved')) === undefined
  )
    throw new Error('a successful retry did not show the configured key slot');
}
