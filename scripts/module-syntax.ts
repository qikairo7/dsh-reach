import assert from 'node:assert/strict';
import { parseSync, type ESTree, type ParseResult, type ParserOptions } from 'rolldown/utils';
import { lineOf, lineStarts } from './gates-lib.ts';

const FUNCTION_VALUES = new Set(['FunctionExpression', 'ArrowFunctionExpression']);
const FUNCTION_DECLARATIONS = new Set(['FunctionDeclaration', 'TSDeclareFunction', 'ClassDeclaration']);

export type SyntaxNode = ESTree.Node;

export interface ParsedModule {
  parsed: ParseResult;
  starts: number[];
}

export interface ExportEntry {
  localName: string | null;
  publicName: string;
}

export interface SyntaxEdge {
  specifier: string;
  typeOnly: boolean;
  line: number;
}

export interface ModuleSyntax {
  exports: ExportEntry[];
  exportNames: string[];
  edges: SyntaxEdge[];
  program: ParseResult['program'];
  starts: number[];
}

export interface FunctionDefinition {
  name: string;
  line: number;
}

type StaticExportEntry = ParseResult['module']['staticExports'][number]['entries'][number];
type SyntaxEdgeWithOffset = SyntaxEdge & { offset: number };

export function parseModule(source: string, filename: string, options?: ParserOptions | null): ParsedModule {
  if (typeof filename !== 'string' || filename.length === 0) throw new TypeError('moduleSyntax requires a filename');
  const parsed = parseSync(filename, source, options);
  if (parsed.errors.length > 0) {
    const error = parsed.errors[0];
    const starts = lineStarts(source);
    const label = error.labels?.find(({ start }) => Number.isInteger(start) && start >= 0 && start <= source.length);
    let location = '';
    if (label !== undefined) {
      const line = lineOf(starts, label.start);
      const column = label.start - starts[line - 1] + 1;
      location = `:${line}:${column}`;
    }
    throw new Error(`module syntax parse failed for ${filename}${location}: ${error.message}`);
  }
  return { parsed, starts: lineStarts(source) };
}

function bindingNames(pattern: SyntaxNode | null | undefined, names: string[] = []): string[] {
  if (pattern === null || pattern === undefined) return names;
  if (pattern.type === 'Identifier') {
    names.push(pattern.name);
    return names;
  }
  if (pattern.type === 'AssignmentPattern') return bindingNames(pattern.left, names);
  if (pattern.type === 'RestElement') return bindingNames(pattern.argument, names);
  if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties) {
      if (property.type === 'RestElement') bindingNames(property.argument, names);
      else bindingNames(property.value, names);
    }
    return names;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) bindingNames(element, names);
  }
  return names;
}

function declarationOf(node: SyntaxNode): SyntaxNode | null | undefined {
  if (node.type === 'ExportNamedDeclaration') return node.declaration;
  if (node.type === 'ExportDefaultDeclaration') return node.declaration;
  return node;
}

function publicNameOf(specifier: StaticExportEntry['exportName']): string {
  if (specifier.kind === 'Default') return 'default';
  if (specifier.kind === 'Name') {
    assert(specifier.name !== null);
    return specifier.name;
  }
  return '*';
}

function moduleExportName(node: { type: string; name?: string | null; value?: unknown }): string | null {
  if (node.type === 'Identifier') return node.name ?? null;
  return node.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
}

function localNameOf(entry: StaticExportEntry, node: SyntaxNode | undefined, publicName: string): string | null {
  if (entry.localName.kind === 'Name') return entry.localName.name;
  if (node?.type !== 'ExportNamedDeclaration') return null;
  if (node.source !== null) return null;
  const specifier = node.specifiers.find((candidate) => moduleExportName(candidate.exported) === publicName);
  return specifier === undefined ? null : moduleExportName(specifier.local);
}

export function exportEntries(parsed: ParseResult): ExportEntry[] {
  const exportNodes = parsed.program.body.filter((node) => node.type.startsWith('Export') || node.type === 'TSExportAssignment');
  const entries = parsed.module.staticExports.flatMap((group) =>
    group.entries.map((entry) => {
      const publicName = publicNameOf(entry.exportName);
      const node = exportNodes.find((candidate) => candidate.start <= entry.start && entry.end <= candidate.end);
      return { localName: localNameOf(entry, node, publicName), publicName, offset: entry.start };
    }),
  );
  entries.sort((left, right) => left.offset - right.offset);
  return entries.map(({ offset: _offset, ...entry }) => entry);
}

