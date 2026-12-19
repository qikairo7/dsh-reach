#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { FAILURE_CLASSES, classifyFailure, isRecoverable, isSeamError, toWebError, webError } from '../src/errors.ts';
import { AnySearchClient, AnySearchClientError } from '../src/providers/anysearchClient.ts';
import { AnySearchProvider, anySearchErrorCode } from '../src/providers/anysearch.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { providerOperation } from '../src/providers/shared.ts';

import { ProviderRunner } from '../src/providerRunner.ts';
import type { RunnerSettings } from '../src/providerRunner.ts';
import { fakeSearchProvider } from './helpers/fake-provider.ts';
import { lineOf, runChecks, OFFLINE_FETCH_STUB } from './gates-lib.ts';
import { parseModule, walk, type ModuleSyntax, type SyntaxNode } from './module-syntax.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const BARE_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'EvalError',
  'URIError',
  'AggregateError',
]);
const GLOBAL_OBJECT_NAMES = new Set(['globalThis', 'global', 'window']);
const SHARED_PROVIDER_OPERATION_SOURCE = /(?:^|\/)shared\.[cm]?[jt]s$/u;

export const EXPECTED_CLASS_BY_CODE = Object.freeze({
  WEB_ABORTED: 'unknown',
  WEB_BLOCKED_URL: 'bot-wall',
  WEB_FETCH_TIMEOUT: 'transient',
  WEB_FETCH_TOO_LARGE: 'invalid-response',
  WEB_INVALID_RESPONSE: 'invalid-response',
  WEB_INVALID_URL: 'unknown',
  WEB_PRIVATE_URL: 'unknown',
  WEB_PROVIDER_CREDENTIAL_MISSING: 'auth',
  WEB_PROVIDER_ERROR: 'unknown',
  WEB_PROVIDER_UNAVAILABLE: 'unknown',
  WEB_RATE_LIMITED: 'quota',
  WEB_REDIRECT_BLOCKED: 'unknown',
  WEB_UNSUPPORTED_CONTENT_TYPE: 'invalid-response',
});

const TERMINAL_CODES = Object.freeze(['WEB_ABORTED', 'WEB_INVALID_URL', 'WEB_PRIVATE_URL']);

export async function collect(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) found.push(full.replaceAll('\\', '/'));
    }
  };
  await walk(dir);
  return found.sort();
}

async function withFetch<T>(impl: typeof fetch, fn: () => T | Promise<T>): Promise<Awaited<T>> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function codedError(code: string, message = 'boom'): ReturnType<typeof webError> {
  return webError(message, code);
}

interface CodedError extends Error {
  code: string;
}

function rawCodedError(code: string, message = 'boom'): CodedError {
  return Object.assign(new Error(message), { code });
}

