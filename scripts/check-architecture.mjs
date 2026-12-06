#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const IMPORT_RE = /(?:import|export)[\s\S]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g;

export const ENV_ALLOWED_FILES = Object.freeze(['src/credentials.ts', 'src/host.ts']);

export const FETCH_ALLOWED_FILES = Object.freeze(['src/http.ts', 'src/providers/http.ts', 'src/providers/anysearchClient.ts']);

const BROWSER_HALF = 'src/client/';

export const SOCKET_ALLOWED_FILES = Object.freeze(['src/pinnedFetch.ts']);

export const DNS_ALLOWED_FILES = Object.freeze(['src/host.ts']);

export const PAID_DEEPSEEK_MARKERS = Object.freeze([
  ['api.deepseek', 'com'].join('.'),
  ['/v1/tools', 'search'].join('/'),
  ['/v1/tools', 'fetch'].join('/'),
  ['x-dsh-auth', 'token'].join('-'),
]);

export function layerOf(file) {
  const rel = file.replaceAll('\\', '/');
  if (rel === 'src/index.ts') return 'index';
  if (rel.startsWith('src/providers/') || rel.startsWith('src/tools/')) return 'provider';
  if (rel.startsWith('src/')) return 'shared';
  return null;
}

function resolveTarget(fromFile, specifier) {
  let target = relative('.', resolve('.', dirname(fromFile), specifier)).replaceAll('\\', '/');
  if (!target.endsWith('.ts')) {
    target = `${target}.ts`;
  }
  return target;
}

export function findViolations(file, specifiers) {
  const layer = layerOf(file);
  if (!layer) return [];
  const violations = [];
  for (const specifier of specifiers) {
    if (!specifier.startsWith('.')) continue;
    const target = resolveTarget(file, specifier);
    const targetLayer = layerOf(target);
    if (layer === 'shared' && (targetLayer === 'provider' || targetLayer === 'index')) {
      violations.push(`${file} imports ${target} (shared must not depend on providers or index)`);
    }
    if (layer === 'provider' && targetLayer === 'index') {
      violations.push(`${file} imports ${target} (providers must not depend on index)`);
    }
  }
  return violations;
}

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(full)));
    else if (entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

export async function extractSpecifiers(file) {
  const source = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gm, '');
  const specifiers = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    specifiers.push(match[1] ?? match[2] ?? match[3]);
  }
  return specifiers;
}

export function findEnvironmentReads(file, source) {
  const reads = [];
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, '')).replace(/^\s*\/\/.*$/gm, '');
  withoutComments.split(/\r?\n/u).forEach((line, index) => {
    if (/\bprocess\b|\bctx\.config\b/u.test(line)) reads.push(`${file}:${index + 1}`);
  });
  return reads;
}

