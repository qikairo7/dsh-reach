#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SyntaxKind, gateFilesUnder, gateLoadSources, lineOf, lineStarts, tokenize } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

export const ENV_ALLOWED_FILES = Object.freeze(['src/credentials.ts', 'src/host.ts']);

export const FETCH_ALLOWED_FILES = Object.freeze(['src/http.ts', 'src/providers/http.ts', 'src/providers/anysearchClient.ts']);

export const WREQ_ALLOWED_FILES = Object.freeze(['src/tools/wire.ts']);

const BROWSER_HALF = 'src/client/';

export const SOCKET_ALLOWED_FILES = Object.freeze(['src/pinnedFetch.ts']);

export const DNS_ALLOWED_FILES = Object.freeze(['src/host.ts']);

export const CORE_FILES = Object.freeze([
  'src/authority.ts',
  'src/cache.ts',
  'src/catalog.ts',
  'src/clean.ts',
  'src/deadline.ts',
  'src/domains.ts',
  'src/searchResults.ts',
  'src/enrich.ts',
  'src/errors.ts',
  'src/intent.ts',
  'src/keyring.ts',
  'src/news.ts',
  'src/officialDocs.ts',
  'src/providerRunner.ts',
  'src/quality.ts',
  'src/query.ts',
  'src/quotaStore.ts',
  'src/roles.ts',
  'src/routing.ts',
  'src/routingPolicy.ts',
  'src/settings.ts',
  'src/summarize.ts',
  'src/technical.ts',
  'src/text.ts',
]);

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

export async function extractSpecifiers(file) {
  const source = await readFile(file, 'utf8');
  return scanRuntimeEdges(source).map((edge) => edge.specifier);
}

export function findEnvironmentReads(file, source) {
  const tokens = tokenize(source);
  const starts = lineStarts(source);
  const lines = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.Identifier && token.word === 'process') lines.add(lineOf(starts, token.start));
    if (token.word === 'ctx' && tokens[index + 1]?.kind === SyntaxKind.DotToken && tokens[index + 2]?.word === 'config')
      lines.add(lineOf(starts, token.start));
  }
  return [...lines].map((line) => `${file}:${line}`);
}

export function findDirectFetchCalls(file, source) {
  const tokens = tokenize(source);
  const starts = lineStarts(source);
  const lines = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.Identifier || token.word !== 'fetch') continue;
    if (tokens[index + 1]?.kind !== SyntaxKind.OpenParenToken) continue;
    const previous = tokens[index - 1];
    if (previous?.kind === SyntaxKind.DotToken || previous?.kind === SyntaxKind.AsyncKeyword) continue;
    lines.add(lineOf(starts, token.start));
  }
  return [...lines].map((line) => `${file}:${line}`);
}

export function findOutboundImports(file, source) {
  const socket = [];
  const dns = [];
  for (const edge of scanRuntimeEdges(source)) {
    if (edge.specifier === 'node:http' || edge.specifier === 'node:https') socket.push(`${file}:${edge.line}`);
    if (edge.specifier === 'node:dns' || edge.specifier === 'node:dns/promises') dns.push(`${file}:${edge.line}`);
  }
  return { socket, dns };
}

async function scanSources() {
  const files = await gateFilesUnder('.', 'src', '.ts');
  const texts = new Map((await gateLoadSources('.', files)).map(({ file, text }) => [file, text]));
  return { files, texts };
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
  const files = [...(await gateFilesUnder('.', 'scripts', '.js')), ...(await gateFilesUnder('.', 'scripts', '.mjs'))];
  const contractFiles = [...(await gateFilesUnder('.', 'e2e/contracts', '.js')), ...(await gateFilesUnder('.', 'e2e/contracts', '.mjs'))];
  files.push(...contractFiles);
  if (files.length === 0) throw new Error('scripts/ 里扫不到任何脚本');
  if (contractFiles.length === 0) throw new Error('e2e/contracts/ 是空的，契约门禁不能算通过');
  const entryNames = files
    .filter((file) => /^(?:scripts|e2e\/contracts)\/check-[^/]+\.mjs$/u.test(file))
    .map((file) => file.split('/').pop());
  const seenEntries = new Set();
  for (const name of entryNames) {
    if (seenEntries.has(name)) throw new Error(`门禁入口名重复：${name}，根路径之间不能重名`);
    seenEntries.add(name);
  }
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
  const spawners = [];
  const vmUsers = [];
  for (const file of files) {
    const source = texts.get(file) ?? '';
    for (const module of ['child_process', 'worker_threads']) {
      if (importsModuleAtRuntime(source, module) || importsModuleAtRuntime(source, `node:${module}`)) spawners.push(`${file} -> ${module}`);
    }
    if (importsModuleAtRuntime(source, 'vm') || importsModuleAtRuntime(source, 'node:vm')) vmUsers.push(file);
  }
  if (spawners.length > 0) throw new Error(`src/ 里出现子进程或线程模块：${spawners.join(', ')}`);
  if (vmUsers.length > 0) throw new Error(`src/ 里出现 vm 模块：${vmUsers.join(', ')}`);
  return '子进程、线程与 vm 模块均为 0';
}

