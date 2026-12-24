#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { gateFilesUnder, gateLoadSources, gateSourceFilesUnder, lineOf, OFFLINE_FETCH_STUB, same } from './gates-lib.ts';
import { moduleSyntax, walk, type ModuleSyntax, type SyntaxEdge, type SyntaxNode } from './module-syntax.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

export const ENV_ALLOWED_FILES = Object.freeze(['src/credentials.ts', 'src/host.ts']);

export const CLOUD_ENV_DIRECT_FILES = Object.freeze(['src/host.ts', 'src/http.ts', 'src/providers/http.ts']);

export const FETCH_ALLOWED_FILES = Object.freeze(['src/http.ts', 'src/providers/http.ts', 'src/providers/anysearchClient.ts']);

export const WREQ_ALLOWED_FILES = Object.freeze(['src/tools/wire.ts']);

const BROWSER_HALF = 'src/client/';

export const SOCKET_ALLOWED_FILES = Object.freeze(['src/pinnedFetch.ts']);

export const DNS_ALLOWED_FILES = Object.freeze(['src/host.ts']);

export const CORE_FILES = Object.freeze([
  'src/attemptPolicy.ts',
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

export type ArchitectureLayer = 'index' | 'provider' | 'shared';

export function layerOf(file: string): ArchitectureLayer | null {
  const rel = file.replaceAll('\\', '/');
  if (rel === 'src/index.ts') return 'index';
  if (rel.startsWith('src/providers/') || rel.startsWith('src/tools/')) return 'provider';
  if (rel.startsWith('src/')) return 'shared';
  return null;
}

function resolveTarget(fromFile: string, specifier: string): string {
  let target = relative('.', resolve('.', dirname(fromFile), specifier)).replaceAll('\\', '/');
  if (!target.endsWith('.ts')) {
    target = `${target}.ts`;
  }
  return target;
}

export function findViolations(file: string, specifiers: readonly string[]): string[] {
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

function findRuntimeCycle(syntax: ReadonlyMap<string, { edges: readonly SyntaxEdge[] }>): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    if (state.get(node) === 'visiting') return stack.slice(stack.indexOf(node)).concat(node);
    if (state.has(node)) return null;
    state.set(node, 'visiting');
    stack.push(node);
    const entry = syntax.get(node);
    assert(entry !== undefined, `missing syntax entry for ${node}`);
    for (const edge of entry.edges) {
      if (edge.typeOnly) continue;
      const target = resolveTarget(node, edge.specifier);
      if (!syntax.has(target)) continue;
      const cycle = visit(target);
      if (cycle !== null) return cycle;
    }
    stack.pop();
    state.set(node, 'done');
    return null;
  };
  for (const node of syntax.keys()) {
    const cycle = visit(node);
    if (cycle !== null) return cycle;
  }
  return null;
}

function staticMemberName(member: SyntaxNode | null | undefined): string | undefined {
  if (member?.type !== 'MemberExpression') return undefined;
  if (!member.computed && member.property?.type === 'Identifier') return member.property.name;
  if (member.computed && member.property?.type === 'Literal' && typeof member.property.value === 'string') return member.property.value;
  if (
    member.computed &&
    member.property?.type === 'TemplateLiteral' &&
    member.property.expressions.length === 0 &&
    member.property.quasis.length === 1
  )
    return member.property.quasis[0].value.cooked ?? member.property.quasis[0].value.raw;
  return undefined;
}

function unwrapExpression(node: SyntaxNode | null | undefined): SyntaxNode | null | undefined {
  if (node?.type === 'ParenthesizedExpression' || node?.type === 'TSNonNullExpression' || node?.type === 'TSAsExpression')
    return unwrapExpression(node.expression);
  if (node?.type === 'ChainExpression' || node?.type === 'TSSatisfiesExpression') return unwrapExpression(node.expression);
  return node;
}

function directFetchCall(callee: SyntaxNode | null | undefined): boolean {
  const target = unwrapExpression(callee);
  if (target?.type === 'Identifier') return target.name === 'fetch';
  const candidate =
    target?.type === 'MemberExpression' ? target : target?.type === 'CallExpression' ? unwrapExpression(target.callee) : null;
  const member = candidate?.type === 'MemberExpression' ? candidate : null;
  const object = unwrapExpression(member?.object);
  return object?.type === 'Identifier' && object.name === 'globalThis' && staticMemberName(member) === 'fetch';
}

function environmentReadLine(node: SyntaxNode | null | undefined, parent: SyntaxNode | undefined): number | null {
  const target = unwrapExpression(node);
  if (target?.type === 'Identifier') {
    if (target.name !== 'process') return null;
    if (parent?.type === 'MemberExpression' && !parent.computed && parent.property === node) return null;
    if (parent?.type === 'Property' && !parent.computed && !parent.shorthand && parent.key === node) return null;
    return target.start;
  }
  if (target?.type !== 'MemberExpression') return null;
  const object = unwrapExpression(target.object);
  return object?.type === 'Identifier' && (object.name === 'process' || object.name === 'ctx') && staticMemberName(target) === 'config'
    ? object.start
    : null;
}

export function findEnvironmentReads(file: string, parsed: Pick<ModuleSyntax, 'program' | 'starts'>): string[] {
  const lines = new Set<number>();
  walk(parsed.program, (node, ancestors) => {
    const start = environmentReadLine(node, ancestors.at(-1));
    if (start !== null && start !== undefined) lines.add(lineOf(parsed.starts, start));
  });
  return [...lines].map((line) => `${file}:${line}`);
}

export function findDirectFetchCalls(file: string, parsed: Pick<ModuleSyntax, 'program' | 'starts'>): string[] {
  const lines = new Set<number>();
  walk(parsed.program, (node) => {
    if (node.type !== 'CallExpression' || !directFetchCall(node.callee)) return;
    lines.add(lineOf(parsed.starts, node.callee.start));
  });
  return [...lines].map((line) => `${file}:${line}`);
}

export function findCloudEnvIsolationIssues(file: string, parsed: Pick<ModuleSyntax, 'program' | 'starts'>): string[] {
  const issues: string[] = [];
  walk(parsed.program, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = unwrapExpression(node.callee);
    if (callee?.type !== 'Identifier' || callee.name !== 'assertPublicHttpUrl') return;
    const arg = node.arguments[1];
    const line = lineOf(parsed.starts, node.callee.start);
    const report = (reason: string) => issues.push(`${file}:${line} ${reason}`);
    const target = unwrapExpression(arg?.type === 'SpreadElement' ? null : arg);
    if (!target || target.type !== 'ObjectExpression') {
      report('assertPublicHttpUrl 第二参数必须是显式字面量对象并含 env: {}');
      return;
    }
    const envProps = target.properties.filter((prop) => prop.type === 'Property' && !prop.computed && staticPropertyKey(prop) === 'env');
    if (envProps.length !== 1) {
      report('assertPublicHttpUrl 参数必须恰好包含一个 env: {}');
      return;
    }
    const envProp = envProps[0];
    if (envProp.type !== 'Property') return;
    const value = unwrapExpression(envProp.value);
    if (!value || value.type !== 'ObjectExpression' || value.properties.length > 0) {
      report('云端 assertPublicHttpUrl 的 env 必须为空对象 {}，不能透传调试环境');
      return;
    }
    const envIndex = target.properties.indexOf(envProp);
    if (target.properties.slice(envIndex + 1).some((prop) => prop.type === 'SpreadElement')) {
      report('云端 assertPublicHttpUrl 的 env 之后不允许展开对象（可能覆盖空环境）');
    }
  });
  return issues;
}

