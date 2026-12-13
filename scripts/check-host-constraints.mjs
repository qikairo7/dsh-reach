#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HTTP_PROVIDER_ID } from '../src/providers/http.ts';
import { createProviders } from '../src/index.ts';
import { resolveSettings } from '../src/settings.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PATCH = 'config/cordis.patch.yml';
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

const patchBlocks = blocks(readText(PATCH));

invariant('C131', () => {
  const manifest = JSON.parse(readText('package.json'));
  assert.ok(manifest.engines?.dsh?.trim(), 'DSH 从 package.json 顶层 engines.dsh 读取宿主范围');
  assert.equal(patchBlocks.has('tool-web'), false, '网页工具由宿主和智能体预设启用，插件不覆盖');
});

invariant('C132', () => {
  const lines = patchBlocks.get('web-fetch-http');
  assert.ok(lines !== undefined, `${PATCH} 里必须有一条 - id: web-fetch-http`);
  const body = lines.join('\n');
  assert.ok(
    /^\s+disabled:\s*true\s*$/mu.test(body),
    'web-fetch-http 那一项必须写 disabled: true：它注册的 provider id 与本插件同名，两个都注册会撞 WEB_DUPLICATE_PROVIDER',
  );
});

invariant('C133', () => {
  const providers = createProviders({ settings: () => resolveSettings(), resolveKey: async () => undefined });
  assert.equal(
    providers.http?.id,
    HTTP_PROVIDER_ID,
    '公开注册入口 createProviders 必须以 HTTP_PROVIDER_ID 注册 http 提供方，关掉 web-fetch-http 就是为了避开这个 id 冲突',
  );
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