function importClauseIsTypeOnly(tokens, keywordIndex, fromIndex) {
  if (tokens[keywordIndex + 1]?.kind === SyntaxKind.TypeKeyword) return true;
  let depth = 0;
  let expectsSpecifier = false;
  let sawTypeSpecifier = false;
  for (let index = keywordIndex + 1; index < fromIndex; index += 1) {
    const kind = tokens[index].kind;
    if (kind === SyntaxKind.OpenBraceToken) {
      depth += 1;
      if (depth === 1) expectsSpecifier = true;
      continue;
    }
    if (kind === SyntaxKind.CloseBraceToken) {
      depth -= 1;
      continue;
    }
    if (depth === 0) return false;
    if (kind === SyntaxKind.CommaToken) {
      expectsSpecifier = true;
      continue;
    }
    if (!expectsSpecifier) continue;
    if (kind !== SyntaxKind.TypeKeyword) return false;
    expectsSpecifier = false;
    sawTypeSpecifier = true;
  }
  return depth === 0 && sawTypeSpecifier;
}

export function importsModuleAtRuntime(source, moduleName) {
  const tokens = tokenize(source);
  const text = (token) => token.word;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.StringLiteral || text(token).slice(1, -1) !== moduleName) continue;
    const previous = tokens[index - 1];
    if (previous?.kind === SyntaxKind.ImportKeyword) return true;
    if (previous?.kind === SyntaxKind.OpenParenToken && tokens[index - 2]?.kind === SyntaxKind.ImportKeyword) {
      if (tokens[index - 3]?.kind !== SyntaxKind.TypeOfKeyword) return true;
      continue;
    }
    if (previous?.kind === SyntaxKind.OpenParenToken && isRequireCall(tokens, index - 1, text)) return true;
    if (previous?.kind !== SyntaxKind.FromKeyword) continue;
    let cursor = index - 2;
    while (cursor >= 0 && tokens[cursor].kind !== SyntaxKind.ImportKeyword && tokens[cursor].kind !== SyntaxKind.ExportKeyword) {
      if (tokens[cursor].kind === SyntaxKind.SemicolonToken) break;
      cursor -= 1;
    }
    if (cursor < 0 || tokens[cursor].kind === SyntaxKind.SemicolonToken) continue;
    if (importClauseIsTypeOnly(tokens, cursor, index - 1)) continue;
    return true;
  }
  return false;
}

function isRequireCall(tokens, openIndex, text) {
  const callee = tokens[openIndex - 1];
  if (callee?.kind === SyntaxKind.RequireKeyword) return true;
  if (callee?.kind === SyntaxKind.Identifier) return text(callee) === 'createRequire';
  if (callee?.kind !== SyntaxKind.CloseParenToken) return false;
  let depth = 0;
  for (let index = openIndex - 1; index >= 0; index -= 1) {
    if (tokens[index].kind === SyntaxKind.CloseParenToken) depth += 1;
    else if (tokens[index].kind === SyntaxKind.OpenParenToken) {
      depth -= 1;
      if (depth === 0) return tokens[index - 1]?.kind === SyntaxKind.Identifier && text(tokens[index - 1]) === 'createRequire';
    }
  }
  return false;
}