function propertyOf(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

function isCodedError(error: unknown): error is CodedError {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

interface RunnerSearchProvider {
  available(): boolean;
  ready(): Promise<boolean>;
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

function toRunnerSearchProvider(provider: WebSearchProvider): RunnerSearchProvider {
  return {
    available: () => provider.available(),
    ready: async () => (await provider.ready?.(undefined)) ?? true,
    search: (request, signal) => provider.search(request, signal),
  };
}

function runnerOver(
  providers: Record<string, WebSearchProvider>,
  sections: Record<string, unknown> = {},
): ProviderRunner<WebSearchRequest, WebSearchResult> {
  const settings: RunnerSettings & Record<string, unknown> = {
    requestTimeoutMs: 1_000,
    fallbackFailureClasses: FAILURE_CLASSES,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 300_000,
    ...sections,
  };
  const runnerProviders: Record<string, RunnerSearchProvider> = Object.fromEntries(
    Object.entries(providers).map(([id, provider]): [string, RunnerSearchProvider] => [id, toRunnerSearchProvider(provider)]),
  );
  return new ProviderRunner({ settings: () => settings, providers: runnerProviders, clock: Date.now });
}

export async function a11WebErrorVocabulary() {
  a11ToWebErrorTable();
  a11EveryCodeIsClassified();
}

function a11ToWebErrorTable() {
  const seam = webError('Tavily search already failed', 'WEB_RATE_LIMITED');
  assert.equal(toWebError(seam, 'Tavily', 'search'), seam, 'a seam error must pass through unchanged');

  const aborted = toWebError(new DOMException('Aborted', 'AbortError'), 'Tavily', 'search');
  assert.equal(aborted.code, 'WEB_ABORTED');
  assert.equal(aborted.message, 'Tavily search aborted');
  assert.equal(toWebError(Object.assign(new Error('stop'), { code: 'WEB_ABORTED' }), 'T', 'fetch').code, 'WEB_ABORTED');

  const rateLimited = toWebError(rawCodedError('WEB_RATE_LIMITED', 'upstream throttled'), 'Zhihu', 'search');
  assert.equal(rateLimited.code, 'WEB_RATE_LIMITED', '已有 WEB_RATE_LIMITED 码必须保留');
  assert.equal(rateLimited.message, 'Zhihu search rate limited: upstream throttled', '限流措辞必须是 rate limited');

  const timedOut = toWebError(rawCodedError('WEB_FETCH_TIMEOUT', 'request timed out'), 'Keenable', 'fetch');
  assert.equal(timedOut.code, 'WEB_FETCH_TIMEOUT');
  assert.equal(timedOut.message, 'Keenable fetch timed out: request timed out');

  const blocked = toWebError(rawCodedError('WEB_BLOCKED_URL', 'target blocked'), 'AnySearch', 'fetch', { fetch: true });
  assert.equal(blocked.code, 'WEB_BLOCKED_URL');
  assert.equal(blocked.message, 'AnySearch fetch failed: target blocked');
  assert.equal(propertyOf(blocked.cause, 'code'), 'WEB_BLOCKED_URL', 'the original error must ride along as cause');

  const invalidResponse = toWebError(rawCodedError('WEB_INVALID_RESPONSE', 'no content'), 'Tavily', 'fetch', { fetch: true });
  assert.equal(invalidResponse.code, 'WEB_INVALID_RESPONSE');

  const rawFetchTimeout = toWebError(new DOMException('signal timed out', 'TimeoutError'), 'Exa', 'fetch', { fetch: true });
  assert.equal(rawFetchTimeout.code, 'WEB_FETCH_TIMEOUT');
  assert.equal(rawFetchTimeout.message, 'Exa fetch timed out: signal timed out');

  const rawTimeoutWithoutFetch = toWebError(new DOMException('signal timed out', 'TimeoutError'), 'Exa', 'search');
  assert.equal(
    rawTimeoutWithoutFetch.code,
    'WEB_PROVIDER_ERROR',
    'a raw timeout only becomes WEB_FETCH_TIMEOUT when the operation is a fetch',
  );

  const foreignCode = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  assert.equal(toWebError(foreignCode, 'Exa', 'search').code, 'WEB_PROVIDER_ERROR', 'a non-WEB code is not carried over');

  const wrapped = toWebError(new Error('boom'), 'Exa', 'search');
  assert.equal(wrapped.code, 'WEB_PROVIDER_ERROR');
  assert.equal(wrapped.message, 'Exa search failed: boom');
  assert.equal(propertyOf(wrapped.cause, 'message'), 'boom');
}

function a11EveryCodeIsClassified() {
  for (const [code, expected] of Object.entries(EXPECTED_CLASS_BY_CODE)) {
    const error = webError('boom', code);
    assert.equal(classifyFailure(error), expected, `${code} should classify as ${expected}`);
    assert.equal(toWebError(error, 'Gate', 'fetch').code, code, `${code} should pass through toWebError`);
  }
}

export async function a12TerminalCodes() {
  for (const code of TERMINAL_CODES) assert.equal(isRecoverable(codedError(code)), false, `${code} 必须终止`);
  assert.equal(isRecoverable(Object.assign(new Error('x'), { name: 'AbortError' })), false, 'AbortError 必须终止');
  const recoverable: Array<[string, boolean]> = [];
  for (const code of Object.keys(EXPECTED_CLASS_BY_CODE)) {
    if (!TERMINAL_CODES.includes(code)) recoverable.push([code, isRecoverable(codedError(code))]);
  }
  for (const [code, value] of recoverable) assert.equal(value, true, `${code} 必须可回退`);
  assert.equal(isRecoverable(new Error('network down')), true, '裸错误可回退');
}

export function a15ClassifyFailureMatrix() {
  for (const [code, expected] of Object.entries(EXPECTED_CLASS_BY_CODE)) {
    assert.equal(classifyFailure({ code }), expected, `${code} 应落 ${expected}`);
  }
  assert.equal(classifyFailure({ status: 401 }), 'auth');
  assert.equal(classifyFailure({ status: 402 }), 'quota');
  assert.equal(classifyFailure({ status: 403 }), 'auth');
  assert.equal(classifyFailure({ status: 408 }), 'transient', '408 记 transient');
  assert.equal(classifyFailure({ status: 429 }), 'quota');
  assert.equal(classifyFailure({ status: 500 }), 'transient');
  assert.equal(classifyFailure({ status: 503 }), 'transient');
  for (const status of [400, 404, 410, 418, 499]) assert.equal(classifyFailure({ status }), 'unknown', `HTTP ${status} 应落 unknown`);
  assert.equal(classifyFailure({ cause: { status: 402 } }), 'quota', 'cause.status 要读');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR', cause: { httpStatus: 403 } }), 'auth', 'cause.httpStatus 要读');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR', cause: { httpStatus: 503 } }), 'transient');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR', status: 503 }), 'transient', '未命中码之后才看状态');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR' }), 'unknown');
  assert.equal(classifyFailure({ code: 'WEB_RATE_LIMITED', status: 401 }), 'quota', '命中码优先于状态');
  assert.equal(classifyFailure({ code: 'WEB_REDIRECT_BLOCKED' }), 'unknown');
  assert.equal(classifyFailure(new Error('network down')), 'unknown');
}

export async function a8BareErrorsDoNotEscape() {
  await a8NoUnwrappedBareThrow();
  await a8FirecrawlBareErrorWrapped();
  await a8FirecrawlPublicErrorsAreSafe();
}

async function a8NoUnwrappedBareThrow() {
  a8DetectorRegressionCases();
  const adapterDir = 'src/providers';
  const exempt = new Set(['src/providers/anysearchClient.ts']);
  const files = (await collect(adapterDir)).filter((file) => !exempt.has(file));
  assert.ok(files.length > 0, `${adapterDir}/ 里扫不到适配器`);
  const violations = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    violations.push(...findUnwrappedBareThrows(file, source));
  }
  assert.deepEqual(violations, [], `裸 Error 不在 providerOperation 的 map 回调里：${violations.join('; ')}`);
}