function staticSpecifier(node: unknown): { value: string; start: number } | null {
  if (!isNode(node)) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return { value: node.value, start: node.start };
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return { value: node.quasis[0].value.cooked ?? node.quasis[0].value.raw, start: node.start };
  }
  return null;
}

function addEdge(edges: SyntaxEdgeWithOffset[], starts: readonly number[], specifier: string, start: number, typeOnly: boolean): void {
  edges.push({ specifier, typeOnly, line: lineOf(starts, start), offset: start });
}

function isCreateRequireCall(node: SyntaxNode): boolean {
  if (node.type !== 'CallExpression' || node.callee.type !== 'CallExpression') return false;
  const callee = node.callee.callee;
  return callee.type === 'Identifier' && callee.name === 'createRequire';
}

export function memberTail(member: SyntaxNode | null | undefined): string | undefined {
  if (member?.type !== 'MemberExpression' || member.computed) return undefined;
  return member.property.type === 'Identifier' ? member.property.name : undefined;
}

function isNode(value: unknown): value is SyntaxNode {
  return value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string';
}

export function walk(root: unknown, visit: (node: SyntaxNode, ancestors: SyntaxNode[]) => void): void {
  const ancestors: SyntaxNode[] = [];
  const visitValue = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const entry of value) visitValue(entry);
      return;
    }
    if (!isNode(value)) return;
    visit(value, ancestors);
    const children: SyntaxNode[] = [];
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'parent') continue;
      if (Array.isArray(entry)) {
        for (const child of entry) if (isNode(child)) children.push(child);
      } else if (isNode(entry)) {
        children.push(entry);
      }
    }
    children.sort((left, right) => left.start - right.start);
    ancestors.push(value);
    for (const child of children) visitValue(child);
    ancestors.pop();
  };
  visitValue(root);
}

export function moduleSyntax(source: string, filename: string): ModuleSyntax {
  const { parsed, starts } = parseModule(source, filename);
  const exports = exportEntries(parsed);
  const edges: SyntaxEdgeWithOffset[] = [];
  for (const group of parsed.module.staticImports) {
    addEdge(
      edges,
      starts,
      group.moduleRequest.value,
      group.moduleRequest.start,
      group.entries.length > 0 && group.entries.every((entry) => entry.isType === true),
    );
  }
  for (const node of parsed.program.body) {
    if (node.type === 'ExportNamedDeclaration' && node.source !== null) {
      addEdge(
        edges,
        starts,
        node.source.value,
        node.source.start,
        node.exportKind === 'type' || (node.specifiers.length > 0 && node.specifiers.every((specifier) => specifier.exportKind === 'type')),
      );
    } else if (node.type === 'ExportAllDeclaration') {
      addEdge(edges, starts, node.source.value, node.source.start, node.exportKind === 'type');
    }
  }
  walk(parsed.program, (node) => {
    if (node.type === 'ImportExpression' || node.type === 'TSImportType') {
      const specifier = staticSpecifier(node.source);
      if (specifier !== null) addEdge(edges, starts, specifier.value, specifier.start, node.type === 'TSImportType');
      return;
    }
    if (node.type !== 'CallExpression') return;
    if (!(node.callee?.type === 'Identifier' && node.callee.name === 'require') && !isCreateRequireCall(node)) return;
    const specifier = staticSpecifier(node.arguments[0]);
    if (specifier !== null) addEdge(edges, starts, specifier.value, specifier.start, false);
  });
  edges.sort((left, right) => left.offset - right.offset);
  return {
    exports,
    exportNames: [...new Set(exports.map((entry) => entry.publicName))],
    edges: edges.map(({ offset: _offset, ...edge }) => edge),
    program: parsed.program,
    starts,
  };
}

export function functionDefinitions(source: string, filename: string): FunctionDefinition[] {
  const { parsed, starts } = parseModule(source, filename);
  const definitions: FunctionDefinition[] = [];
  for (const node of parsed.program.body) {
    const declaration = declarationOf(node);
    if (declaration === null || declaration === undefined) continue;
    if (declaration.type === 'VariableDeclaration') {
      for (const entry of declaration.declarations) {
        if (entry.init === null || entry.init === undefined || !FUNCTION_VALUES.has(entry.init.type)) continue;
        for (const name of bindingNames(entry.id)) definitions.push({ name, line: lineOf(starts, declaration.start) });
      }
      continue;
    }
    if (FUNCTION_DECLARATIONS.has(declaration.type) && 'id' in declaration && declaration.id?.type === 'Identifier') {
      definitions.push({ name: declaration.id.name, line: lineOf(starts, declaration.start) });
    }
  }
  return definitions;
}
