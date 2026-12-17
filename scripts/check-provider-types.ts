#!/usr/bin/env node

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { gateFilesUnder, gateLoadSources, lineOf, runChecks, type GateSource } from './gates-lib.ts';
import { parseModule, walk } from './module-syntax.ts';
import type { ModuleSyntax, SyntaxNode } from './module-syntax.ts';
import type { ESTree } from 'rolldown/utils';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
type MethodDefinitionNode = Extract<SyntaxNode, { type: 'MethodDefinition' | 'TSAbstractMethodDefinition' }>;
type TypeAssertionNode = Extract<SyntaxNode, { type: 'TSAsExpression' | 'TSTypeAssertion' }>;
type TypeAliasNode = Extract<SyntaxNode, { type: 'TSTypeAliasDeclaration' }>;

function unwrapParenthesizedType(node: ESTree.TSType | null | undefined): ESTree.TSType | null | undefined {
  let current = node;
  while (current?.type === 'TSParenthesizedType') current = current.typeAnnotation;
  return current;
}

function unwrapParenthesizedExpression(node: SyntaxNode | null | undefined): SyntaxNode | null | undefined {
  let current = node;
  while (current?.type === 'ParenthesizedExpression') current = current.expression;
  return current;
}

function typeArgumentsOf(node: ESTree.TSType | null | undefined): readonly ESTree.TSType[] {
  if (node?.type === 'TSTypeReference') return node.typeArguments?.params ?? [];
  return [];
}

function declarationOfExport(node: SyntaxNode): SyntaxNode | null | undefined {
  return node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration' ? node.declaration : node;
}

function exportedNames(program: ModuleSyntax['program']): Set<string> {
  const names = new Set<string>();
  for (const node of program.body) {
    const declaration = declarationOfExport(node);
    if (declaration?.type === 'ClassDeclaration' && declaration.id !== null) names.add(declaration.id.name);
    if (node.type !== 'ExportNamedDeclaration') continue;
    for (const specifier of node.specifiers) {
      if (specifier.local.type === 'Identifier') names.add(specifier.local.name);
    }
  }
  return names;
}

function typeAliases(program: ModuleSyntax['program']): Map<string, TypeAliasNode> {
  const aliases = new Map<string, TypeAliasNode>();
  for (const node of program.body) {
    const declaration = declarationOfExport(node);
    if (declaration?.type === 'TSTypeAliasDeclaration') aliases.set(declaration.id.name, declaration);
  }
  return aliases;
}

function resolveType(
  node: ESTree.TSType | null | undefined,
  aliases: ReadonlyMap<string, TypeAliasNode>,
  bindings: ReadonlyMap<string, ESTree.TSType | null | undefined> = new Map(),
  seen: ReadonlySet<string> = new Set(),
): ESTree.TSType | null | undefined {
  const current = unwrapParenthesizedType(node);
  if (current?.type !== 'TSTypeReference' || current.typeName?.type !== 'Identifier') return current;
  const name = current.typeName.name;
  const parameters = typeArgumentsOf(current);
  if (parameters.length === 0 && bindings.has(name)) return resolveType(bindings.get(name), aliases, new Map(), seen);
  const alias = aliases.get(name);
  if (alias === undefined) {
    const resolved: ESTree.TSType[] = [];
    for (const parameter of parameters) {
      const next = resolveType(parameter, aliases, bindings, seen);
      if (next === null || next === undefined) return current;
      resolved.push(next);
    }
    if (resolved.every((parameter, index) => parameter === parameters[index])) return current;
    if (current.typeArguments === null || current.typeArguments === undefined) return current;
    return { ...current, typeArguments: { ...current.typeArguments, params: resolved } };
  }
  const declared = alias.typeParameters?.params ?? [];
  if (declared.length !== parameters.length || seen.has(name)) return current;
  const nextBindings = new Map(
    declared.map((parameter, index) => [parameter.name.name, resolveType(parameters[index], aliases, bindings, seen)]),
  );
  return resolveType(alias.typeAnnotation, aliases, nextBindings, new Set([...seen, name]));
}

function isPromiseUnknownType(node: ESTree.TSType | null | undefined, aliases: ReadonlyMap<string, TypeAliasNode>): boolean {
  const resolved = resolveType(node, aliases);
  if (resolved?.type !== 'TSTypeReference') return false;
  if (resolved.typeName?.type !== 'Identifier' || resolved.typeName.name !== 'Promise') return false;
  const parameters = typeArgumentsOf(resolved);
  return parameters.length === 1 && resolveType(parameters[0], aliases)?.type === 'TSUnknownKeyword';
}

function isMethodDefinition(node: SyntaxNode | null | undefined): node is MethodDefinitionNode {
  return (node?.type === 'MethodDefinition' || node?.type === 'TSAbstractMethodDefinition') && node.kind === 'method';
}

function findPromiseUnknown(sources: readonly GateSource[]): string[] {
  const hits: string[] = [];
  for (const { file, text } of sources) {
    const { parsed, starts } = parseModule(text, file);
    const exported = exportedNames(parsed.program);
    const aliases = typeAliases(parsed.program);
    walk(parsed.program, (node, ancestors) => {
      if (!isMethodDefinition(node)) return;
      if (node.accessibility === 'private' || node.accessibility === 'protected') return;
      if (node.key?.type === 'PrivateIdentifier') return;
      const owner = ancestors.at(-2);
      if (owner?.type !== 'ClassDeclaration' || owner.id === null || !/Provider$/u.test(owner.id.name)) return;
      if (!exported.has(owner.id.name)) return;
      if (!isPromiseUnknownType(node.value?.returnType?.typeAnnotation, aliases)) return;
      hits.push(`${file}:${lineOf(starts, node.key.start)}`);
    });
  }
  return hits;
}