function a8DetectorRegressionCases() {
  const cases = [
    {
      name: 'providerOperation alias and destructured map parameter',
      source: `import { providerOperation as run } from './shared.ts';
const options = {
  map:
    ({
    value,
  }) => {
    const failure = new Error(value);
    throw failure;
  },
};
run(options);
`,
      expected: [],
    },
    {
      name: 'providerOperation method shorthand',
      source: `import { providerOperation } from './shared.ts';
function normalize(data) {
  if (!data) throw new TypeError('missing');
  return data;
}
providerOperation({
  map(data) {
    return normalize(data);
  },
});
`,
      expected: [],
    },
    {
      name: 'providerOperation helper',
      source: `import { providerOperation } from './shared.ts';
function normalize(data) {
  if (!data) throw new TypeError('missing');
  return data;
}
providerOperation({
  map: normalize,
});
`,
      expected: [],
    },
    {
      name: 'providerOperation shorthand map',
      source: `import { providerOperation } from './shared.ts';
const map = ({ value }) => {
  const failure = new Error(value);
  throw failure;
};
providerOperation({ map });
`,
      expected: [],
    },
    {
      name: 'unrelated map',
      source: `const options = {
  map: (value) => {
    throw new Error(value);
  },
};
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'helper called outside providerOperation',
      source: `import { providerOperation } from './shared.ts';
function normalize(data) {
  if (!data) throw new TypeError('missing');
  return data;
}
providerOperation({
  map: (data) => {
    return normalize(data);
  },
});
normalize(value);
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'parenthesized Error constructor',
      source: `function fail() {
  throw (new Error('missing'));
}
`,
      expected: ['fixture.ts:2'],
    },
    {
      name: 'Error variable',
      source: `function fail() {
  const failure = new Error('missing');
  throw failure;
}
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'local Error shadowed by SafeError',
      source: `const Error = SafeError;
function fail() {
  throw new Error('safe');
}
`,
      expected: [],
    },
    {
      name: 'providerOperation const alias used for map',
      source: `import { providerOperation } from './shared.ts';
const run = providerOperation;
run({
  map: (value) => {
    throw new Error(value);
  },
});
`,
      expected: [],
    },
    {
      name: 'escaping closure created in map',
      source: `import { providerOperation } from './shared.ts';
let fail;
providerOperation({
  map: (value) => {
    fail = () => {
      throw new Error(value);
    };
    return value;
  },
});
fail();
`,
      expected: ['fixture.ts:6'],
    },
    {
      name: 'Error aliased to globalThis.Error',
      source: `const Error = globalThis.Error;
function fail() {
  throw new Error('native');
}
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'helper only referenced or returned in map',
      source: `import { providerOperation } from './shared.ts';
function normalize(value) {
  if (!value) throw new TypeError('missing');
  return value;
}
providerOperation({
  map: () => {
    const unused = normalize;
    return normalize;
  },
});
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'helper called inside escaping closure',
      source: `import { providerOperation } from './shared.ts';
function normalize(value) {
  if (!value) throw new TypeError('missing');
  return value;
}
let run;
providerOperation({
  map: (value) => {
    run = () => normalize(value);
    return value;
  },
});
run();
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'fake providerOperation const alias',
      source: `import { providerOperation } from './shared.ts';
const run = other;
run({
  map: (value) => {
    throw new Error(value);
  },
});
`,
      expected: ['fixture.ts:5'],
    },
    {
      name: 'mutable providerOperation alias',
      source: `import { providerOperation } from './shared.ts';
let run = providerOperation;
run({
  map: (value) => {
    throw new Error(value);
  },
});
`,
      expected: ['fixture.ts:5'],
    },
    {
      name: 'map callback called outside providerOperation',
      source: `import { providerOperation } from './shared.ts';
const normalize = (value) => {
  if (!value) throw new TypeError('missing');
  return value;
};
providerOperation({ map: normalize });
normalize(value);
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'synchronous IIFE immediately called in map',
      source: `import { providerOperation } from './shared.ts';
providerOperation({
  map: (value) => {
    (() => {
      throw new Error(value);
    })();
    (function () {
      throw new TypeError(value);
    })();
    return value;
  },
});
`,
      expected: [],
    },
    {
      name: 'async IIFE in map is not protected',
      source: `import { providerOperation } from './shared.ts';
providerOperation({
  map: (value) => {
    void (async () => {
      throw new Error(value);
    })();
    return value;
  },
});
`,
      expected: ['fixture.ts:5'],
    },
    {
      name: 'async helper called in map is not protected',
      source: `import { providerOperation } from './shared.ts';
async function normalize(value) {
  throw new Error(value);
}
providerOperation({
  map: (value) => {
    void normalize(value);
    return value;
  },
});
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'generator helper called in map is not protected',
      source: `import { providerOperation } from './shared.ts';
function* normalize(value) {
  throw new Error(value);
}
providerOperation({
  map: (value) => {
    void normalize(value);
    return value;
  },
});
`,
      expected: ['fixture.ts:3'],
    },
    {
      name: 'escaped IIFE-shaped function called outside map',
      source: `import { providerOperation } from './shared.ts';
let run;
providerOperation({
  map: (value) => {
    run = (() => {
      throw new Error(value);
    });
    return value;
  },
});
run();
`,
      expected: ['fixture.ts:6'],
    },
    {
      name: 'factory-returned function called outside map',
      source: `import { providerOperation } from './shared.ts';
function makeFailure(value) {
  return () => {
    throw new Error(value);
  };
}
let run;
providerOperation({
  map: (value) => {
    run = makeFailure(value);
    return value;
  },
});
run();
`,
      expected: ['fixture.ts:4'],
    },
    {
      name: 'hoisted synchronous helper declared after providerOperation call',
      source: `import { providerOperation } from './shared.ts';
providerOperation({
  map: (value) => normalize(value),
});
function normalize(value) {
  if (!value) throw new TypeError('missing');
  return value;
}
`,
      expected: [],
    },
    {
      name: 'hoisted function named Error shadows the global constructor',
      source: `function fail() {
  throw new Error('local');
}
function Error(message) {
  return { message };
}
`,
      expected: [],
    },
    {
      name: 'hoisted var binding named Error shadows the global constructor',
      source: `throw new Error('before');
var Error = SafeError;
`,
      expected: [],
    },
    {
      name: 'block-local Error shadow ends at the block boundary',
      source: `const SafeError = class {};
{
  const Error = SafeError;
  throw new Error('safe');
}
throw new Error('bare');
`,
      expected: ['fixture.ts:6'],
    },
    {
      name: 'parameter named Error shadows only inside its function',
      source: `function fail(Error) {
  throw new Error('parameter');
}
throw new Error('bare');
`,
      expected: ['fixture.ts:4'],
    },
    {
      name: 'parameter named globalThis shadows only inside its function',
      source: `function fail(globalThis) {
  throw new globalThis.Error('shadowed');
}
function bare() {
  throw new globalThis.Error('bare');
}
`,
      expected: ['fixture.ts:5'],
    },
    {
      name: 'parameter shadows imported providerOperation',
      source: `import { providerOperation } from './shared.ts';
function run(providerOperation) {
  providerOperation({
    map: (value) => {
      throw new Error(value);
    },
  });
}
`,
      expected: ['fixture.ts:5'],
    },
    {
      name: 'destructured catch binding named Error shadows the global constructor',
      source: `try {
  run();
} catch ({ Error }) {
  throw new Error('caught property');
}
`,
      expected: [],
    },
    {
      name: 'catch parameter shadows imported providerOperation',
      source: `import { providerOperation } from './shared.ts';
try {
  run();
} catch (providerOperation) {
  providerOperation({
    map: (value) => {
      throw new Error(value);
    },
  });
}
`,
      expected: ['fixture.ts:7'],
    },
  ];
  for (const testCase of cases) {
    assert.deepEqual(findUnwrappedBareThrows('fixture.ts', testCase.source), testCase.expected, testCase.name);
  }
}

