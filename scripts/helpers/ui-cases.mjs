import assert from 'node:assert/strict';
import { MAX_KEY_REFS } from '../../src/settings.ts';
import { findAll, findNode, loadClientDefinition, openSettingsPage, settingsSection, textOf } from './client-fixture.mjs';

function open(options = {}) {
  const definition = options.definition ?? loadClientDefinition();
  return openSettingsPage({ definition, section: settingsSection(), ...options });
}

function rowOf(tree, id) {
  const row = findAll(tree, (entry) => entry.props?.['data-backend'] === id)[0];
  assert.ok(row, `the ${id} row must render`);
  return row;
}

function saveOf(tree) {
  return findNode(tree, (entry) => entry.type === 'button' && (textOf(entry) === 'Save' || textOf(entry) === 'Saving…'));
}

function addKeyOf(tree, id) {
  const actions = findAll(tree, (entry) => entry.props?.['data-backend-actions'] === id)[0];
  const button = actions === undefined ? undefined : findNode(actions, (entry) => entry.type === 'button' && textOf(entry) === 'Add key');
  assert.ok(button, `the ${id} row must offer Add key`);
  return button;
}

export async function partialKeySave() {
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
  if (calls.join(',') !== 'ZHIHU_API_KEY,ZHIHU_API_KEY_2') throw new Error(`the partial key save wrote ${calls.join(',')}`);
  const first = findAll(tree, (entry) => entry.props?.['data-secret'] === 'zhihu:1')[0];
  if (findNode(first, (entry) => entry.type === 'input') !== undefined) throw new Error('the first key was saved but kept its input box');
  if (!/configured/u.test(textOf(first))) throw new Error('the saved first key does not read as configured');
  const secondInput = findNode(findAll(tree, (entry) => entry.props?.['data-secret'] === 'zhihu:2')[0], (entry) => entry.type === 'input');
  if (secondInput?.props.value !== 'key-two') throw new Error('the failed second key lost its draft');
  const message = findAll(rowOf(tree, 'zhihu'), (entry) => typeof entry.props?.['data-message'] === 'string')[0];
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
  const probe = findNode(page.getTree(), (entry) => entry.type === 'button' && textOf(entry) === 'Verify search');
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
    refs[slot === 1 ? 'ZHIHU_API_KEY' : `ZHIHU_API_KEY_${slot}`] = { configured: true };
  }
  const page = await open({ credentialsDescribe: () => ({ ok: true, value: refs }) });
  const slots = findAll(rowOf(page.getTree(), 'zhihu'), (entry) => String(entry.props?.['data-secret'] ?? '').startsWith('zhihu:'));
  if (MAX_KEY_REFS !== 8) throw new Error(`the shared key cap moved to ${MAX_KEY_REFS}`);
  if (slots.length !== MAX_KEY_REFS) throw new Error(`the page rendered ${slots.length} key slots for a cap of ${MAX_KEY_REFS}`);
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
  const probe = findNode(page.getTree(), (entry) => entry.type === 'button' && textOf(entry) === 'Verify search');
  assert.ok(probe, 'the page must offer a Verify search button');
  probe.props.onClick();
  const tree = await page.settle();
  const message = findAll(tree, (entry) => typeof entry.props?.['data-message'] === 'string')
    .map((entry) => textOf(entry))
    .find((text) => text.startsWith('Verify failed'));
  if (message === undefined) throw new Error('the failed verify probe left no message');
  if (/[\u4e00-\u9fff]/u.test(message)) throw new Error(`the English page leaked a Chinese reason: ${message}`);
  if (!/temporarily unavailable/u.test(message)) throw new Error(`the English reason lost its wording: ${message}`);
}