function staticPropertyKey(prop: SyntaxNode): string | undefined {
  if (prop.type !== 'Property') return undefined;
  const key = prop.key;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return undefined;
}

export function findOutboundImports(file: string, edges: readonly SyntaxEdge[]): { socket: string[]; dns: string[] } {
  const socket: string[] = [];
  const dns: string[] = [];
  for (const edge of edges) {
    if (edge.specifier === 'node:http' || edge.specifier === 'node:https') socket.push(`${file}:${edge.line}`);
    if (edge.specifier === 'node:dns' || edge.specifier === 'node:dns/promises') dns.push(`${file}:${edge.line}`);
  }
  return { socket, dns };
}

interface SourceBundle {
  files: string[];
  texts: Map<string, string>;
  parsed: Map<string, ModuleSyntax>;
}

let sourceBundle: Promise<SourceBundle> | undefined;

function syntaxOf(parsed: ReadonlyMap<string, ModuleSyntax>, file: string): ModuleSyntax {
  const syntax = parsed.get(file);
  assert(syntax !== undefined, `missing syntax entry for ${file}`);
  return syntax;
}

function textOf(texts: ReadonlyMap<string, string>, file: string): string {
  const text = texts.get(file);
  assert(text !== undefined, `missing source text for ${file}`);
  return text;
}

