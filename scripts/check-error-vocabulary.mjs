#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FAILURE_CLASSES, classifyFailure, isRecoverable, isSeamError, toWebError, webError } from '../src/errors.ts';
import { AnySearchClient, AnySearchClientError } from '../src/providers/anysearchClient.ts';
import { AnySearchProvider, anySearchErrorCode } from '../src/providers/anysearch.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';

import { ProviderRunner } from '../src/providerRunner.ts';
import { fakeSearchProvider } from './helpers/fake-provider.mjs';
import { lineOf, runChecks, OFFLINE_FETCH_STUB } from './gates-lib.mjs';
import { parseModule, walk } from './module-syntax.mjs';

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
const FUNCTION_NODE_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const TRANSPARENT_NODE_TYPES = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'ChainExpression',
]);
const TS_EXPRESSION_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'TSNonNullExpression']);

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

export async function collect(dir) {
  const found = [];
  const walk = async (current) => {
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

async function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function codedError(code, message = 'boom') {
  return webError(message, code);
}

function rawCodedError(code, message = 'boom') {
  return Object.assign(new Error(message), { code });
}

function runnerOver(providers, sections = {}) {
  const settings = {
    requestTimeoutMs: 1_000,
    fallbackFailureClasses: FAILURE_CLASSES,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 300_000,
    ...sections,
  };
  return new ProviderRunner({ settings: () => settings, providers, clock: Date.now });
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
  assert.equal(blocked.cause?.code, 'WEB_BLOCKED_URL', 'the original error must ride along as cause');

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
  assert.equal(wrapped.cause?.message, 'boom');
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
  const recoverable = [];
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
  ];
  for (const testCase of cases) {
    assert.deepEqual(findUnwrappedBareThrows('fixture.ts', testCase.source), testCase.expected, testCase.name);
  }
}

export function findUnwrappedBareThrows(file, source) {
  const { parsed, starts } = parseModule(source, file);
  const { bindings, byName, declarationIds } = collectBindings(parsed.program);
  collectReferences(parsed.program, byName, declarationIds);
  const protectedFunctions = new Set();
  const allowedMapReferences = new Set();
  findProviderOperationMaps(parsed.program, byName, protectedFunctions, allowedMapReferences);
  protectExclusiveHelpers(bindings, protectedFunctions, allowedMapReferences);
  const violations = [];
  walk(parsed.program, (node) => {
    if (node.type !== 'ThrowStatement' || !isBareError(node.argument, byName)) return;
    if ([...protectedFunctions].some((fn) => containsNode(fn, node))) return;
    violations.push(`${file}:${lineOf(starts, node.start)}`);
  });
  return violations;
}

function unwrapNode(node) {
  let current = node;
  while (current !== null && current !== undefined && TRANSPARENT_NODE_TYPES.has(current.type)) current = current.expression;
  return current;
}

function patternIdentifiers(pattern, found = []) {
  if (pattern === null || pattern === undefined) return found;
  if (pattern.type === 'Identifier') {
    found.push(pattern);
    return found;
  }
  if (pattern.type === 'AssignmentPattern' || pattern.type === 'RestElement') {
    return patternIdentifiers(pattern.left ?? pattern.argument, found);
  }
  if (pattern.type === 'TSParameterProperty') return patternIdentifiers(pattern.parameter, found);
  if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties) {
      patternIdentifiers(property.type === 'RestElement' ? property.argument : property.value, found);
    }
    return found;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) patternIdentifiers(element, found);
  }
  return found;
}

function enclosingScope(ancestors, program) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index];
    if (node.type === 'Program' || node.type === 'BlockStatement' || FUNCTION_NODE_TYPES.has(node.type)) return node;
  }
  return program;
}

function collectBindings(program) {
  const bindings = [];
  const byName = new Map();
  const declarationIds = new Set();
  const add = (name, value, scope, start, extra = {}) => {
    const binding = { name, value, scope, start, kind: 'local', references: [], ...extra };
    bindings.push(binding);
    const named = byName.get(name);
    if (named === undefined) byName.set(name, [binding]);
    else named.push(binding);
  };
  const addPattern = (pattern, scope, start) => {
    for (const identifier of patternIdentifiers(pattern)) {
      declarationIds.add(identifier);
      add(identifier.name, null, scope, start);
    }
  };
  walk(program, (node, ancestors) => {
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        declarationIds.add(specifier.local);
        const imported =
          specifier.type === 'ImportSpecifier'
            ? specifier.imported.type === 'Identifier'
              ? specifier.imported.name
              : String(specifier.imported.value)
            : specifier.type === 'ImportDefaultSpecifier'
              ? 'default'
              : '*';
        add(specifier.local.name, null, program, node.start, {
          kind: 'import',
          importedName: imported,
          source: node.source.value,
        });
      }
      return;
    }
    if (node.type === 'VariableDeclarator') {
      const scope = enclosingScope(ancestors, program);
      if (node.id.type === 'Identifier') {
        declarationIds.add(node.id);
        add(node.id.name, node.init, scope, node.start);
      } else {
        addPattern(node.id, scope, node.start);
      }
      return;
    }
    if (node.type === 'CatchClause' && node.param !== null) {
      addPattern(node.param, node, node.start);
      return;
    }
    if (!FUNCTION_NODE_TYPES.has(node.type)) return;
    if (node.type === 'FunctionDeclaration' && node.id !== null) {
      declarationIds.add(node.id);
      add(node.id.name, node, enclosingScope(ancestors, program), node.start);
    } else if (node.type === 'FunctionExpression' && node.id !== null) {
      declarationIds.add(node.id);
      add(node.id.name, node, node, node.start);
    }
    for (const param of node.params) addPattern(param, node, param.start);
  });
  return { bindings, byName, declarationIds };
}