export function findUnwrappedBareThrows(file: string, source: string): string[] {
  const { parsed, starts } = parseModule(source, file, { range: true });
  const { bindings, resolveIdentifier } = analyzeScopes(parsed.program);
  const protectedFunctions = new Set<FunctionNode>();
  const allowedMapReferences = new Set<SyntaxNode>();
  findProviderOperationMaps(parsed.program, resolveIdentifier, protectedFunctions, allowedMapReferences);
  let expanded = true;
  while (expanded) {
    const helpersExpanded = protectExclusiveHelpers(bindings, protectedFunctions, allowedMapReferences);
    const iifesExpanded = protectSynchronousIifes(parsed.program, protectedFunctions);
    expanded = helpersExpanded || iifesExpanded;
  }
  const violations: string[] = [];
  walk(parsed.program, (node, ancestors) => {
    if (node.type !== 'ThrowStatement' || !isBareError(node.argument, resolveIdentifier)) return;
    const owner = nearestFunction(ancestors);
    if (owner !== null && protectedFunctions.has(owner)) return;
    violations.push(`${file}:${lineOf(starts, node.start)}`);
  });
  return violations;
}

function unwrapNode(node: SyntaxNode | null | undefined): SyntaxNode | null | undefined {
  let current = node;
  while (current !== null && current !== undefined) {
    if (
      current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'ChainExpression'
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

type FunctionNode = Extract<SyntaxNode, { async: boolean; generator: boolean; body: SyntaxNode | null }>;

function isFunctionNode(node: SyntaxNode | null | undefined): node is FunctionNode {
  return node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';
}

function nearestFunction(ancestors: readonly SyntaxNode[]): FunctionNode | null {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index];
    if (isFunctionNode(node)) return node;
  }
  return null;
}

interface LexicalScope {
  parent: LexicalScope | null;
  varScope: LexicalScope | undefined;
  bindings: Map<string, AnalyzedBinding>;
}

interface AnalyzedReference {
  node: SyntaxNode;
  functionNode: FunctionNode | null;
  invoked: boolean;
}

interface AnalyzedBinding {
  init: SyntaxNode | null;
  kind: string;
  importedName?: string;
  source?: string;
  typeOnly?: boolean;
  references: AnalyzedReference[];
}

type ResolveIdentifier = (node: SyntaxNode) => AnalyzedBinding | undefined;
type IdentifierNode = Extract<SyntaxNode, { type: 'Identifier' }>;
type ImportBindingSpecifier = Extract<SyntaxNode, { type: 'ImportSpecifier' | 'ImportDefaultSpecifier' | 'ImportNamespaceSpecifier' }>;

const TYPE_ONLY_NODE_TYPES = new Set([
  'TSAbstractAccessorProperty',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSArrayType',
  'TSCallSignatureDeclaration',
  'TSClassImplements',
  'TSConditionalType',
  'TSConstructSignatureDeclaration',
  'TSConstructorType',
  'TSDeclareFunction',
  'TSEmptyBodyFunctionExpression',
  'TSFunctionType',
  'TSImportType',
  'TSIndexSignature',
  'TSIndexedAccessType',
  'TSInferType',
  'TSInterfaceDeclaration',
  'TSInterfaceHeritage',
  'TSIntersectionType',
  'TSLiteralType',
  'TSMappedType',
  'TSMethodSignature',
  'TSNamedTupleMember',
  'TSNamespaceExportDeclaration',
  'TSOptionalType',
  'TSPropertySignature',
  'TSQualifiedName',
  'TSRestType',
  'TSTemplateLiteralType',
  'TSTupleType',
  'TSTypeAliasDeclaration',
  'TSTypeAnnotation',
  'TSTypeLiteral',
  'TSTypeOperator',
  'TSTypeParameter',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSTypePredicate',
  'TSTypeQuery',
  'TSTypeReference',
  'TSUnionType',
]);

function importedNameOf(specifier: ImportBindingSpecifier): string {
  if (specifier.type === 'ImportSpecifier') {
    return specifier.imported.type === 'Identifier' ? specifier.imported.name : String(specifier.imported.value);
  }
  return specifier.type === 'ImportDefaultSpecifier' ? 'default' : '*';
}

function createScope(parent: LexicalScope | null, ownsVar: boolean): LexicalScope {
  const scope: LexicalScope = { parent, varScope: undefined, bindings: new Map<string, AnalyzedBinding>() };
  scope.varScope = ownsVar || parent === null ? scope : (parent.varScope ?? scope);
  return scope;
}

function varScopeOf(scope: LexicalScope): LexicalScope {
  return scope.varScope ?? scope;
}

function scopeForAncestors(
  ancestors: readonly SyntaxNode[],
  rootScope: LexicalScope,
  scopes: WeakMap<SyntaxNode, LexicalScope>,
): LexicalScope {
  let scope = rootScope;
  for (const ancestor of ancestors) {
    const nested = scopes.get(ancestor);
    if (nested !== undefined) scope = nested;
  }
  return scope;
}

function collectPatternIdentifiers(pattern: SyntaxNode | null | undefined, identifiers: IdentifierNode[] = []): IdentifierNode[] {
  if (pattern === null || pattern === undefined) return identifiers;
  if (pattern.type === 'Identifier') {
    identifiers.push(pattern);
    return identifiers;
  }
  if (pattern.type === 'AssignmentPattern') return collectPatternIdentifiers(pattern.left, identifiers);
  if (pattern.type === 'RestElement') return collectPatternIdentifiers(pattern.argument, identifiers);
  if (pattern.type === 'TSParameterProperty') return collectPatternIdentifiers(pattern.parameter, identifiers);
  if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties) {
      if (property.type === 'RestElement') collectPatternIdentifiers(property.argument, identifiers);
      else collectPatternIdentifiers(property.value, identifiers);
    }
    return identifiers;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) collectPatternIdentifiers(element, identifiers);
  }
  return identifiers;
}

function isInsideTypeOnlyNode(ancestors: readonly SyntaxNode[]): boolean {
  for (const ancestor of ancestors) {
    if (TYPE_ONLY_NODE_TYPES.has(ancestor.type)) return true;
    if (ancestor.type === 'TSModuleDeclaration' && ancestor.kind === 'global') return true;
  }
  return false;
}

