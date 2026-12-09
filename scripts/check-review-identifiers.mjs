#!/usr/bin/env node

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, rootOf, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOC = 'docs/rules/REVIEW.md';
const GATE_ROOT = 'scripts';
const GATE_FILE = /^check-.+\.mjs$/u;
const GATE_NAME = /^check-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SCRIPT_GATE = /^scripts\/(check-[a-z0-9-]+)\.mjs$/u;
const CHECK_ID = /^[A-Z][A-Z0-9]*[0-9][A-Za-z]?$/u;
const BARE_ID = /(?<![A-Za-z0-9_$])([A-Z][A-Z0-9]*[0-9][A-Za-z]?)(?![A-Za-z0-9_$])/gu;
const SYMBOL_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const REGISTRY_NAME = /^[A-Z][A-Z0-9_]*$/u;
const PATH_EXTENSION = /\.(?:ts|mjs|yml|yaml|json|md)$/u;
const CODE_FRAGMENT = /[\s{}(),;<>"'=@$[\]]/u;
const SKIPPED_TREES = new Set(['node_modules', '.git', '.agents', 'dist', 'pack', 'tmp', '.pnpm-store']);
const CONFIG_FILES = new Set(['package.json', 'tsconfig.json']);
const MIN_TOKENS = 45;
const MIN_UNCLASSIFIED = 15;

function tokensOf(text) {
  return scanTokens(text)
    .filter((token) => !TRIVIA_KINDS.has(token.kind))
    .map((token) => ({ kind: token.kind, word: text.slice(token.start, token.end) }));
}

function isHandler(tokens, index) {
  const token = tokens[index];
  if (token === undefined) return false;
  if (token.kind === SyntaxKind.Identifier || token.kind === SyntaxKind.OpenParenToken) return true;
  return token.word === 'async';
}

function addId(ids, word) {
  for (const part of word.split('/')) if (CHECK_ID.test(part)) ids.push(part);
}

function objectKeys(tokens, open) {
  const found = [];
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.OpenBraceToken) {
      depth += 1;
      continue;
    }
    if (token.kind === SyntaxKind.CloseBraceToken) {
      depth -= 1;
      if (depth === 0) return found;
      continue;
    }
    if (depth !== 1 || tokens[index + 1]?.kind !== SyntaxKind.ColonToken || !isHandler(tokens, index + 2)) continue;
    const word =
      token.kind === SyntaxKind.Identifier ? token.word : token.kind === SyntaxKind.StringLiteral ? token.word.slice(1, -1) : null;
    if (word !== null) addId(found, word);
  }
  return found;
}

function pairKeys(tokens, open) {
  const found = [];
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.OpenBracketToken) {
      depth += 1;
      if (depth === 2 && tokens[index + 2]?.kind === SyntaxKind.CommaToken && isHandler(tokens, index + 3)) {
        const key = tokens[index + 1];
        if (key?.kind === SyntaxKind.StringLiteral) addId(found, key.word.slice(1, -1));
      }
      continue;
    }
    if (token.kind === SyntaxKind.CloseBracketToken) {
      depth -= 1;
      if (depth === 0) return found;
    }
  }
  return found;
}

export function registeredIdsOf(text) {
  const tokens = tokensOf(text);
  const ids = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.Identifier) continue;
    if (token.word === 'invariant' && tokens[index + 1]?.kind === SyntaxKind.OpenParenToken) {
      const key = tokens[index + 2];
      if (key?.kind === SyntaxKind.StringLiteral) addId(ids, key.word.slice(1, -1));
      continue;
    }
    if (!REGISTRY_NAME.test(token.word) || tokens[index + 1]?.kind !== SyntaxKind.EqualsToken) continue;
    const open = tokens[index + 2];
    if (open?.kind === SyntaxKind.OpenBraceToken) ids.push(...objectKeys(tokens, index + 2));
    else if (open?.kind === SyntaxKind.OpenBracketToken) ids.push(...pairKeys(tokens, index + 2));
  }
  return ids;
}

