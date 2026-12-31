import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DANGEROUS_IMPORTS = new Set(['node:child_process', 'child_process']);

export interface AstNode {
  readonly type?: string;
  readonly start?: number;
  readonly end?: number;
  readonly [key: string]: unknown;
}

export function walkAst(node: unknown, visit: (node: AstNode) => void): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  const record = node as AstNode;
  if (typeof record.type === 'string') visit(record);
  for (const [key, value] of Object.entries(record)) {
    if (key === 'loc' || key === 'range') continue;
    walkAst(value, visit);
  }
}

function identifier(value: unknown): string | undefined {
  const node = value as AstNode | undefined;
  if (node?.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node?.type === 'MemberExpression') {
    const prop = node.property as AstNode;
    const name = node.computed ? prop.value : prop.name;
    if (name === 'createRequire' || (name === 'require' && identifier(node.object) === 'module')) return name;
  }
}

export function requireCalls(program: unknown) {
  const factories = new Set(['createRequire']);
  const loaders = new Set(['require']);
  const createsLoader = (node: AstNode) => node.type === 'CallExpression' && factories.has(identifier(node.callee) ?? '');
  walkAst(program, (node) => {
    const local = identifier(node.local);
    if (local && node.type === 'ImportSpecifier' && identifier(node.imported) === 'createRequire') factories.add(local);
  });
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const name = identifier(node.id);
    const init = node.init as AstNode | undefined;
    if (!name || !init) return;
    if (factories.has(identifier(init) ?? '')) factories.add(name);
    if (createsLoader(init) || loaders.has(identifier(init) ?? '')) loaders.add(name);
  });
  return (node: AstNode): boolean => {
    if (node.type !== 'CallExpression') return false;
    const callee = node.callee as AstNode;
    return loaders.has(identifier(callee) ?? '') || createsLoader(callee);
  };
}

export function importEqualsSource(node: AstNode): string | undefined {
  if (node.type !== 'TSImportEqualsDeclaration') return;
  const reference = node.moduleReference as AstNode;
  if (reference.type !== 'TSExternalModuleReference') return;
  const expression = reference.expression as AstNode;
  if (typeof expression.value === 'string') return expression.value;
}

export function sourceBoundaryProblems(file: string, source: string): string[] {
  const problems: string[] = [];
  const parsed = parseSync(file, source);
  for (const error of parsed.errors) problems.push(`${file} 语法错误：${error.message}`);
  const isRequire = requireCalls(parsed.program);
  walkAst(parsed.program, (node) => {
    const commonJS = isRequire(node);
    const alias = importEqualsSource(node);
    if (
      commonJS ||
      alias !== undefined ||
      ['ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'ImportDeclaration', 'TSImportType'].includes(node.type ?? '')
    ) {
      const sourceNode = commonJS && Array.isArray(node.arguments) ? node.arguments[0] : node.source;
      const spec = alias ?? (sourceNode as AstNode | undefined)?.value;
      if ((commonJS || node.type === 'ImportExpression') && typeof spec !== 'string') problems.push(file + ' 动态导入须使用字面量');
      if (typeof spec === 'string') {
        if (DANGEROUS_IMPORTS.has(spec)) problems.push(file + ' 运行时源码禁止直接引入 ' + spec);
        if (spec === 'node:module' || spec === 'module') {
          const namedFactory =
            node.type === 'ImportDeclaration' &&
            Array.isArray(node.specifiers) &&
            node.specifiers.length === 1 &&
            node.specifiers[0].type === 'ImportSpecifier' &&
            identifier(node.specifiers[0].imported) === 'createRequire';
          if (!namedFactory) problems.push(file + ' 运行时从 node:module 仅可静态具名导入 createRequire');
        }
        if (spec.startsWith('.')) {
          const target = relative(ROOT, resolve(ROOT, dirname(file), spec)).replaceAll('\\', '/');
          const client = (p: string) => p.startsWith('src/client/');
          const provider = (p: string) => p.startsWith('src/providers/');
          if (!target.startsWith('src/') && !(commonJS && target === 'package.json'))
            problems.push(file + ' 运行时代码不得依赖测试或门禁脚本：' + spec);
          if (
            (!client(file) && client(target)) ||
            (client(file) && !client(target) && !['src/settings.ts', 'src/errors.ts', 'src/callAnnotationTypes.ts'].includes(target)) ||
            (target === 'src/index.ts' && file !== target) ||
            (target === 'src/entryConfig.ts' && file !== 'src/index.ts') ||
            (provider(target) && !provider(file) && file !== 'src/index.ts')
          )
            problems.push(file + ' 违反模块依赖方向 ' + target);
        }
      }
    }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const value = node.value;
      if (/^@(?:modelcontextprotocol\/|anysearch\/anysearch-dsh(?:\/|$)|keenable\/dsh-keenable(?:\/|$))/u.test(value)) {
        problems.push(`${file} 运行时应直接调用服务 API，不得依赖 MCP 或上游插件：${value}`);
      }
      if (/^(?:mcp-(?:session-id|protocol-version)$|https?:\/\/mcp\.exa\.ai(?:[/?#]|$))/iu.test(value)) {
        problems.push(`${file} 运行时禁止使用 MCP 端点或协议头`);
      }
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode | undefined;
      if (callee?.type === 'Identifier' && callee.name === 'eval') problems.push(`${file} 禁止调用 eval`);
    }
    if (node.type === 'NewExpression') {
      const callee = node.callee as AstNode | undefined;
      if (callee?.type === 'Identifier' && callee.name === 'Function') problems.push(`${file} 禁止 new Function`);
    }
    if (node.type === 'MemberExpression' && !('computed' in node && node.computed === true)) {
      const prop = node.property as AstNode | undefined;
      if (prop?.type === 'Identifier' && prop.name === 'dangerouslySetInnerHTML' && file !== 'src/client/page.ts') {
        problems.push(`${file} 禁止在允许列表外使用 dangerouslySetInnerHTML`);
      }
    }
  });
  return problems;
}