function isValueReference(node: IdentifierNode, ancestors: readonly SyntaxNode[], bindingIdentifiers: ReadonlySet<SyntaxNode>): boolean {
  if (bindingIdentifiers.has(node) || isInsideTypeOnlyNode(ancestors)) return false;
  const parent = ancestors.at(-1);
  if (parent === undefined) return false;
  switch (parent.type) {
    case 'MemberExpression':
      return parent.object === node || parent.computed;
    case 'Property':
      return (parent.computed && parent.key === node) || parent.value === node;
    case 'MethodDefinition':
    case 'PropertyDefinition':
    case 'AccessorProperty':
    case 'TSAbstractMethodDefinition':
    case 'TSAbstractPropertyDefinition':
    case 'TSAbstractAccessorProperty':
      return (parent.computed && parent.key === node) || parent.value === node;
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'ImportAttribute':
    case 'MetaProperty':
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
      return false;
    case 'TSEnumMember':
      return parent.id !== node;
    case 'ExportSpecifier': {
      if (parent.local !== node) return false;
      const declaration = ancestors.at(-2);
      if (declaration?.type !== 'ExportNamedDeclaration') return false;
      if (declaration.source !== null) return false;
      return declaration.exportKind !== 'type' && parent.exportKind !== 'type';
    }
    case 'ExportAllDeclaration':
      return false;
    case 'V8IntrinsicExpression':
      return parent.name !== node;
  }
  return true;
}

function resolveBinding(scope: LexicalScope, name: string): AnalyzedBinding | undefined {
  let current: LexicalScope | null = scope;
  while (current !== null) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return binding;
    current = current.parent;
  }
  return undefined;
}

