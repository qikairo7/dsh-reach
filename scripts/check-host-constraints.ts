#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

import { HTTP_PROVIDER_ID } from '../src/providers/http.ts';
import { createProviders } from '../src/index.ts';
import { resolveSettings } from '../src/settings.ts';
import { runChecks, createInvariantRegistry } from './gates-lib.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PATCH = 'config/cordis.patch.yml';
const { invariant, asEntries } = createInvariantRegistry();
type CreateProvidersOptions = Parameters<typeof createProviders>[0];

function readText(file: string): string {
  return readFileSync(join(ROOT, file), 'utf8');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readHostManifest(): { dsh: string; toolWeb: string } {
  const manifest: unknown = JSON.parse(readText('package.json'));
  assert.ok(isRecord(manifest), 'package.json 必须是对象');
  const engines = manifest.engines;
  assert.ok(isRecord(engines), 'package.json 缺少 engines');
  const dsh = engines.dsh;
  assert.ok(typeof dsh === 'string' && dsh.trim() !== '', 'DSH 从 package.json 顶层 engines.dsh 读取宿主范围');
  const peers = manifest.peerDependencies;
  assert.ok(isRecord(peers), 'package.json 缺少 peerDependencies');
  const toolWeb = peers['@deepseek-ai/dsh-tool-web'];
  assert.ok(typeof toolWeb === 'string' && toolWeb.trim() !== '', 'package.json 缺少 @deepseek-ai/dsh-tool-web 的 peer 范围');
  return { dsh, toolWeb };
}

function blocks(source: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let current: string[] | null = null;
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
  const manifest = readHostManifest();
  assert.ok(manifest.dsh.trim(), 'DSH 从 package.json 顶层 engines.dsh 读取宿主范围');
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
  const settings: CreateProvidersOptions['settings'] = () => resolveSettings() as ReturnType<CreateProvidersOptions['settings']>;
  const resolveKey: CreateProvidersOptions['resolveKey'] = Object.assign(async () => undefined, { all: async () => [] });
  const providers = createProviders({ settings, resolveKey });
  assert.equal(
    providers.http?.id,
    HTTP_PROVIDER_ID,
    '公开注册入口 createProviders 必须以 HTTP_PROVIDER_ID 注册 http 提供方，关掉 web-fetch-http 就是为了避开这个 id 冲突',
  );
});

invariant('C134', () => {
  const manifest = readHostManifest();
  assert.equal(
    manifest.dsh,
    '0.2.2-rc.5 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5',
    'engines.dsh 只枚举兼容矩阵实测通过的版本',
  );
  assert.equal(
    manifest.toolWeb,
    '0.2.2-rc.5 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5',
    'dsh-tool-web 的 peer 范围与 engines.dsh 实测版本一致',
  );
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5']) {
    assert.equal(semver.satisfies(version, manifest.dsh), true, `engines.dsh 应接受 ${version}`);
  }
  for (const version of [
    '0.2.2-rc.3',
    '0.2.2-rc.4',
    '0.2.2-rc.6',
    '0.2.2',
    '0.2.3',
    '0.3.0-rc.0',
    '0.3.0-rc.1',
    '0.3.0',
    '0.4.0-alpha.1',
    '0.4.0-0',
    '0.4.0-rc.1',
    '0.4.0',
  ]) {
    assert.equal(semver.satisfies(version, manifest.dsh), false, `engines.dsh 应拒绝 ${version}`);
  }
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5']) {
    assert.equal(semver.satisfies(version, manifest.toolWeb), true, `dsh-tool-web peer 应接受 ${version}`);
  }
  for (const version of ['0.2.2-rc.3', '0.2.2', '0.3.0-rc.1', '0.4.0-0', '0.4.0-rc.1', '0.4.0']) {
    assert.equal(semver.satisfies(version, manifest.toolWeb), false, `dsh-tool-web peer 应拒绝 ${version}`);
  }
});

await runChecks(asEntries());