async function scanSources(): Promise<SourceBundle> {
  sourceBundle ??= (async () => {
    const files = await gateFilesUnder('.', 'src', '.ts');
    const texts = new Map((await gateLoadSources('.', files)).map(({ file, text }) => [file, text]));
    const parsed = new Map(files.map((file) => [file, moduleSyntax(texts.get(file) ?? '', file)]));
    return { files, texts, parsed };
  })();
  return sourceBundle;
}

export async function a7EnvironmentReadsStayAllowlisted() {
  const sample = 'src/environment-sample.ts';
  const source = [
    'const value = process.env[name];',
    'const settings = ctx.config;',
    "const nested = ctx?.['config']?.search;",
    'const checked = (ctx satisfies Context).config;',
    'const member = provider[process];',
    'const computed = { [process]: run };',
    'const shorthand = { process };',
    'provider.process(input);',
    'const job = { process: run };',
    'const forms = ctx.configForms;',
    'const other = provider.config;',
    'const label = "process.env and ctx.config";',
    '// ctx.config',
  ].join('\n');
  same(
    findEnvironmentReads(sample, moduleSyntax(source, sample)),
    [1, 2, 3, 4, 5, 6, 7].map((line) => `${sample}:${line}`),
    '环境读取语料',
  );
  const { files, texts, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const reads: string[] = [];
  for (const file of files) {
    if (ENV_ALLOWED_FILES.includes(file)) continue;
    reads.push(...findEnvironmentReads(file, syntaxOf(parsed, file)));
  }
  if (reads.length > 0) throw new Error(`模块读了环境或宿主配置：${reads.join(', ')}`);
  const allowedReads = ENV_ALLOWED_FILES.flatMap((file) => findEnvironmentReads(file, syntaxOf(parsed, file)));
  const allowedEnv = ENV_ALLOWED_FILES.filter((file) => /\bprocess\.env\b/u.test(texts.get(file) ?? ''));
  return `${allowedReads.length} 处环境读取只落在 ${ENV_ALLOWED_FILES.join(' 与 ')}，${allowedEnv.length} 个文件包含 process.env；零使用允许`;
}

export async function a10DirectFetchStaysAllowlisted() {
  const sample = 'src/fetch-sample.ts';
  const source = [
    'await fetch(url);',
    'await globalThis.fetch(url);',
    "await globalThis['fetch'](url);",
    'await globalThis?.[`fetch`]?.(url);',
    'await globalThis.fetch?.(url);',
    'await (globalThis?.fetch)(url);',
    'await (globalThis as typeof globalThis).fetch!(url);',
    'await (fetch)(url);',
    'await (globalThis.fetch satisfies typeof fetch)(url);',
    'await provider.fetch(request, signal);',
    "await wreq['fetch'](url, options);",
    'const sendHost = hostFetch ?? globalThis.fetch;',
    'type Send = typeof globalThis.fetch;',
    'await globalThis[method](url);',
    'const label = "globalThis.fetch(url)";',
    '// fetch(url)',
  ].join('\n');
  same(
    findDirectFetchCalls(sample, moduleSyntax(source, sample)),
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => `${sample}:${line}`),
    'fetch 调用语料',
  );
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const calls: string[] = [];
  for (const file of files) {
    if (file.startsWith(BROWSER_HALF)) continue;
    if (FETCH_ALLOWED_FILES.includes(file)) continue;
    calls.push(...findDirectFetchCalls(file, syntaxOf(parsed, file)));
  }
  if (calls.length > 0) throw new Error(`模块直接调了 fetch(：${calls.join(', ')}`);
  const allowlisted = FETCH_ALLOWED_FILES.filter((file) => parsed.has(file));
  const imported = allowlisted.filter((file) => findDirectFetchCalls(file, syntaxOf(parsed, file)).length > 0);
  return `${allowlisted.length} 个白名单模块已存在，${imported.length} 个模块直接调用 fetch；其余模块允许零使用`;
}