function analyzeScopes(program: ModuleSyntax['program']): {
  bindings: AnalyzedBinding[];
  resolveIdentifier: ResolveIdentifier;
} {
  const bindings: AnalyzedBinding[] = [];
  const bindingIdentifiers = new Set<SyntaxNode>();
  const rootScope = createScope(null, true);
  const scopes = new WeakMap<SyntaxNode, LexicalScope>();
  scopes.set(program, rootScope);
  const defineBinding = (scope: LexicalScope, identifier: IdentifierNode, kind: string, init: SyntaxNode | null): AnalyzedBinding => {
    bindingIdentifiers.add(identifier);
    const existing = scope.bindings.get(identifier.name);
    if (existing !== undefined) return existing;
    const binding: AnalyzedBinding = { init, kind, references: [] };
    scope.bindings.set(identifier.name, binding);
    bindings.push(binding);
    return binding;
  };
  walk(program, (node, ancestors) => {
    if (node.type === 'Program') return;
    const currentScope = scopeForAncestors(ancestors, rootScope, scopes);
    switch (node.type) {
      case 'ImportDeclaration': {
        for (const specifier of node.specifiers) {
          const binding = defineBinding(currentScope, specifier.local, 'import', null);
          binding.importedName = importedNameOf(specifier);
          binding.source = node.source.value;
          binding.typeOnly = node.importKind === 'type' || (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type');
        }
        return;
      }
      case 'VariableDeclaration': {
        const owner = node.kind === 'var' ? varScopeOf(currentScope) : currentScope;
        for (const declarator of node.declarations) {
          for (const identifier of collectPatternIdentifiers(declarator.id)) {
            defineBinding(owner, identifier, node.kind, declarator.init);
          }
        }
        return;
      }
      case 'FunctionDeclaration': {
        if (node.id !== null) defineBinding(currentScope, node.id, 'function', node);
        const functionScope = createScope(currentScope, true);
        scopes.set(node, functionScope);
        for (const param of node.params) {
          for (const identifier of collectPatternIdentifiers(param)) defineBinding(functionScope, identifier, 'Parameter', null);
        }
        return;
      }
      case 'FunctionExpression': {
        const nameScope = createScope(currentScope, false);
        const functionScope = createScope(nameScope, true);
        scopes.set(node, functionScope);
        if (node.id !== null) defineBinding(nameScope, node.id, 'function', node);
        for (const param of node.params) {
          for (const identifier of collectPatternIdentifiers(param)) defineBinding(functionScope, identifier, 'Parameter', null);
        }
        return;
      }
      case 'ArrowFunctionExpression': {
        const functionScope = createScope(currentScope, true);
        scopes.set(node, functionScope);
        for (const param of node.params) {
          for (const identifier of collectPatternIdentifiers(param)) defineBinding(functionScope, identifier, 'Parameter', null);
        }
        return;
      }
      case 'BlockStatement': {
        const parent = ancestors.at(-1);
        if (parent !== undefined && isFunctionNode(parent) && parent.body === node) return;
        scopes.set(node, createScope(currentScope, false));
        return;
      }
      case 'CatchClause': {
        const catchScope = createScope(currentScope, false);
        scopes.set(node, catchScope);
        for (const identifier of collectPatternIdentifiers(node.param)) defineBinding(catchScope, identifier, 'CatchClause', null);
        return;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'SwitchStatement':
        scopes.set(node, createScope(currentScope, false));
        return;
      case 'StaticBlock':
      case 'TSModuleBlock':
        scopes.set(node, createScope(currentScope, true));
        return;
      case 'ClassDeclaration': {
        const classScope = createScope(currentScope, false);
        scopes.set(node, classScope);
        if (node.id !== null) defineBinding(currentScope, node.id, 'ClassName', null);
        return;
      }
      case 'ClassExpression': {
        const classScope = createScope(currentScope, false);
        scopes.set(node, classScope);
        if (node.id !== null) defineBinding(classScope, node.id, 'ClassName', null);
        return;
      }
      case 'TSEnumDeclaration':
        defineBinding(currentScope, node.id, 'TSEnumDeclaration', null);
        return;
      case 'TSModuleDeclaration':
        if (node.kind !== 'global' && node.id.type === 'Identifier') defineBinding(currentScope, node.id, 'TSModuleDeclaration', null);
        return;
      case 'TSImportEqualsDeclaration':
        defineBinding(currentScope, node.id, 'TSImportEqualsDeclaration', null);
        return;
    }
  });
  const identifierToBinding = new WeakMap<SyntaxNode, AnalyzedBinding>();
  walk(program, (node, ancestors) => {
    if (node.type !== 'Identifier' || identifierToBinding.has(node) || !isValueReference(node, ancestors, bindingIdentifiers)) return;
    const scope = scopeForAncestors(ancestors, rootScope, scopes);
    const binding = resolveBinding(scope, node.name);
    if (binding === undefined) return;
    const parent = ancestors.at(-1);
    let invoked = false;
    if (parent?.type === 'CallExpression' || parent?.type === 'NewExpression') invoked = unwrapNode(parent.callee) === node;
    binding.references.push({ node, functionNode: nearestFunction(ancestors), invoked });
    identifierToBinding.set(node, binding);
  });
  const resolveIdentifier = (node: SyntaxNode): AnalyzedBinding | undefined => identifierToBinding.get(node);
  return { bindings, resolveIdentifier };
}

function propertyName(property: SyntaxNode): string | undefined {
  if (property.type !== 'Property' || property.computed) return undefined;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') return property.key.value;
  return undefined;
}

type ObjectExpressionNode = Extract<SyntaxNode, { type: 'ObjectExpression' }>;
type SeenObject = Set<AnalyzedBinding | ObjectExpressionNode>;

function resolveObjectExpression(
  node: SyntaxNode | null | undefined,
  resolveIdentifier: ResolveIdentifier,
  seen: SeenObject = new Set(),
): ObjectExpressionNode | null {
  const value = unwrapNode(node);
  if (value?.type === 'ObjectExpression') return value;
  if (value?.type !== 'Identifier') return null;
  const binding = resolveIdentifier(value);
  if (binding === undefined || binding.kind === 'import' || binding.init === null || seen.has(binding)) return null;
  seen.add(binding);
  return resolveObjectExpression(binding.init, resolveIdentifier, seen);
}

function findMapValue(
  object: ObjectExpressionNode | null,
  resolveIdentifier: ResolveIdentifier,
  seen: SeenObject = new Set(),
): SyntaxNode | null {
  if (object === null || seen.has(object)) return null;
  seen.add(object);
  for (let index = object.properties.length - 1; index >= 0; index -= 1) {
    const property = object.properties[index];
    if (property.type === 'SpreadElement') {
      const spread = resolveObjectExpression(property.argument, resolveIdentifier);
      const found: SyntaxNode | null = findMapValue(spread, resolveIdentifier, seen);
      if (found !== null) return found;
      continue;
    }
    if (propertyName(property) === 'map') {
      const value = unwrapNode(property.value);
      return value === null || value === undefined ? null : value;
    }
  }
  return null;
}

function isProviderOperationBinding(
  binding: AnalyzedBinding | undefined,
  resolveIdentifier: ResolveIdentifier,
  seen: Set<AnalyzedBinding> = new Set(),
): boolean {
  if (binding === undefined || seen.has(binding)) return false;
  seen.add(binding);
  if (binding.kind === 'import') {
    return (
      !binding.typeOnly &&
      binding.importedName === 'providerOperation' &&
      typeof binding.source === 'string' &&
      SHARED_PROVIDER_OPERATION_SOURCE.test(binding.source)
    );
  }
  if (binding.kind !== 'const') return false;
  const value = unwrapNode(binding.init);
  return value?.type === 'Identifier' && isProviderOperationBinding(resolveIdentifier(value), resolveIdentifier, seen);
}

function findProviderOperationMaps(
  program: ModuleSyntax['program'],
  resolveIdentifier: ResolveIdentifier,
  protectedFunctions: Set<FunctionNode>,
  allowedMapReferences: Set<SyntaxNode>,
): void {
  walk(program, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = unwrapNode(node.callee);
    if (callee?.type !== 'Identifier') return;
    if (!isProviderOperationBinding(resolveIdentifier(callee), resolveIdentifier)) return;
    const object = resolveObjectExpression(node.arguments[0], resolveIdentifier);
    const mapValue = findMapValue(object, resolveIdentifier);
    if (mapValue === null) return;
    if (isFunctionNode(mapValue)) protectedFunctions.add(mapValue);
    else if (mapValue.type === 'Identifier') allowedMapReferences.add(mapValue);
  });
}

function functionNodeOfBinding(binding: AnalyzedBinding | undefined): FunctionNode | null {
  const value = unwrapNode(binding?.init);
  return isFunctionNode(value) ? value : null;
}

function protectExclusiveHelpers(
  bindings: readonly AnalyzedBinding[],
  protectedFunctions: Set<FunctionNode>,
  allowedMapReferences: ReadonlySet<SyntaxNode>,
): boolean {
  let added = false;
  for (const binding of bindings) {
    const fn = functionNodeOfBinding(binding);
    if (fn === null || !isSynchronousFunction(fn) || protectedFunctions.has(fn)) continue;
    let used = false;
    let exclusive = true;
    for (const reference of binding.references) {
      if (reference.functionNode === fn) continue;
      if (allowedMapReferences.has(reference.node)) {
        used = true;
      } else if (reference.invoked && reference.functionNode !== null && protectedFunctions.has(reference.functionNode)) {
        used = true;
      } else {
        exclusive = false;
        break;
      }
    }
    if (used && exclusive) {
      protectedFunctions.add(fn);
      added = true;
    }
  }
  return added;
}

function isSynchronousFunction(fn: FunctionNode): boolean {
  return fn.async !== true && fn.generator !== true;
}

function synchronousIife(callee: SyntaxNode | null | undefined): FunctionNode | null {
  const fn = unwrapNode(callee);
  if (fn?.type !== 'FunctionExpression' && fn?.type !== 'ArrowFunctionExpression') return null;
  return isSynchronousFunction(fn) ? fn : null;
}

function protectSynchronousIifes(program: ModuleSyntax['program'], protectedFunctions: Set<FunctionNode>): boolean {
  let added = false;
  walk(program, (node, ancestors) => {
    if (node.type !== 'CallExpression') return;
    const fn = synchronousIife(node.callee);
    if (fn === null || protectedFunctions.has(fn)) return;
    const owner = nearestFunction(ancestors);
    if (owner === null || !protectedFunctions.has(owner)) return;
    protectedFunctions.add(fn);
    added = true;
  });
  return added;
}

function isBareErrorConstructor(
  callee: SyntaxNode | null | undefined,
  resolveIdentifier: ResolveIdentifier,
  seen: Set<AnalyzedBinding> = new Set(),
): boolean {
  const node = unwrapNode(callee);
  if (node?.type === 'Identifier') {
    const binding = resolveIdentifier(node);
    if (binding === undefined) return BARE_ERROR_NAMES.has(node.name);
    if (binding.kind === 'import' || binding.init === null || seen.has(binding)) return false;
    seen.add(binding);
    return isBareErrorConstructor(binding.init, resolveIdentifier, seen);
  }
  if (node?.type !== 'MemberExpression') return false;
  const name =
    !node.computed && node.property.type === 'Identifier'
      ? node.property.name
      : node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string'
        ? node.property.value
        : null;
  const object = unwrapNode(node.object);
  return (
    name !== null &&
    object?.type === 'Identifier' &&
    GLOBAL_OBJECT_NAMES.has(object.name) &&
    resolveIdentifier(object) === undefined &&
    BARE_ERROR_NAMES.has(name)
  );
}

function isBareError(
  expression: SyntaxNode | null | undefined,
  resolveIdentifier: ResolveIdentifier,
  seen: Set<AnalyzedBinding> = new Set(),
): boolean {
  const node = unwrapNode(expression);
  if (node === null || node === undefined) return false;
  if (node.type === 'NewExpression' || node.type === 'CallExpression') return isBareErrorConstructor(node.callee, resolveIdentifier);
  if (node.type === 'Identifier') {
    const binding = resolveIdentifier(node);
    if (binding === undefined || binding.kind === 'import' || binding.init === null || seen.has(binding)) return false;
    seen.add(binding);
    return isBareError(binding.init, resolveIdentifier, seen);
  }
  if (node.type === 'ConditionalExpression') {
    return isBareError(node.consequent, resolveIdentifier, new Set(seen)) || isBareError(node.alternate, resolveIdentifier, new Set(seen));
  }
  if (node.type === 'LogicalExpression') {
    return isBareError(node.left, resolveIdentifier, new Set(seen)) || isBareError(node.right, resolveIdentifier, new Set(seen));
  }
  if (node.type === 'SequenceExpression') return isBareError(node.expressions.at(-1), resolveIdentifier, seen);
  return node.type === 'AssignmentExpression' && isBareError(node.right, resolveIdentifier, seen);
}

async function a8FirecrawlBareErrorWrapped() {
  const settings = () => ({
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    maxSnippetChars: 800,
    firecrawl: { enabled: true, apiKeyEnv: 'FIRECRAWL_API_KEY', baseURL: 'https://api.example.com' },
  });
  const operations: ReadonlyArray<readonly [operation: 'search' | 'fetch', isFetch: boolean]> = [
    ['search', false],
    ['fetch', true],
  ];
  await withFetch(
    async () => jsonResponse({ ok: true }),
    async () => {
      for (const [operation, isFetch] of operations) {
        await assert.rejects(
          () =>
            providerOperation({
              settings: settings(),
              provider: 'Firecrawl',
              operation,
              isFetch,
              anonymous: true,
              url: `https://api.example.com/v2/${operation === 'search' ? 'search' : 'scrape'}`,
              map: () => {
                throw new Error('upstream says no');
              },
            }),
          (error) => {
            assert.ok(error instanceof Error, `${operation} 逃出了非 Error 错误`);
            assert.equal(isSeamError(error), true, `${operation} 逃出了非 seam 错误：${error.name}`);
            assert.equal(propertyOf(error, 'code'), 'WEB_PROVIDER_ERROR', `${operation} 的裸错误应映射为 WEB_PROVIDER_ERROR`);
            assert.equal(error.message, `Firecrawl ${operation} failed: upstream says no`, `${operation} 的通用封装应保留裸错上下文`);
            const cause = propertyOf(error, 'cause');
            assert.ok(cause instanceof Error, `${operation} 的通用封装应保留原始裸错 cause`);
            assert.equal(cause.message, 'upstream says no', `${operation} 的原始 cause 消息不应改变`);
            return true;
          },
        );
      }
    },
  );
}

async function a8FirecrawlPublicErrorsAreSafe() {
  const settings = () => ({
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    maxSnippetChars: 800,
    firecrawl: { enabled: true, apiKeyEnv: 'FIRECRAWL_API_KEY', baseURL: 'https://api.example.com' },
  });
  const provider = new FirecrawlProvider({ settings, resolveKey: async () => 'fake-key' });
  await withFetch(
    async () => jsonResponse({ success: false, error: 'upstream says no' }),
    async () => {
      const calls: ReadonlyArray<readonly [operation: string, invoke: () => Promise<unknown>]> = [
        ['search', () => provider.search({ query: 'deepseek' })],
        ['fetch', () => provider.fetch({ url: 'https://example.com/' })],
      ];
      for (const [operation, invoke] of calls) {
        await assert.rejects(invoke, (error) => {
          const expected = `Firecrawl ${operation} failed: the upstream service returned an error`;
          assert.ok(error instanceof Error, `${operation} 逃出了非 Error 错误`);
          assert.equal(isSeamError(error), true, `${operation} 逃出了非 seam 错误：${error.name}`);
          assert.equal(propertyOf(error, 'code'), 'WEB_PROVIDER_ERROR', `${operation} 公开业务错误应为 WEB_PROVIDER_ERROR`);
          assert.equal(error.message, expected, `${operation} 的公开安全文案必须精确`);
          assert.equal(propertyOf(error, 'cause'), undefined, `${operation} 的公开安全错误不得保留上游 cause`);
          assert.doesNotMatch(error.message, /upstream says no/u, `${operation} 的公开错误不得回显注入内容`);
          assert.doesNotMatch(
            error.message,
            /(?:HTTP|status)\s*\d{3}|\b(?:401|403|429|5\d{2})\b|expired|unauthori[sz]ed|forbidden|rate[- ]?limit/iu,
            `${operation} 的公开错误不得暗示具体错误状态`,
          );
          return true;
        });
      }
    },
  );
}

export async function c13AnySearchWithholdsCredentialBodies() {
  const body = { message: 'account paused; username=alice password=hunter2 api_key=sk-FAKE123', request_id: 'req_1' };
  const headers = { 'content-type': 'application/json', 'retry-after': '30' };
  for (const status of [401, 402, 403]) {
    await withFetch(
      async () => jsonResponse(body, status, headers),
      async () => {
        const client = new AnySearchClient({ baseURL: 'https://api.anysearch.com', resolveApiKey: async () => undefined });
        await assert.rejects(
          () => client.search({ query: 'q' }),
          (error) => {
            assert.ok(error instanceof AnySearchClientError);
            assert.doesNotMatch(error.message, /hunter2|sk-FAKE123|account paused|username=alice/u, `HTTP ${status} 的报文泄漏了凭据`);
            assert.match(error.message, new RegExp(`HTTP ${status}`, 'u'));
            assert.match(error.message, /upstream body withheld/u);
            assert.match(error.message, /request_id req_1/u);
            assert.match(error.message, /retry-after 30/u);
            assert.equal(error.httpStatus, status);
            assert.equal(error.requestId, 'req_1');
            assert.equal(error.retryAfter, '30');
            return true;
          },
        );
      },
    );
  }
  await withFetch(
    async () => jsonResponse({ message: 'boom' }, 500, { 'content-type': 'application/json' }),
    async () => {
      const client = new AnySearchClient({ baseURL: 'https://api.anysearch.com', resolveApiKey: async () => undefined });
      await assert.rejects(
        () => client.search({ query: 'q' }),
        (error) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /boom/u, '非凭据状态码的细节要保留');
          assert.doesNotMatch(error.message, /upstream body withheld/u);
          return true;
        },
      );
    },
  );
}

