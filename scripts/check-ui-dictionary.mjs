#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FAILURE_CLASSES } from '../src/errors.ts';
import { BACKENDS, CARDS, SETTINGS_UI } from '../src/client/catalog.ts';
import { en, zh, failureClassKey, fieldHintKey, fieldLabelKey, groupTitleKey, optionLabelKey } from '../src/client/locale.ts';
import { SETTINGS_SPEC } from '../src/settings.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const capital = (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

function usedKeys(text) {
  const used = new Set();
  for (const match of text.matchAll(/'([^'\n]*)'|"([^"\n]*)"/gu)) {
    const literal = match[1] ?? match[2];
    if (/^[A-Za-z][\w]*$/u.test(literal)) used.add(literal);
  }
  for (const row of SETTINGS_UI) {
    used.add(fieldLabelKey(row.key));
    used.add(fieldHintKey(row.key));
    for (const option of row.options ?? []) used.add(optionLabelKey(option));
    if (row.group && !row.group.startsWith('backend:')) used.add(groupTitleKey(row.group));
  }
  for (const backend of BACKENDS) {
    used.add(backend.labelKey);
    used.add(backend.descKey);
    used.add(fieldHintKey(backend.toggleKey));
    if (backend.refKey) used.add(backend.refKey);
  }
  for (const card of CARDS) used.add(card.titleKey);
  for (const failureClass of FAILURE_CLASSES) used.add(failureClassKey(failureClass));
  const modeSpec = SETTINGS_SPEC.find((spec) => spec.key === 'searchMode');
  for (const mode of modeSpec?.values ?? []) used.add(`mode${capital(mode)}Note`);
  return used;
}

export function dictionaryAudit(enDict, zhDict, used) {
  const enKeys = new Set(Object.keys(enDict));
  const zhKeys = new Set(Object.keys(zhDict));
  return {
    enCount: enKeys.size,
    zhCount: zhKeys.size,
    onlyEn: [...enKeys].filter((key) => !zhKeys.has(key)).sort(),
    onlyZh: [...zhKeys].filter((key) => !enKeys.has(key)).sort(),
    unused: [...enKeys].filter((key) => !used.has(key)).sort(),
  };
}

async function audit() {
  const names = (await readdir(join(ROOT, 'src/client'))).filter((name) => name.endsWith('.ts') && name !== 'locale.ts').sort();
  const text = (await Promise.all(names.map((name) => readFile(join(ROOT, 'src/client', name), 'utf8')))).join('\n');
  return dictionaryAudit(en, zh, usedKeys(text));
}

const CASES = [
  [
    'C150',
    async () => {
      const { enCount, zhCount, onlyEn, onlyZh } = await audit();
      assert.deepEqual([onlyEn, onlyZh], [[], []], `en and zh dictionaries must carry the same keys (${enCount} vs ${zhCount})`);
      return `${enCount} keys in both dictionaries`;
    },
  ],
  [
    'C151',
    async () => {
      const { unused } = await audit();
      assert.deepEqual(unused, [], `dictionary keys without a reader: ${unused.join(', ')}`);
      return 'every dictionary key is read by the settings page';
    },
  ],
  [
    'C182',
    () => {
      const paired = dictionaryAudit(
        { save: 'Save', saveRenamed: 'Save' },
        { save: '保存', saveRenamed: '保存' },
        new Set(['save', 'saveRenamed']),
      );
      assert.deepEqual(
        [paired.onlyEn, paired.onlyZh, paired.unused],
        [[], [], []],
        'a key present in both dictionaries and read must pass',
      );
      const drifted = dictionaryAudit({ save: 'Save', saveRenamed: 'Save' }, { save: '保存', other: '保存' }, new Set(['save']));
      assert.deepEqual(
        [drifted.onlyEn, drifted.onlyZh, drifted.unused],
        [['saveRenamed'], ['other'], ['saveRenamed']],
        'a renamed key must be reported on both sides',
      );
      const dead = dictionaryAudit({ save: 'Save', deadKey: 'Dead' }, { save: '保存', deadKey: '无读法' }, new Set(['save']));
      assert.deepEqual(dead.unused, ['deadKey'], 'a key with no reader must be reported');
      return 'a paired and read key passes; a renamed key and a key with no reader are both caught';
    },
  ],
];

let passed = 0;
let failed = 0;
for (const [id, body] of CASES) {
  try {
    const detail = await body();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