function resolveBinding(byName, name, offset) {
  const candidates = (byName.get(name) ?? []).filter((binding) => offset >= binding.scope.start && offset <= binding.scope.end);
  candidates.sort((left, right) => {
    const size = left.scope.end - left.scope.start - (right.scope.end - right.scope.start);
    if (size !== 0) return size;
    const leftBefore = left.start <= offset ? 0 : 1;
    const rightBefore = right.start <= offset ? 0 : 1;
    if (leftBefore !== rightBefore) return leftBefore - rightBefore;
    return right.start - left.start;
  });
  return candidates[0];
}

function isTypePosition(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index];
    if (node.type === 'Program' || node.type === 'BlockStatement' || FUNCTION_NODE_TYPES.has(node.type)) return false;
    if (node.type.startsWith('TS') && !TS_EXPRESSION_WRAPPERS.has(node.type)) return true;
  }
  return false;
}

function isReferenceIdentifier(node, ancestors, declarationIds) {
  if (declarationIds.has(node) || isTypePosition(ancestors)) return false;
  const parent = ancestors.at(-1);
  if (parent === undefined) return false;
  if ((parent.type === 'Property' || parent.type === 'PropertyDefinition' || parent.type === 'MethodDefinition') && !parent.computed) {
    if (parent.key === node) return false;
  }
  if (parent.type === 'MemberExpression' && !parent.computed && parent.property === node) return false;
  if (
    (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') &&
    parent.label === node
  ) {
    return false;
  }
  if (parent.type === 'ExportSpecifier' && parent.exported === node && parent.local !== node) return false;
  return true;
}

function collectReferences(program, byName, declarationIds) {
  walk(program, (node, ancestors) => {
    if (node.type !== 'Identifier' || !isReferenceIdentifier(node, ancestors, declarationIds)) return;
    const binding = resolveBinding(byName, node.name, node.start);
    if (binding !== undefined) binding.references.push(node);
  });
}

function propertyName(property) {
  if (property.type !== 'Property' || property.computed) return undefined;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') return property.key.value;
  return undefined;
}

function resolveObjectExpression(node, byName, seen = new Set()) {
  const value = unwrapNode(node);
  if (value === null || value === undefined) return null;
  if (value.type === 'ObjectExpression') return value;
  if (value.type !== 'Identifier') return null;
  const binding = resolveBinding(byName, value.name, value.start);
  if (binding === undefined || binding.value === null || seen.has(binding)) return null;
  seen.add(binding);
  return resolveObjectExpression(binding.value, byName, seen);
}

function findMapValue(object, byName, seen = new Set()) {
  if (object === null || seen.has(object)) return null;
  seen.add(object);
  for (let index = object.properties.length - 1; index >= 0; index -= 1) {
    const property = object.properties[index];
    if (property.type === 'SpreadElement') {
      const spread = resolveObjectExpression(property.argument, byName);
      const found = findMapValue(spread, byName, seen);
      if (found !== null) return found;
      continue;
    }
    if (propertyName(property) === 'map') return unwrapNode(property.value);
  }
  return null;
}

function isProviderOperationBinding(binding) {
  return binding?.kind === 'import' && binding.importedName === 'providerOperation' && /(?:^|\/)shared\.[cm]?[jt]s$/u.test(binding.source);
}

function findProviderOperationMaps(program, byName, protectedFunctions, allowedMapReferences) {
  walk(program, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = unwrapNode(node.callee);
    if (callee?.type !== 'Identifier') return;
    const binding = resolveBinding(byName, callee.name, callee.start);
    if (!isProviderOperationBinding(binding)) return;
    const object = resolveObjectExpression(node.arguments[0], byName);
    const mapValue = findMapValue(object, byName);
    if (mapValue === null) return;
    if (FUNCTION_NODE_TYPES.has(mapValue.type)) protectedFunctions.add(mapValue);
    else if (mapValue.type === 'Identifier') allowedMapReferences.add(mapValue);
  });
}

function functionNodeOfBinding(binding) {
  const value = unwrapNode(binding?.value);
  return FUNCTION_NODE_TYPES.has(value?.type) ? value : null;
}

function containsNode(outer, inner) {
  return inner.start >= outer.start && inner.end <= outer.end;
}