export async function c126WreqImportersStayRegistered() {
  const corpus = [
    ["import { createTransport } from 'wreq-js';", true],
    ["import type { Transport } from 'wreq-js';", false],
    ["import { type Transport } from 'wreq-js';", false],
    ["import { type Transport, createTransport } from 'wreq-js';", true],
    ["export type { Transport } from 'wreq-js';", false],
    ["export { type Transport } from 'wreq-js';", false],
    ["import defaultExport from 'wreq-js';", true],
    ["const wreq = await import('wreq-js');", true],
    ["const wreq = require('wreq-js');", true],
    ["const wreq = createRequire(import.meta.url)('wreq-js');", true],
    ["const label = require('not-wreq-js');", false],
    ["const text2 = 'require(`wreq-js`)';", false],
    ["type Transport = typeof import('wreq-js').Transport;", false],
    ["const label = 'wreq-js';", false],
    ["// import { createTransport } from 'wreq-js';", false],
    ["const text = `from 'wreq-js'`;", false],
    ["const regex = /from 'wreq-js'/u;", false],
  ];
  for (const [source, expected] of corpus) {
    if (importsModuleAtRuntime(source, 'wreq-js') !== expected) {
      throw new Error(`wreq-js 登记语料判错：${JSON.stringify(source)} 期望 ${String(expected)}`);
    }
  }
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const importers = files.filter((file) => importsModuleAtRuntime(texts.get(file) ?? '', 'wreq-js'));
  if (importers.length === 0) throw new Error('src/ 里扫不到运行期 import wreq-js 的模块，规则可能已经失效');
  const unregistered = importers.filter((file) => !WREQ_ALLOWED_FILES.includes(file));
  if (unregistered.length > 0) throw new Error(`wreq-js 出网模块未在 WREQ_ALLOWED_FILES 登记：${unregistered.join(', ')}`);
  const stale = WREQ_ALLOWED_FILES.filter((file) => !importers.includes(file));
  if (stale.length > 0) throw new Error(`WREQ_ALLOWED_FILES 登记了不运行期 import wreq-js 的文件：${stale.join(', ')}`);
  return `${importers.length} 个 wreq-js 模块都在出网白名单里`;
}

export async function b10DependencyDirection() {
  const files = await gateFilesUnder('.', 'src', '.ts');
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = [];
  for (const file of files) {
    const rel = file;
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

export function scanRuntimeEdges(source) {
  const tokens = tokenize(source);
  const starts = lineStarts(source);
  const text = (token) => token.word;
  const edges = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.StringLiteral) continue;
    const previous = tokens[index - 1];
    const specifier = text(token).slice(1, -1);
    const line = lineOf(starts, token.start);
    if (previous?.kind === SyntaxKind.ImportKeyword) {
      edges.push({ specifier, line, typeOnly: false });
      continue;
    }
    if (previous?.kind === SyntaxKind.OpenParenToken && tokens[index - 2]?.kind === SyntaxKind.ImportKeyword) {
      edges.push({ specifier, line, typeOnly: tokens[index - 3]?.kind === SyntaxKind.TypeOfKeyword });
      continue;
    }
    if (previous?.kind === SyntaxKind.OpenParenToken && isRequireCall(tokens, index - 1, text)) {
      edges.push({ specifier, line, typeOnly: false });
      continue;
    }
    if (previous?.kind !== SyntaxKind.FromKeyword) continue;
    let cursor = index - 2;
    while (cursor >= 0 && tokens[cursor].kind !== SyntaxKind.ImportKeyword && tokens[cursor].kind !== SyntaxKind.ExportKeyword) {
      if (tokens[cursor].kind === SyntaxKind.SemicolonToken) break;
      cursor -= 1;
    }
    if (cursor < 0 || tokens[cursor].kind === SyntaxKind.SemicolonToken) continue;
    edges.push({ specifier, line, typeOnly: importClauseIsTypeOnly(tokens, cursor, index - 1) });
  }
  return edges;
}

function coreTargetOf(file, specifier) {
  if (!specifier.startsWith('.')) return null;
  const target = resolveTarget(file, specifier);
  return target.includes('/static/') ? null : target;
}

export function findCoreViolations(file, edges, coreFiles = CORE_FILES) {
  if (!coreFiles.includes(file)) return [];
  const violations = [];
  for (const edge of edges) {
    if (edge.typeOnly) continue;
    const target = coreTargetOf(file, edge.specifier);
    if (target === null) {
      if (!edge.specifier.startsWith('.')) {
        violations.push(`${file}:${edge.line} 运行期 import 了外部模块 '${edge.specifier}'，核心只能 import 核心白名单里的文件`);
      }
      continue;
    }
    if (!coreFiles.includes(target)) {
      violations.push(`${file}:${edge.line} 运行期 import 了外壳 '${edge.specifier}'（${target}），核心只能 import 核心白名单里的文件`);
    }
  }
  return violations;
}