export async function c27TerminalCodesStopTheChain() {
  for (const code of TERMINAL_CODES) {
    const calls: string[] = [];
    const providers = {
      first: fakeSearchProvider('first', calls, { fail: codedError(code, `${code} failure`) }),
      second: fakeSearchProvider('second', calls),
    };
    const runner = runnerOver(providers, { first: { enabled: true }, second: { enabled: true } });
    await assert.rejects(
      () => runner.run({ capability: 'search', order: ['first', 'second'], request: { query: 'q' } }),
      (error) => isCodedError(error) && error.code === code,
      `${code} 必须原样抛出而不是被吞`,
    );
    assert.deepEqual(calls, ['first'], `${code} 之后不许调用下一家`);
  }
}

export async function c32AnySearchRefusalIsProviderError() {
  const table = {
    invalid_extract_url: 'WEB_INVALID_URL',
    extract_target_blocked: 'WEB_PROVIDER_ERROR',
    extract_content_too_large: 'WEB_FETCH_TOO_LARGE',
    extract_unsupported_content: 'WEB_UNSUPPORTED_CONTENT_TYPE',
    extract_timeout: 'WEB_FETCH_TIMEOUT',
    extract_canceled: 'WEB_ABORTED',
    unknown_code: 'WEB_PROVIDER_ERROR',
  };
  for (const [errorCode, expected] of Object.entries(table)) {
    assert.equal(anySearchErrorCode(new AnySearchClientError('failed', { operation: 'fetch', errorCode })), expected, errorCode);
  }
  assert.notEqual(
    anySearchErrorCode(new AnySearchClientError('x', { operation: 'fetch', errorCode: 'extract_target_blocked' })),
    'WEB_BLOCKED_URL',
  );

  const settings = () => ({
    requestTimeoutMs: 30_000,
    maxSnippetChars: 800,
    maxFetchChars: 10_000,
    anysearch: { enabled: true, apiKeyEnv: 'ANYSEARCH_API_KEY', baseURL: 'https://api.anysearch.com', cleanContent: true },
  });
  const provider = new AnySearchProvider({ settings, resolveKey: async () => undefined });
  await withFetch(
    async () => jsonResponse({ code: 1, message: 'target refused', error_code: 'extract_target_blocked' }),
    async () => {
      await assert.rejects(
        () => provider.fetch({ url: 'https://example.com/' }),
        (error) => {
          assert.ok(isCodedError(error));
          assert.equal(error.code, 'WEB_PROVIDER_ERROR');
          assert.equal(isRecoverable(error), true, '上游拒绝应让下一家继续尝试');
          return true;
        },
      );
    },
  );
}