function protectExclusiveHelpers(bindings, protectedFunctions, allowedMapReferences) {
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const binding of bindings) {
      const fn = functionNodeOfBinding(binding);
      if (fn === null || protectedFunctions.has(fn) || binding.references.length === 0) continue;
      let usedByProtectedCaller = false;
      let exclusive = true;
      for (const reference of binding.references) {
        const fromMap = allowedMapReferences.has(reference) || [...protectedFunctions].some((outer) => containsNode(outer, reference));
        if (fromMap) usedByProtectedCaller = true;
        else if (!containsNode(fn, reference)) {
          exclusive = false;
          break;
        }
      }
      if (exclusive && usedByProtectedCaller) {
        protectedFunctions.add(fn);
        expanded = true;
      }
    }
  }
}

function isBareErrorConstructor(callee) {
  const node = unwrapNode(callee);
  if (node?.type === 'Identifier') return BARE_ERROR_NAMES.has(node.name);
  if (node?.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return false;
  if (node.object.type !== 'Identifier' || !['globalThis', 'global', 'window'].includes(node.object.name)) return false;
  return BARE_ERROR_NAMES.has(node.property.name);
}

function isBareError(expression, byName, seen = new Set()) {
  const node = unwrapNode(expression);
  if (node === null || node === undefined) return false;
  if (node.type === 'NewExpression' || node.type === 'CallExpression') return isBareErrorConstructor(node.callee);
  if (node.type === 'Identifier') {
    const binding = resolveBinding(byName, node.name, node.start);
    if (binding === undefined || binding.kind === 'import' || binding.value === null || seen.has(binding)) return false;
    seen.add(binding);
    return isBareError(binding.value, byName, seen);
  }
  if (node.type === 'ConditionalExpression') {
    return isBareError(node.consequent, byName, seen) || isBareError(node.alternate, byName, seen);
  }
  if (node.type === 'LogicalExpression') return isBareError(node.left, byName, seen) || isBareError(node.right, byName, seen);
  if (node.type === 'SequenceExpression') return isBareError(node.expressions.at(-1), byName, seen);
  if (node.type === 'AssignmentExpression') return isBareError(node.right, byName, seen);
  return false;
}

async function a8FirecrawlBareErrorWrapped() {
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
      for (const [operation, request] of [
        ['search', { query: 'deepseek' }],
        ['fetch', { url: 'https://example.com/' }],
      ]) {
        await assert.rejects(
          () => provider[operation](request),
          (error) => {
            assert.equal(isSeamError(error), true, `${operation} 逃出了非 seam 错误：${error?.name}`);
            assert.equal(error.code, 'WEB_PROVIDER_ERROR', `${operation} 的裸错误应映射为 WEB_PROVIDER_ERROR`);
            assert.match(error.message, /Firecrawl .*failed: upstream says no/u);
            assert.ok(error instanceof Error);
            return true;
          },
        );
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
    const calls = [];
    const providers = {
      first: fakeSearchProvider('first', calls, { fail: codedError(code, `${code} failure`) }),
      second: fakeSearchProvider('second', calls),
    };
    const runner = runnerOver(providers, { first: { enabled: true }, second: { enabled: true } });
    await assert.rejects(
      () => runner.run({ capability: 'search', order: ['first', 'second'], request: { query: 'q' } }),
      (error) => error.code === code,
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
          assert.equal(error.code, 'WEB_PROVIDER_ERROR');
          assert.equal(isRecoverable(error), true, '上游拒绝应让下一家继续尝试');
          return true;
        },
      );
    },
  );
}

export async function d13AllFailedCodeSplit() {
  const called = [];
  const calledRunner = runnerOver(
    {
      a: fakeSearchProvider('a', called, { fail: new Error('network down') }),
      b: fakeSearchProvider('b', called, { fail: new Error('network down') }),
    },
    { a: { enabled: true }, b: { enabled: true } },
  );
  await assert.rejects(
    () => calledRunner.run({ capability: 'search', order: ['a', 'b'], request: { query: 'q' } }),
    (error) => error.code === 'WEB_PROVIDER_ERROR',
    '真正发起过调用后全败应抛 WEB_PROVIDER_ERROR',
  );
  const skippedRunner = runnerOver(
    { a: fakeSearchProvider('a', called), b: fakeSearchProvider('b', called) },
    { a: { enabled: false }, b: { enabled: false } },
  );
  await assert.rejects(
    () => skippedRunner.run({ capability: 'search', order: ['a', 'b'], request: { query: 'q' } }),
    (error) => {
      assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', '一次都没发起调用应抛 WEB_PROVIDER_UNAVAILABLE');
      assert.match(error.message, /All search providers failed/u);
      return true;
    },
  );
  assert.deepEqual(called, ['a', 'b'], '只有真正发起过调用的两家才计数');
}

export function d14RedirectBlockedIsRecoverable() {
  const redirectBlocked = codedError('WEB_REDIRECT_BLOCKED', 'HTTP fetch exceeded 5 redirects');
  const calls = [];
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
