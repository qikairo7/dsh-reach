#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PATCH = 'config/cordis.patch.yml';
const PROVIDER = 'src/providers/http.ts';
const PROVIDER_ID = 'http';
const checks = [];

function invariant(id, body) {
  checks.push({ id, body });
}

function readText(file) {
  return readFileSync(join(ROOT, file), 'utf8');
}

function blocks(source) {
  const map = new Map();
  let current = null;
  for (const line of source.split(/\r?\n/u)) {
    const head = /^- id: (\S+)\s*$/u.exec(line);
    if (head !== null) {
      current = [];
      map.set(head[1], current);
      continue;
    }
    if (/^- /u.test(line)) {
      current = null;
      continue;
    }
    if (current !== null) current.push(line);
  }
  return map;
}

function blockOf(map, id) {
  const lines = map.get(id);
  assert.ok(lines !== undefined, `${PATCH} 里必须有一条 - id: ${id}`);
  return lines.join('\n');
}

invariant('C131', () => {
  const body = blockOf(blocks(readText(PATCH)), 'tool-web');
  assert.ok(
    !body.includes('searchSummaryMaxChars'),
    'tool-web 那一项不许声明 searchSummaryMaxChars：preset 自己的 config 压过 bundle patch，写上去不会生效',
  );
});

invariant('C132', () => {
  const body = blockOf(blocks(readText(PATCH)), 'web-fetch-http');
  assert.ok(
    /^\s+disabled:\s*true\s*$/mu.test(body),
    'web-fetch-http 那一项必须写 disabled: true：它注册的 provider id 与本插件同名，两个都注册会撞 WEB_DUPLICATE_PROVIDER',
  );
});

invariant('C133', () => {
  const source = readText(PROVIDER);
  const marker = `export const HTTP_PROVIDER_ID = '${PROVIDER_ID}';`;
  assert.ok(source.includes(marker), `${PROVIDER} 必须写 ${marker}：关掉 web-fetch-http 就是为了避开这个 id 冲突，改了它这条说明就不成立`);
});

let passed = 0;
let failed = 0;
for (const check of checks) {
  try {
    check.body();
    passed += 1;
    console.log(`${check.id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${check.id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