export async function c310CoreWhitelistFilesExist() {
  const { files } = await scanSources();
  if (CORE_FILES.length === 0) throw new Error('CORE_FILES 是空的，核心纯度规则失效');
  const present = new Set(files);
  const missing = CORE_FILES.filter((file) => !present.has(file));
  if (missing.length > 0) throw new Error(`核心白名单里的文件不存在：${missing.join(', ')}`);
  return `${CORE_FILES.length} 个核心文件都在 src 里`;
}

export async function c311CoreHasNoShellDependency() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = CORE_FILES.flatMap((file) => findCoreViolations(file, scanRuntimeEdges(texts.get(file) ?? '')));
  if (violations.length > 0) throw new Error(violations.join('; '));
  return `${CORE_FILES.length} 个核心文件都没有运行期 import 外壳或外部模块`;
}

export async function c312CoreEdgesAreScanned() {
  const { texts } = await scanSources();
  const edges = [];
  for (const file of CORE_FILES) {
    for (const edge of scanRuntimeEdges(texts.get(file) ?? '')) {
      const target = coreTargetOf(file, edge.specifier);
      if (!edge.typeOnly && target !== null && CORE_FILES.includes(target)) edges.push(`${file}:${edge.line}`);
    }
  }
  if (edges.length === 0) throw new Error('核心文件之间一条运行期 import 都扫不到，CORE_FILES 或扫描逻辑可能已经失效');
  return `${edges.length} 条核心内部运行期 import 边被扫到`;
}

export function findCoreClockReads(source) {
  const tokens = tokenize(source);
  const starts = lineStarts(source);
  const text = (token) => token.word;
  const reads = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.NewKeyword) {
      const ctor = tokens[index + 1];
      if (ctor?.kind === SyntaxKind.Identifier && text(ctor) === 'Date') {
        const after = tokens[index + 2];
        if (after === undefined || after.kind !== SyntaxKind.OpenParenToken) {
          reads.push(lineOf(starts, token.start));
          continue;
        }
        if (tokens[index + 3]?.kind === SyntaxKind.CloseParenToken) reads.push(lineOf(starts, token.start));
      }
      continue;
    }
    if (token.kind !== SyntaxKind.Identifier || text(token) !== 'Date') continue;
    let cursor = index + 1;
    if (tokens[cursor]?.kind === SyntaxKind.CloseParenToken) cursor += 1;
    if (tokens[cursor]?.kind !== SyntaxKind.DotToken) continue;
    const member = tokens[cursor + 1];
    if (member?.kind === SyntaxKind.Identifier && text(member) === 'now') reads.push(lineOf(starts, token.start));
  }
  return reads;
}

export async function c452CoreClockReadsStayInjected() {
  const { texts } = await scanSources();
  const violations = [];
  for (const file of CORE_FILES) {
    for (const line of findCoreClockReads(texts.get(file) ?? '')) violations.push(`${file}:${line}`);
  }
  if (violations.length > 0) throw new Error(`核心文件直接读了当前时间：${violations.join(', ')}`);
  return `${CORE_FILES.length} 个核心文件都没有直接取当前时间`;
}

export function c313RuntimeEdgeClassifier() {
  const cases = [
    ['src/quality.ts', "import { x } from './http.ts';", 1],
    ['src/quality.ts', "import { readFile } from 'node:fs/promises';", 1],
    ['src/index.ts', "import { x } from './http.ts';", 0],
  ];
  for (const [file, source, expected] of cases) {
    const found = findCoreViolations(file, scanRuntimeEdges(source)).length;
    if (found !== expected) throw new Error(`核心边分类判错：${file} import ${source} 期望 ${expected} 条违规，实际 ${found} 条`);
  }
  return '核心文件 import 外壳与外部模块判红，非核心文件放行';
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
  C126: c126WreqImportersStayRegistered,
  C310: c310CoreWhitelistFilesExist,
  C311: c311CoreHasNoShellDependency,
  C312: c312CoreEdgesAreScanned,
  C313: c313RuntimeEdgeClassifier,
  C452: c452CoreClockReadsStayInjected,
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