function isTypeAssertion(node: SyntaxNode | null | undefined): node is TypeAssertionNode {
  return node?.type === 'TSAsExpression' || node?.type === 'TSTypeAssertion';
}

function isUnknownTypeAssertion(node: TypeAssertionNode | null | undefined): boolean {
  return unwrapParenthesizedType(node?.typeAnnotation)?.type === 'TSUnknownKeyword';
}

function findDoubleCast(sources: readonly GateSource[]): string[] {
  const hits: string[] = [];
  for (const { file, text } of sources) {
    const { parsed, starts } = parseModule(text, file);
    walk(parsed.program, (node) => {
      if (!isTypeAssertion(node)) return;
      const inner = unwrapParenthesizedExpression(node.expression);
      if (!isTypeAssertion(inner)) return;
      if (!isUnknownTypeAssertion(node) && !isUnknownTypeAssertion(inner)) return;
      hits.push(`${file}:${lineOf(starts, node.start)}`);
    });
  }
  return hits;
}

export async function providerTypeProblems() {
  const providerFiles = await gateFilesUnder(ROOT, 'src/providers', '.ts');
  return findPromiseUnknown(await gateLoadSources(ROOT, [...providerFiles, 'src/index.ts']));
}

export async function doubleCastProblems() {
  return findDoubleCast(await gateLoadSources(ROOT, await gateFilesUnder(ROOT, 'src', '.ts')));
}

const CORPUS: Array<readonly [string, string, number]> = [
  ["'Promise<unknown>' inside a string literal", 'const note = "Promise<unknown>";\n', 0],
  [
    'a public provider method with Promise<unknown>',
    'export class ExampleProvider {\n  search(): Promise<unknown> {\n    return read();\n  }\n}\n',
    1,
  ],
  [
    'an abstract public provider method with Promise<unknown>',
    'export abstract class ExampleProvider {\n  abstract search(): Promise<unknown>;\n}\n',
    1,
  ],
  ['Promise<"" + "unknown">' + '> split across two strings', 'const note = "Promise<" + "unknown>";\n', 0],
  ['Promise<Record<string, unknown>>', 'export function pick(): Promise<Record<string, unknown>> {\n  return read();\n}\n', 0],
  ['a template string that spells Promise<unknown>', 'const note = `Promise<unknown>`;\n', 0],
  [
    'a provider method returning through a parenthesized alias',
    'type ProviderResult = Promise<(unknown)>;\nexport class ExampleProvider {\n  search(): (ProviderResult) {\n    return read();\n  }\n}\n',
    1,
  ],
  [
    'a provider method returning a generic alias with unknown',
    'type P<T> = Promise<T>;\nexport class ExampleProvider {\n  search(): P<unknown> {\n    return read();\n  }\n}\n',
    1,
  ],
  [
    'provider inputs and internal implementations with Promise<unknown>',
    'export class ExampleProvider {\n  search(input: Promise<unknown>): void {}\n  private internal(): Promise<unknown> {\n    return read();\n  }\n}\nexport function helper(): Promise<unknown> {\n  return read();\n}\n',
    0,
  ],
  [
    'an exported non-provider client with raw unknown input and output',
    'type P<T> = Promise<T>;\nexport class ExampleClient {\n  request(input: P<unknown>): Promise<unknown> {\n    return read();\n  }\n}\n',
    0,
  ],
];

const CAST_CORPUS: Array<readonly [string, string, number]> = [
  ['a comment that spells the sequence', '// as unknown as\n', 0],
  ['a real double cast', 'const value = raw as unknown as string;\n', 1],
  ['a single cast next to an unrelated unknown', 'const value = raw as unknown;\nconst other = raw as string;\n', 0],
  ['as unknown as across two lines', 'const value = raw as\n  unknown as string;\n', 1],
  ['a parenthesized as double cast', 'const value = (raw as (unknown)) as string;\n', 1],
  ['a parenthesized angle-bracket double cast', 'const value = <string>(<unknown>raw);\n', 1],
  ['a single parenthesized angle-bracket cast', 'const value = (<unknown>raw);\n', 0],
];

const CASES = [
  [
    'C139',
    async () => {
      const problems = await providerTypeProblems();
      if (problems.length > 0) throw new Error(`provider methods must not return Promise<unknown>: ${problems.join(', ')}`);
      return 'no Promise<unknown> in src/providers or src/index.ts';
    },
  ],
  [
    'C140',
    async () => {
      const problems = await doubleCastProblems();
      if (problems.length > 0) throw new Error(`src must not use as unknown as: ${problems.join(', ')}`);
      return 'no as unknown as in src';
    },
  ],
  [
    'C180',
    () => {
      for (const [label, text, expected] of CORPUS) {
        const hits = findPromiseUnknown([{ file: 'src/corpus.ts', text }]);
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length}`);
      }
      for (const [label, text, expected] of CAST_CORPUS) {
        const hits = findDoubleCast([{ file: 'src/corpus.ts', text }]);
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length}`);
      }
      assert.throws(
        () => findDoubleCast([{ file: 'src/corpus.ts', text: 'const value = raw as unknown\n  as string;\n' }]),
        /module syntax parse failed for src\/corpus\.ts/u,
        'an invalid cross-line double cast must be rejected by parseModule',
      );
      return 'string literals, template strings, comments, single casts and nested generics are distinguished from the real shapes';
    },
  ],
];

await runChecks(CASES, { note: 'colon' });