export async function cloudEnvIsolationStaysLiteral() {
  const sample = 'src/cloud-sample.ts';
  const good = [
    'await assertPublicHttpUrl(url, { env: {} });',
    'await assertPublicHttpUrl(url, { lookup, env: {} });',
    'await assertPublicHttpUrl(url, { env: ({}) });',
    'await assertPublicHttpUrl(url, { ...(lookup ? { lookup } : {}), env: {} });',
    'await assertPublicHttpUrl(url, { ...rest, env: {} });',
  ].join('\n');
  const bad = [
    'await assertPublicHttpUrl(url, { ...(options.env === undefined ? {} : { env: options.env }) });',
    'await assertPublicHttpUrl(url, { env: options.env });',
    'await assertPublicHttpUrl(url);',
    'await assertPublicHttpUrl(url, { lookup });',
    'await assertPublicHttpUrl(url, { env: process.env });',
    'await assertPublicHttpUrl(url, { env: {}, ...rest });',
  ].join('\n');
  same(findCloudEnvIsolationIssues(sample, moduleSyntax(good, sample)), [], '云端 env 正例语料必须全过');
  same(findCloudEnvIsolationIssues(sample, moduleSyntax(bad, sample)).length, 6, '云端 env 反例语料每条都必须被抓到');
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const issues: string[] = [];
  for (const file of files) {
    if (CLOUD_ENV_DIRECT_FILES.includes(file)) continue;
    issues.push(...findCloudEnvIsolationIssues(file, syntaxOf(parsed, file)));
  }
  if (issues.length > 0) throw new Error(`非直连模块向 assertPublicHttpUrl 传入环境：${issues.join('; ')}`);
  return `语料正反例全过；非直连模块云端 URL 校验均固定空环境`;
}

export async function c65NoPaidMarkersInSource() {
  const { files, texts } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const hits: string[] = [];
  for (const file of files) {
    for (const marker of PAID_DEEPSEEK_MARKERS) {
      if (textOf(texts, file).includes(marker)) hits.push(`${file} contains ${marker}`);
    }
  }
  if (hits.length > 0) throw new Error(hits.join('; '));
}

export async function c66NoPaidMarkersInScripts() {
  const files = await gateSourceFilesUnder('.', 'scripts');
  const contractFiles = await gateSourceFilesUnder('.', 'e2e/contracts');
  files.push(...contractFiles);
  if (files.length === 0) throw new Error('scripts/ 里扫不到任何脚本');
  if (contractFiles.length === 0) throw new Error('e2e/contracts/ 是空的，契约门禁不能算通过');
  const hits: string[] = [];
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
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const spawners: string[] = [];
  const vmUsers: string[] = [];
  for (const file of files) {
    const edges = syntaxOf(parsed, file).edges;
    for (const module of ['child_process', 'worker_threads']) {
      if (hasRuntimeModule(edges, module) || hasRuntimeModule(edges, `node:${module}`)) spawners.push(`${file} -> ${module}`);
    }
    if (hasRuntimeModule(edges, 'vm') || hasRuntimeModule(edges, 'node:vm')) vmUsers.push(file);
  }
  if (spawners.length > 0) throw new Error(`src/ 里出现子进程或线程模块：${spawners.join(', ')}`);
  if (vmUsers.length > 0) throw new Error(`src/ 里出现 vm 模块：${vmUsers.join(', ')}`);
  return '子进程、线程与 vm 模块均为 0';
}

function hasRuntimeModule(edges: readonly SyntaxEdge[], moduleName: string): boolean {
  return edges.some((edge) => edge.specifier === moduleName && edge.typeOnly === false);
}

export function importsModuleAtRuntime(source: string, moduleName: string, filename: string): boolean {
  return hasRuntimeModule(moduleSyntax(source, filename).edges, moduleName);
}

