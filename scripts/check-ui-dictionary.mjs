#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT = 'src/client';
const DICTIONARIES = ['en', 'zh'];
const GENERATORS = new Map([
  ['fieldLabelKey', { prefix: 'f', hyphen: false }],
  ['fieldHintKey', { prefix: 'h', hyphen: false }],
  ['optionLabelKey', { prefix: 'opt', hyphen: false }],
  ['failureClassKey', { prefix: 'fc', hyphen: true }],
  ['groupTitleKey', { prefix: 'group', hyphen: false }],
]);

function tokensOf(text) {
  return scanTokens(text)
    .filter((token) => !TRIVIA_KINDS.has(token.kind))
    .map((token) => ({ token, word: text.slice(token.start, token.end) }));
}

function literalValue(text, token) {
  return text.slice(token.start + 1, token.end - 1);
}

export function dictionaryOf(text, name) {
  const tokens = tokensOf(text);
  for (let index = 0; index + 3 < tokens.length; index += 1) {
    if (tokens[index].word !== 'const' || tokens[index + 1].word !== name || tokens[index + 2].word !== '=') continue;
    if (tokens[index + 3].token.kind !== SyntaxKind.OpenBraceToken) continue;
    const open = index + 3;
    let depth = 0;
    let close = -1;
    for (let cursor = open; cursor < tokens.length; cursor += 1) {
      const kind = tokens[cursor].token.kind;
      if (kind === SyntaxKind.OpenBraceToken) depth += 1;
      else if (kind === SyntaxKind.CloseBraceToken) {
        depth -= 1;
        if (depth === 0) {
          close = cursor;
          break;
        }
      }
    }
    if (close < 0) throw new Error(`${name} dictionary is not closed`);
    const keys = [];
    depth = 0;
    for (let cursor = open; cursor < close; cursor += 1) {
      const kind = tokens[cursor].token.kind;
      if (kind === SyntaxKind.OpenBraceToken) depth += 1;
      else if (kind === SyntaxKind.CloseBraceToken) depth -= 1;
      else if (
        depth === 1 &&
        (kind === SyntaxKind.Identifier || kind === SyntaxKind.StringLiteral) &&
        tokens[cursor + 1]?.token.kind === SyntaxKind.ColonToken
      ) {
        keys.push(kind === SyntaxKind.Identifier ? tokens[cursor].word : literalValue(text, tokens[cursor].token));
      }
    }
    return { keys, open: tokens[open].token.start, close: tokens[close].token.end };
  }
  throw new Error(`${CLIENT} has no const ${name} = { ... } dictionary`);
}

const capital = (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

function generatedKeys(text, dictionaries) {
  const tokens = tokensOf(text);
  const outside = (offset) => dictionaries.every((range) => offset < range.open || offset >= range.close);
  const literals = new Set();
  for (const { token, word } of tokens) {
    if (!outside(token.start)) continue;
    if (token.kind === SyntaxKind.StringLiteral || token.kind === SyntaxKind.NoSubstitutionTemplateLiteral)
      literals.add(literalValue(text, token));
    else if (token.kind === SyntaxKind.Identifier) literals.add(word);
  }
  const generated = new Set();
  for (const [helper, { prefix, hyphen }] of GENERATORS) {
    if (!text.includes(`const ${helper} =`)) continue;
    for (const literal of literals) {
      if (!/^[A-Za-z][A-Za-z0-9-]*$/u.test(literal)) continue;
      const base = hyphen ? literal.split('-').map(capital).join('') : capital(literal);
      generated.add(`${prefix}${base}`);
    }
  }
  return { generated, literals };
}

export function dictionaryAudit(text) {
  const dictionaries = DICTIONARIES.map((name) => dictionaryOf(text, name));
  const [en, zh] = dictionaries;
  const enKeys = new Set(en.keys);
  const zhKeys = new Set(zh.keys);
  const onlyEn = [...enKeys].filter((key) => !zhKeys.has(key)).sort();
  const onlyZh = [...zhKeys].filter((key) => !enKeys.has(key)).sort();
  const { generated, literals } = generatedKeys(text, dictionaries);
  const unused = en.keys.filter((key) => !literals.has(key) && !generated.has(key)).sort();
  return { enCount: enKeys.size, zhCount: zhKeys.size, onlyEn, onlyZh, unused };
}

async function audit() {
  const names = (await readdir(join(ROOT, CLIENT))).filter((name) => name.endsWith('.ts')).sort();
  const texts = await Promise.all(names.map((name) => readFile(join(ROOT, CLIENT, name), 'utf8')));
  return dictionaryAudit(texts.join('\n'));
}

const DICTIONARY_CORPUS = [
  'const en = { save: "Save", saveRenamed: "Save" };',
  'const zh = { save: "保存", saveRenamed: "保存" };',
  'const t = (key) => key;',
  'const labels = [t("save"), t("saveRenamed")];',
].join('\n');

const UNUSED_CORPUS = [
  'const en = { save: "Save", deadKey: "Dead" };',
  'const zh = { save: "保存", deadKey: "无读法" };',
  'const t = (key) => key;',
  'const label = t("save");',
].join('\n');

const CASES = [
  [
    'C150',
    async () => {
      const { enCount, zhCount, onlyEn, onlyZh } = await audit();
      if (onlyEn.length > 0 || onlyZh.length > 0) {
        throw new Error(
          `en and zh dictionaries must carry the same keys (${enCount} vs ${zhCount}); only en: ${onlyEn.join(', ') || 'none'}; only zh: ${onlyZh.join(', ') || 'none'}`,
        );
      }
      return `${enCount} keys in both dictionaries`;
    },
  ],
  [
    'C151',
    async () => {
      const { unused } = await audit();
      const problems = unused.map((key) => `${key} is never read by the settings page`);
      if (problems.length > 0) throw new Error(`dictionary keys without a reader: ${problems.join(' | ')}`);
      return 'every dictionary key is read by the settings page';
    },
  ],
  [
    'C182',
    () => {
      const paired = dictionaryAudit(DICTIONARY_CORPUS);
      if (paired.onlyEn.length !== 0 || paired.onlyZh.length !== 0 || paired.unused.length !== 0)
        throw new Error(
          `a key present in both dictionaries and read through t() must pass, got onlyEn ${paired.onlyEn.join(',')} onlyZh ${paired.onlyZh.join(',')} unused ${paired.unused.join(',')}`,
        );
      const drifted = dictionaryAudit(DICTIONARY_CORPUS.replace('saveRenamed: "保存"', 'other: "保存"'));
      if (drifted.onlyEn.join(',') !== 'saveRenamed' || drifted.onlyZh.join(',') !== 'other')
        throw new Error(
          `a renamed zh key must be reported on both sides, got onlyEn ${drifted.onlyEn.join(',')} onlyZh ${drifted.onlyZh.join(',')}`,
        );
      const dead = dictionaryAudit(UNUSED_CORPUS);
      if (dead.unused.join(',') !== 'deadKey') throw new Error(`a key with no reader must be reported, got ${dead.unused.join(',')}`);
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