export function classify(token) {
  if (token === '' || CODE_FRAGMENT.test(token)) return 'unclassified';
  if (token.endsWith('/')) return 'path';
  if (token.includes('*') || PATH_EXTENSION.test(token)) return 'path';
  if (GATE_NAME.test(token) || SCRIPT_GATE.test(token)) return 'gate';
  if (CHECK_ID.test(token)) return 'id';
  if (SYMBOL_NAME.test(token)) return 'symbol';
  return 'unclassified';
}

export function gateNameOf(token) {
  const script = SCRIPT_GATE.exec(token);
  return script === null ? token : script[1];
}

function backticksOf(line) {
  const found = [];
  for (const match of line.matchAll(/`([^`\n]+)`/gu)) found.push({ token: match[1], at: match.index ?? 0 });
  return found;
}

export function lineGateNames(line) {
  return backticksOf(line)
    .filter((entry) => classify(entry.token) === 'gate')
    .map((entry) => gateNameOf(entry.token));
}

function globPatternOf(token) {
  const escaped = token
    .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    .replace(/\\\*\\\*/gu, '.*')
    .replace(/\\\*/gu, '[^/]*');
  return new RegExp(`^${escaped}$`, 'u');
}

async function repoFiles(root) {
  const files = [];
  const stack = [''];
  while (stack.length > 0) {
    const dir = stack.pop();
    const entries = await readdir(join(root, dir === '' ? '.' : dir), { withFileTypes: true });
    for (const entry of entries) {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_TREES.has(entry.name)) stack.push(path);
      } else files.push(path);
    }
  }
  return files.sort();
}

export function pathProblem(token, files, exists) {
  if (token.endsWith('/')) return exists(token.slice(0, -1)) ? null : `${token} is not a directory in this checkout`;
  if (token.includes('*')) {
    const regex = globPatternOf(token);
    return files.some((file) => regex.test(file)) ? null : `no file matches ${token}`;
  }
  if (files.includes(token) || files.some((file) => file.endsWith(`/${token}`))) return null;
  return `${token} does not exist`;
}

function escapeName(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function wordPattern(name) {
  return new RegExp(`(?<![A-Za-z0-9_$])${escapeName(name)}(?![A-Za-z0-9_$])`, 'u');
}

async function gateIds(root) {
  const gates = new Map();
  const entries = await readdir(join(root, GATE_ROOT), { withFileTypes: true });
  for (const entry of entries
    .filter((item) => item.isFile() && GATE_FILE.test(item.name))
    .sort((one, other) => (one.name < other.name ? -1 : 1))) {
    const name = entry.name.replace(/\.mjs$/u, '');
    const ids = new Set(registeredIdsOf(await readFile(join(root, GATE_ROOT, entry.name), 'utf8')));
    const moduleDir = join(root, GATE_ROOT, name);
    if (existsSync(moduleDir)) {
      for (const moduleFile of await readdir(moduleDir, { recursive: true })) {
        if (!moduleFile.endsWith('.mjs')) continue;
        for (const id of registeredIdsOf(await readFile(join(moduleDir, moduleFile), 'utf8'))) ids.add(id);
      }
    }
    gates.set(name, ids);
  }
  return gates;
}

async function corpusOf(root, files) {
  const wanted = files.filter(
    (file) =>
      file.startsWith('src/') ||
      file.startsWith('scripts/') ||
      CONFIG_FILES.has(file) ||
      (file.startsWith('config/') && file.endsWith('.json')),
  );
  let corpus = '';
  for (const file of wanted) corpus += await readFile(join(root, file), 'utf8');
  return corpus;
}

export async function audit(root) {
  const text = await readFile(join(root, DOC), 'utf8');
  const files = await repoFiles(root);
  const corpus = await corpusOf(root, files);
  const gates = await gateIds(root);
  const everyId = new Set();
  for (const ids of gates.values()) for (const id of ids) everyId.add(id);
  const findings = { path: [], gate: [], symbol: [], id: [], unclassified: [], tokens: 0 };
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const number = index + 1;
    const entries = backticksOf(line);
    if (entries.length === 0) continue;
    const names = lineGateNames(line);
    const pools =
      names.length === 0
        ? [{ label: 'any gate', ids: everyId }]
        : names.map((name) => ({ label: `scripts/${name}.mjs`, ids: gates.get(name) ?? new Set() }));
    const seen = new Set();
    for (const entry of entries) {
      findings.tokens += 1;
      const kind = classify(entry.token);
      if (kind === 'unclassified') {
        findings.unclassified.push(`${number}:${entry.token}`);
        continue;
      }
      if (kind === 'path') {
        const problem = pathProblem(entry.token, files, (path) => existsSync(join(root, path)));
        if (problem !== null) findings.path.push(`${DOC}:${number}: ${problem}`);
        continue;
      }
      if (kind === 'gate') {
        const name = gateNameOf(entry.token);
        if (!existsSync(join(root, GATE_ROOT, `${name}.mjs`)))
          findings.gate.push(`${DOC}:${number}: ${entry.token} has no ${GATE_ROOT}/${name}.mjs`);
        continue;
      }
      if (kind === 'symbol') {
        if (!wordPattern(entry.token).test(corpus))
          findings.symbol.push(`${DOC}:${number}: ${entry.token} is not defined in src, scripts or the JSON configs`);
        continue;
      }
      const id = entry.token;
      if (!pools.some((pool) => pool.ids.has(id)))
        findings.id.push(`${DOC}:${number}: ${id} is not registered by ${pools.map((pool) => pool.label).join(' + ')}`);
      seen.add(id);
    }
    if (names.length === 0) continue;
    const firstGateAt = Math.min(...entries.filter((entry) => classify(entry.token) === 'gate').map((entry) => entry.at));
    for (const match of line.slice(firstGateAt).matchAll(BARE_ID)) {
      const id = match[1];
      if (seen.has(id)) continue;
      if (!pools.some((pool) => pool.ids.has(id)))
        findings.id.push(`${DOC}:${number}: ${id} is not registered by ${pools.map((pool) => pool.label).join(' + ')}`);
      seen.add(id);
    }
  }
  return findings;
}

const root = rootOf(ROOT, process.argv.slice(2));
let cached = null;

async function currentAudit() {
  cached ??= await audit(root);
  return cached;
}

const CASES = [
  [
    'R01',
    async () => {
      const { tokens, path } = await currentAudit();
      if (tokens < MIN_TOKENS)
        throw new Error(`only ${tokens} backticked identifier(s) parsed out of ${DOC}; the scan drifted below ${MIN_TOKENS}`);
      if (path.length > 0) throw new Error(`${path.length} path(s) point nowhere: ${path.join(' | ')}`);
      return `${tokens} backticked identifiers parsed, every path exists`;
    },
  ],
  [
    'R02',
    async () => {
      const { gate } = await currentAudit();
      if (gate.length > 0) throw new Error(`${gate.length} gate name(s) have no script: ${gate.join(' | ')}`);
      return 'every backticked gate name has a script under scripts/';
    },
  ],
  [
    'R03',
    async () => {
      const { id } = await currentAudit();
      if (id.length > 0) throw new Error(`${id.length} check id(s) point nowhere: ${id.join(' | ')}`);
      return 'every check id named on a gate line is registered by that gate';
    },
  ],
  [
    'R04',
    async () => {
      const { symbol } = await currentAudit();
      if (symbol.length > 0) throw new Error(`${symbol.length} symbol(s) are not defined: ${symbol.join(' | ')}`);
      return 'every backticked symbol name is defined in src, scripts or the JSON configs';
    },
  ],
  [
    'R05',
    async () => {
      const { unclassified } = await currentAudit();
      if (unclassified.length < MIN_UNCLASSIFIED) {
        throw new Error(`only ${unclassified.length} unclassified token(s); the shape table drifted and would swallow every identifier`);
      }
      console.log(`unclassified ${unclassified.length}: ${unclassified.join(', ')}`);
      return `${unclassified.length} token(s) match no shape and are printed without failing`;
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