export function findDirectFetchCalls(file, source) {
  const calls = [];
  source.split(/\r?\n/u).forEach((line, index) => {
    if (/(?<![\w.])fetch\s*\(/u.test(line) && !/\basync fetch\s*\(/u.test(line)) calls.push(`${file}:${index + 1}`);
  });
  return calls;
}

export function findOutboundImports(file, source) {
  const socket = [];
  const dns = [];
  source.split(/\r?\n/u).forEach((line, index) => {
    if (/from\s*['"]node:(?:http|https)['"]|import\s*['"]node:(?:http|https)['"]/u.test(line)) socket.push(`${file}:${index + 1}`);
    if (/from\s*['"]node:dns(?:\/promises)?['"]/u.test(line)) dns.push(`${file}:${index + 1}`);
  });
  return { socket, dns };
}

async function scanSources() {
  const files = (await collect('src')).sort();
  const rel = files.map((file) => relative('.', file).replaceAll('\\', '/'));
  const texts = new Map();
  for (const file of rel) texts.set(file, await readFile(file, 'utf8'));
  return { files: rel, texts };
}

export async function a7EnvironmentReadsStayAllowlisted() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const reads = [];
  for (const file of files) {
    if (ENV_ALLOWED_FILES.includes(file)) continue;
    reads.push(...findEnvironmentReads(file, texts.get(file)));
  }
  if (reads.length > 0) throw new Error(`模块读了环境或宿主配置：${reads.join(', ')}`);
  const allowedReads = ENV_ALLOWED_FILES.flatMap((file) => findEnvironmentReads(file, texts.get(file) ?? ''));
  const allowedEnv = ENV_ALLOWED_FILES.filter((file) => /\bprocess\.env\b/u.test(texts.get(file) ?? ''));
  if (allowedReads.length === 0) throw new Error('两个白名单文件里都没扫到 process，规则可能已经失效');
  if (allowedEnv.length === 0) throw new Error('两个白名单文件里都没扫到 process.env，规则可能已经失效');
  return `${allowedReads.length} 处环境读取只落在 ${ENV_ALLOWED_FILES.join(' 与 ')}`;
}

export async function a10DirectFetchStaysAllowlisted() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const calls = [];
  for (const file of files) {
    if (file.startsWith(BROWSER_HALF)) continue;
    if (FETCH_ALLOWED_FILES.includes(file)) continue;
    calls.push(...findDirectFetchCalls(file, texts.get(file)));
  }
  if (calls.length > 0) throw new Error(`模块直接调了 fetch(：${calls.join(', ')}`);
  const allowlisted = FETCH_ALLOWED_FILES.filter((file) => findDirectFetchCalls(file, texts.get(file) ?? '').length > 0);
  if (allowlisted.length === 0) throw new Error('三个白名单文件里都没扫到 fetch(，规则可能已经失效');
  return `${allowlisted.length} 个白名单模块各自持有出网入口`;
}

export async function c65NoPaidMarkersInSource() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const hits = [];
  for (const file of files) {
    for (const marker of PAID_DEEPSEEK_MARKERS) {
      if (texts.get(file).includes(marker)) hits.push(`${file} contains ${marker}`);
    }
  }
  if (hits.length > 0) throw new Error(hits.join('; '));
}

export async function c66NoPaidMarkersInScripts() {
  const entries = await readdir('scripts', { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && /\.(?:js|mjs)$/u.test(entry.name))
    .map((entry) => `scripts/${entry.name}`)
    .sort();
  if (files.length === 0) throw new Error('scripts/ 里扫不到任何脚本');
  const hits = [];
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    for (const marker of PAID_DEEPSEEK_MARKERS) {
      if (text.includes(marker)) hits.push(`${file} contains ${marker}`);
    }
  }
  if (hits.length > 0) throw new Error(hits.join('; '));
}

export async function c67NoMcpDependency() {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  const names = Object.keys(deps);
  if (names.length === 0) throw new Error('package.json 里读不到任何依赖，规则不能算通过');
  const mcp = names.filter((name) => name.startsWith('@modelcontextprotocol/'));
  if (mcp.length > 0) throw new Error(`依赖里出现 MCP 服务器：${mcp.join(', ')}`);
}

export async function c69SigningSandboxStaysIsolated() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const importPattern = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?(child_process|worker_threads|vm)['"]/gu;
  const spawners = [];
  const vmUsers = [];
  for (const file of files) {
    for (const match of (texts.get(file) ?? '').matchAll(importPattern)) {
      const module = match[1];
      if (module === 'child_process' || module === 'worker_threads') spawners.push(`${file} -> ${module}`);
      if (module === 'vm') vmUsers.push(file);
    }
  }
  if (spawners.length > 0) throw new Error(`src/ 里出现子进程或线程模块：${spawners.join(', ')}`);
  if (vmUsers.length !== 1 || vmUsers[0] !== 'src/tools/xhs/vm.ts') {
    throw new Error(`vm 模块只能出现在 src/tools/xhs/vm.ts，实际：${vmUsers.join(', ') || '无'}`);
  }
  const source = texts.get('src/tools/xhs/vm.ts') ?? '';
  const sandboxes = sandboxObjects(source);
  if (sandboxes.length === 0) throw new Error('vm.ts 里找不到 vm.createContext(...) 调用，规则失效');
  const forbidden = /(?:^|[{,\s])(process|env|globalThis|global)\s*:/u;
  sandboxes.forEach((argument, index) => {
    if (forbidden.test(argument))
      throw new Error(`vm.ts 第 ${index + 1} 处 createContext 的沙箱对象带了 process/env/global/globalThis 键：${argument.trim()}`);
  });
  return `vm 只在 vm.ts，子进程/线程 0，${sandboxes.length} 处沙箱对象都无 process/env/global/globalThis`;
}

function sandboxObjects(source) {
  const needle = 'vm.createContext(';
  const out = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf(needle, from);
    if (at < 0) return out;
    let depth = 1;
    let index = at + needle.length;
    for (; index < source.length && depth > 0; index += 1) {
      if (source[index] === '(') depth += 1;
      else if (source[index] === ')') depth -= 1;
    }
    out.push(source.slice(at + needle.length, index - 1));
    from = index;
  }
}

export async function b10DependencyDirection() {
  const files = (await collect('src')).sort();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = [];
  for (const file of files) {
    const rel = relative('.', file).replaceAll('\\', '/');
    violations.push(...findViolations(rel, await extractSpecifiers(file)));
  }
  if (violations.length > 0) throw new Error(violations.join('; '));
  return `${files.length} 个模块单向依赖`;
}

export async function b10OutboundLayersAreSingle() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = [];
  const socketUsers = [];
  const dnsUsers = [];
  for (const file of files) {
    const found = findOutboundImports(file, texts.get(file));
    if (!SOCKET_ALLOWED_FILES.includes(file) && found.socket.length > 0) violations.push(...found.socket);
    if (!DNS_ALLOWED_FILES.includes(file) && found.dns.length > 0) violations.push(...found.dns);
    if (found.socket.length > 0) socketUsers.push(file);
    if (found.dns.length > 0) dnsUsers.push(file);
  }
  if (violations.length > 0) throw new Error(`出网模块越界：${violations.join(', ')}`);
  if (socketUsers.length === 0) throw new Error('扫不到任何 socket 层导入，规则可能已经失效');
  if (dnsUsers.length === 0) throw new Error('扫不到任何 DNS 导入，规则可能已经失效');
  return `socket 只在 ${socketUsers.join(', ')}，DNS 只在 ${dnsUsers.join(', ')}`;
}

const CHECKS = {
  A7: a7EnvironmentReadsStayAllowlisted,
  'A10/C68': a10DirectFetchStaysAllowlisted,
  B10: b10DependencyDirection,
  B10_OUTBOUND: b10OutboundLayersAreSingle,
  C65: c65NoPaidMarkersInSource,
  C66: c66NoPaidMarkersInScripts,
  C67: c67NoMcpDependency,
  C69: c69SigningSandboxStaysIsolated,
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let passed = 0;
  let failed = 0;
  for (const [id, check] of Object.entries(CHECKS)) {
    try {
      const detail = await check();
      passed += 1;
      console.log(`${id} ok${typeof detail === 'string' ? `: ${detail}` : ''}`);
    } catch (error) {
      failed += 1;
      const message = String(error?.message ?? error).split('\n')[0];
      console.error(`${id} FAIL: ${message}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