export async function c126WreqImportersStayRegistered() {
  const corpus: Array<readonly [string, boolean]> = [
    ["import { createTransport } from 'wreq-js';", true],
    ["import type { Transport } from 'wreq-js';", false],
    ["import { type Transport } from 'wreq-js';", false],
    ["import { type Transport, createTransport } from 'wreq-js';", true],
    ["export type { Transport } from 'wreq-js';", false],
    ["export { createTransport } from 'wreq-js';", true],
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
    if (importsModuleAtRuntime(source, 'wreq-js', 'corpus.ts') !== expected) {
      throw new Error(`wreq-js 登记语料判错：${JSON.stringify(source)} 期望 ${String(expected)}`);
    }
  }
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const importers = files.filter((file) => hasRuntimeModule(syntaxOf(parsed, file).edges, 'wreq-js'));
  if (importers.length === 0) return '运行期 wreq-js 导入为 0；语料已验证登记规则，允许合法零使用';
  const unregistered = importers.filter((file) => !WREQ_ALLOWED_FILES.includes(file));
  if (unregistered.length > 0) throw new Error(`wreq-js 出网模块未在 WREQ_ALLOWED_FILES 登记：${unregistered.join(', ')}`);
  const stale = WREQ_ALLOWED_FILES.filter((file) => !importers.includes(file));
  if (stale.length > 0) throw new Error(`WREQ_ALLOWED_FILES 登记了不运行期 import wreq-js 的文件：${stale.join(', ')}`);
  return `${importers.length} 个 wreq-js 模块都在出网白名单里`;
}

export async function b10DependencyDirection() {
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = [];
  for (const file of files) {
    violations.push(
      ...findViolations(
        file,
        syntaxOf(parsed, file).edges.map((edge) => edge.specifier),
      ),
    );
  }
  if (violations.length > 0) throw new Error(violations.join('; '));
  return `${files.length} 个模块单向依赖`;
}