export async function d13AllFailedCodeSplit() {
  const called: string[] = [];
  const calledRunner = runnerOver(
    {
      a: fakeSearchProvider('a', called, { fail: new Error('network down') }),
      b: fakeSearchProvider('b', called, { fail: new Error('network down') }),
    },
    { a: { enabled: true }, b: { enabled: true } },
  );
  await assert.rejects(
    () => calledRunner.run({ capability: 'search', order: ['a', 'b'], request: { query: 'q' } }),
    (error) => isCodedError(error) && error.code === 'WEB_PROVIDER_ERROR',
    '真正发起过调用后全败应抛 WEB_PROVIDER_ERROR',
  );
  const skippedRunner = runnerOver(
    { a: fakeSearchProvider('a', called), b: fakeSearchProvider('b', called) },
    { a: { enabled: false }, b: { enabled: false } },
  );
  await assert.rejects(
    () => skippedRunner.run({ capability: 'search', order: ['a', 'b'], request: { query: 'q' } }),
    (error) => {
      assert.ok(isCodedError(error));
      assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', '一次都没发起调用应抛 WEB_PROVIDER_UNAVAILABLE');
      assert.match(error.message, /All search providers failed/u);
      return true;
    },
  );
  assert.deepEqual(called, ['a', 'b'], '只有真正发起过调用的两家才计数');
}

export function d14RedirectBlockedIsRecoverable() {
  const redirectBlocked = codedError('WEB_REDIRECT_BLOCKED', 'HTTP fetch exceeded 5 redirects');
  const calls: string[] = [];
  const providers = {
    first: fakeSearchProvider('first', calls, { fail: redirectBlocked }),
    second: fakeSearchProvider('second', calls),
  };
  const runner = runnerOver(providers, { first: { enabled: true }, second: { enabled: true } });
  return runner.run({ capability: 'search', order: ['first', 'second'], request: { query: 'q' } }).then((result) => {
    assert.deepEqual(calls, ['first', 'second'], '超跳数必须换下一家');
    assert.equal(result.sources[0].url, 'https://second.example/');
  });
}

const CHECKS = {
  A8: a8BareErrorsDoNotEscape,
  A11: a11WebErrorVocabulary,
  A12: a12TerminalCodes,
  A15: a15ClassifyFailureMatrix,
  C13: c13AnySearchWithholdsCredentialBodies,
  C27: c27TerminalCodesStopTheChain,
  C32: c32AnySearchRefusalIsProviderError,
  D13: d13AllFailedCodeSplit,
  D14: d14RedirectBlockedIsRecoverable,
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runChecks(Object.entries(CHECKS), { failStream: 'error' });
}