export async function b10OutboundLayersAreSingle() {
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = [];
  const socketUsers = [];
  const dnsUsers = [];
  for (const file of files) {
    const found = findOutboundImports(file, syntaxOf(parsed, file).edges);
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

export function scanRuntimeEdges(source: string, filename: string): SyntaxEdge[] {
  return moduleSyntax(source, filename).edges;
}

function coreTargetOf(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const target = resolveTarget(file, specifier);
  return target.includes('/static/') ? null : target;
}

export function findCoreViolations(file: string, edges: readonly SyntaxEdge[], coreFiles: readonly string[] = CORE_FILES): string[] {
  if (!coreFiles.includes(file)) return [];
  const violations: string[] = [];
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
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const violations = CORE_FILES.flatMap((file) => findCoreViolations(file, syntaxOf(parsed, file).edges));
  if (violations.length > 0) throw new Error(violations.join('; '));
  return `${CORE_FILES.length} 个核心文件都没有运行期 import 外壳或外部模块`;
}

export async function c312CoreEdgesAreScanned() {
  const sample = 'src/quality.ts';
  const source = [
    "import './text.ts';",
    "import type { Settings } from './settings.ts';",
    "const query = await import('./query.ts');",
    "import './http.ts';",
    "const label = `import './cache.ts'`;",
  ].join('\n');
  same(
    scanRuntimeEdges(source, sample)
      .filter((edge) => {
        const target = coreTargetOf(sample, edge.specifier);
        return !edge.typeOnly && target !== null && CORE_FILES.includes(target);
      })
      .map((edge) => edge.line),
    [1, 3],
    '核心运行期依赖语料',
  );
  const { parsed } = await scanSources();
  const edges = [];
  for (const file of CORE_FILES) {
    for (const edge of syntaxOf(parsed, file).edges) {
      const target = coreTargetOf(file, edge.specifier);
      if (!edge.typeOnly && target !== null && CORE_FILES.includes(target)) edges.push(`${file}:${edge.line}`);
    }
  }
  return `${edges.length} 条核心内部运行期 import 边被扫到；语料已验证扫描器可识别正反向输入`;
}

export function findCoreClockReads(parsed: Pick<ModuleSyntax, 'program' | 'starts'>): number[] {
  const reads: number[] = [];
  walk(parsed.program, (node) => {
    if (node.type === 'NewExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'Date') {
      if (node.arguments.length === 0) reads.push(lineOf(parsed.starts, node.start));
      return;
    }
    if (
      node.type === 'MemberExpression' &&
      !node.computed &&
      node.object?.type === 'Identifier' &&
      node.object.name === 'Date' &&
      node.property?.type === 'Identifier' &&
      node.property.name === 'now'
    ) {
      reads.push(lineOf(parsed.starts, node.object.start));
    }
  });
  return reads;
}

export async function c452CoreClockReadsStayInjected() {
  const { parsed } = await scanSources();
  const violations = [];
  for (const file of CORE_FILES) {
    for (const line of findCoreClockReads(syntaxOf(parsed, file))) violations.push(`${file}:${line}`);
  }
  if (violations.length > 0) throw new Error(`核心文件直接读了当前时间：${violations.join(', ')}`);
  return `${CORE_FILES.length} 个核心文件都没有直接取当前时间`;
}

export function c313RuntimeEdgeClassifier() {
  const cases: Array<readonly [string, string, number]> = [
    ['src/quality.ts', "import { x } from './http.ts';", 1],
    ['src/quality.ts', "import { readFile } from 'node:fs/promises';", 1],
    ['src/index.ts', "import { x } from './http.ts';", 0],
  ];
  for (const [file, source, expected] of cases) {
    const found = findCoreViolations(file, scanRuntimeEdges(source, file)).length;
    if (found !== expected) throw new Error(`核心边分类判错：${file} import ${source} 期望 ${expected} 条违规，实际 ${found} 条`);
  }
  return '核心文件 import 外壳与外部模块判红，非核心文件放行';
}

async function b10RuntimeCycleBlocked() {
  const { files, parsed } = await scanSources();
  if (files.length === 0) throw new Error('src/ 里扫不到任何 .ts 文件');
  const cycle = findRuntimeCycle(parsed);
  if (cycle !== null) throw new Error(`运行期依赖环：${cycle.join(' -> ')}`);
  return `${files.length} 个模块运行期图无环`;
}

function c314RuntimeCycleCases() {
  const cases = [
    {
      name: 'multi-entry-mixed-type',
      corpus: [
        [
          'src/diamond-top.ts',
          "import { left } from './diamond-left.ts'; import type { Left } from './diamond-left.ts'; import { right } from './diamond-right.ts'; export type Top = Left;",
        ],
        ['src/diamond-left.ts', "import './diamond-bottom.ts'; export type Left = string;"],
        ['src/diamond-right.ts', "import './diamond-bottom.ts';"],
        ['src/diamond-bottom.ts', 'export const bottom = 1;'],
        ['src/entry-x.ts', "import './diamond-left.ts';"],
        ['src/entry-y.ts', "import './diamond-right.ts';"],
        ['src/type-a.ts', "import type { B } from './type-b.ts'; export type A = B;"],
        ['src/type-b.ts', "import type { A } from './type-a.ts'; export type B = A;"],
      ],
      expected: null,
    },
    {
      name: 'same-layer-three-cycle',
      corpus: [
        ['src/three-a.ts', "import './three-b.ts';"],
        ['src/three-b.ts', "import './three-c.ts';"],
        ['src/three-c.ts', "import './three-a.ts';"],
      ],
      expected: 'src/three-a.ts -> src/three-b.ts -> src/three-c.ts -> src/three-a.ts',
    },
    {
      name: 'self-cycle',
      corpus: [['src/self.ts', "import './self.ts';"]],
      expected: 'src/self.ts -> src/self.ts',
    },
  ];
  for (const { name, corpus, expected } of cases) {
    const syntax = new Map(corpus.map(([file, source]) => [file, { edges: scanRuntimeEdges(source, file) }]));
    const cycle = findRuntimeCycle(syntax);
    const actual = cycle === null ? null : cycle.join(' -> ');
    if (actual !== expected) throw new Error(`运行期环分类判错（${name}）：期望 ${expected}，实际 ${actual}`);
  }
  return '多入口混合类型依赖与 type 互指放行；同层三环与自环输出闭合路径';
}

const CHECKS: Record<string, () => string | void | Promise<string | void>> = {
  A7: a7EnvironmentReadsStayAllowlisted,
  CLOUD_ENV_ISOLATION: cloudEnvIsolationStaysLiteral,
  'A10/C68': a10DirectFetchStaysAllowlisted,
  B10: b10DependencyDirection,
  B10_OUTBOUND: b10OutboundLayersAreSingle,
  B10_CYCLES: b10RuntimeCycleBlocked,
  C65: c65NoPaidMarkersInSource,
  C66: c66NoPaidMarkersInScripts,
  C67: c67NoMcpDependency,
  C69: c69SigningSandboxStaysIsolated,
  C126: c126WreqImportersStayRegistered,
  C310: c310CoreWhitelistFilesExist,
  C311: c311CoreHasNoShellDependency,
  C312: c312CoreEdgesAreScanned,
  C313: c313RuntimeEdgeClassifier,
  C314: c314RuntimeCycleCases,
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
      const message = String(error instanceof Error ? error.message : error).split('\n')[0];
      console.error(`${id} FAIL: ${message}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
