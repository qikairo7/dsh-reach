#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export const ALLOWED_WORKFLOWS: ReadonlySet<string> = new Set([
  'check.yml',
  'cloud-review.yml',
  'compatibility.yml',
  'ocr-runtime.yml',
  'e2e-agent.yml',
  'publish.yml',
  'green-zone.yml',
  'eval-llm.yml',
  'pr-review.yml',
  'qa-security.yml',
  'wiki.yml',
  'windows-process-e2e.yml',
]);

const FORBIDDEN_TOP_LEVEL = new Set(['references', 'proofs', 'patches', 'lean-toolchain', 'e2e', 'pr-artifacts']);

const ALLOWED_ROOT_ENTRIES: ReadonlySet<string> = new Set([
  '.ael',
  '.editorconfig',
  '.gitattributes',
  '.github',
  '.gitignore',
  '.node-version',
  '.oxlintrc.json',
  '.prettierignore',
  '.worktreeinclude',
  'AGENTS.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'README.en.md',
  'README.md',
  'assets',
  'config',
  'docs',
  'e2e.config.ts',
  'knip.json',
  'locale',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'robots.txt',
  'scripts',
  'src',
  'tests',
  'tsconfig.client.json',
  'tsconfig.json',
  'tsconfig.server.json',
  '.serena',
  'tsconfig.tests.json',
]);

const FORBIDDEN_PATH_PREFIXES = ['scripts/pr-artifacts/', 'scripts/helpers/', 'e2e/', 'references/', 'proofs/', 'patches/'];

const FORBIDDEN_PATHS = new Set([
  'config/tools.ts',
  'config/tsconfig.tools.json',
  'scripts/gates-lib.ts',
  'scripts/module-syntax.ts',
  'scripts/verify.ts',
  'scripts/tavily-confirmation.ts',
  'src/tavilyConfirmation.ts',
  'src/keenableFree.ts',
  '.github/PR-ARTIFACTS-LICENSE.md',
  '.autocorrectignore',
]);

export const MAX_FILE_LINES = 500;
const DANGEROUS_IMPORTS = new Set(['node:child_process', 'child_process']);

export function isAllowedRepoFile(path: string): boolean {
  const p = path.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (p === '' || p.startsWith('../') || p.startsWith('/')) return false;
  const top = p.split('/')[0] ?? '';
  if (top === '.serena') return p === '.serena/project.yml';
  if (FORBIDDEN_TOP_LEVEL.has(top)) return false;
  if (FORBIDDEN_PATHS.has(p)) return false;
  if (FORBIDDEN_PATH_PREFIXES.some((prefix) => p.startsWith(prefix))) return false;
  if (/^(?:src|scripts|tests|config)\/.*\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/iu.test(p)) {
    return p.startsWith('tests/') && p.endsWith('.e2e.ts');
  }
  if (top === '.github' && p.startsWith('.github/workflows/')) {
    const name = p.slice('.github/workflows/'.length);
    return !name.includes('/') && ALLOWED_WORKFLOWS.has(name);
  }
  if (p === '.githooks/commit-msg') return false;
  return true;
}

interface AstNode {
  readonly type?: string;
  readonly start?: number;
  readonly end?: number;
  readonly [key: string]: unknown;
}

function walkAst(node: unknown, visit: (node: AstNode) => void): void {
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

export function sourceBoundaryProblems(file: string, source: string): string[] {
  const problems: string[] = [];
  const parsed = parseSync(file, source);
  for (const error of parsed.errors) problems.push(`${file} 语法错误：${error.message}`);
  walkAst(parsed.program, (node) => {
    if (['ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'ImportDeclaration'].includes(node.type ?? '')) {
      const spec = (node.source as AstNode | undefined)?.value;
      if (node.type === 'ImportExpression' && typeof spec !== 'string') problems.push(file + ' 动态导入须使用字面量');
      if (typeof spec === 'string') {
        if (DANGEROUS_IMPORTS.has(spec)) problems.push(file + ' 运行时源码禁止直接引入 ' + spec);
        if (spec.startsWith('.')) {
          const target = relative(ROOT, resolve(ROOT, dirname(file), spec)).replaceAll('\\', '/');
          const client = (p: string) => p.startsWith('src/client/');
          const provider = (p: string) => p.startsWith('src/providers/');
          if (!target.startsWith('src/')) problems.push(file + ' 运行时代码不得依赖测试或门禁脚本：' + spec);
          if (
            (!client(file) && client(target)) ||
            (client(file) && !client(target) && !['src/settings.ts', 'src/errors.ts'].includes(target)) ||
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

interface TestModuleBoundary {
  readonly problems: readonly string[];
  readonly localImports: readonly string[];
}

function testModuleBoundary(file: string, source: string): TestModuleBoundary {
  const parsed = parseSync(file, source);
  let problems: string[] = [];
  const pluginImportProblems: string[] = [];
  const localImports = new Set<string>();
  const report = (message: string) => {
    problems = [...problems, message];
  };
  for (const error of parsed.errors) report(`${file} 语法错误：${error.message}`);
  const internalProjectModule = (specifier: string): string | undefined => {
    if (/(?:^|\/)src\//u.test(specifier) && !/(?:^|\/)src\/index(?:\.ts)?$/u.test(specifier)) return specifier;
    if (/(?:^|\/)scripts\//u.test(specifier)) return specifier;
    return undefined;
  };
  const processRequest = (
    specifier: string,
    syntax: 'static' | 'dynamic' | 'require' | 're-export',
    entries: readonly { readonly isType: boolean; readonly importName: unknown }[] = [],
    typeOnly = false,
  ) => {
    if (typeOnly) return;
    const normalized = specifier.replaceAll('\\', '/');
    if (/^(?:node:test(?:\/reporters)?|vitest|jest|@jest\/globals|mocha)$/u.test(normalized)) {
      report(`${file} 测试必须由项目 E2E 入口执行：${normalized}`);
    }
    const internal = internalProjectModule(normalized);
    if (internal !== undefined) report(`${file} 请通过宿主、来源或命令行验证行为，禁止直接导入内部模块：${internal}`);
    const publicEntry = /(?:^|\/)src\/index(?:\.ts)?$/u.test(normalized);
    if (publicEntry) {
      if (syntax !== 'static' || entries.length === 0) {
        pluginImportProblems.push(`${file} 插件入口测试仅允许显式命名导入`);
      }
      for (const entry of entries) {
        const imported = entry.importName as { readonly kind?: unknown; readonly name?: unknown };
        if (!entry.isType && imported.kind !== 'Name') {
          pluginImportProblems.push(`${file} 插件入口测试仅允许显式命名导入`);
        }
        if (
          !entry.isType &&
          imported.kind === 'Name' &&
          typeof imported.name === 'string' &&
          !new Set(['apply', 'name', 'inject', 'Config']).has(imported.name)
        ) {
          report(`${file} 插件入口测试不得调用公开 apply 以外的内部导出：${imported.name}`);
        }
      }
    }
    if (normalized.startsWith('.')) localImports.add(normalized);
  };
  walkAst(parsed.program, (node) => {
    if (node.type === 'ImportDeclaration') {
      const sourceNode = node.source as AstNode | undefined;
      if (typeof sourceNode?.value !== 'string') return;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      let entries: { readonly isType: boolean; readonly importName: unknown }[] = [];
      let allType = specifiers.length > 0;
      for (const item of specifiers) {
        const typeOnly = item.importKind === 'type' || node.importKind === 'type';
        allType = allType && typeOnly;
        let importName: unknown = { kind: item.type === 'ImportSpecifier' ? 'Name' : 'Namespace' };
        if (item.type === 'ImportSpecifier') {
          const imported = item.imported as AstNode | undefined;
          importName = { kind: 'Name', name: imported?.name ?? imported?.value };
        } else if (item.type === 'ImportDefaultSpecifier') importName = { kind: 'Name', name: 'default' };
        entries = [...entries, { isType: typeOnly, importName }];
      }
      processRequest(sourceNode.value, 'static', entries, node.importKind === 'type' || allType);
      return;
    }
    if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source !== null) {
      const sourceNode = node.source as AstNode;
      if (typeof sourceNode.value === 'string') {
        const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
        let allType = specifiers.length > 0;
        for (const item of specifiers) allType = allType && item.exportKind === 'type';
        processRequest(sourceNode.value, 're-export', [], node.exportKind === 'type' || allType);
      }
      return;
    }
    if (node.type === 'ImportExpression') {
      const request = node.source as AstNode | undefined;
      if (typeof request?.value === 'string') processRequest(request.value, 'dynamic');
      else report(`${file} 动态导入必须使用可静态审计的字符串路径`);
      return;
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode | undefined;
      if (callee?.type !== 'Identifier' || callee.name !== 'require') return;
      const argumentsList = Array.isArray(node.arguments) ? node.arguments : [];
      const argument = argumentsList[0] as AstNode | undefined;
      if (typeof argument?.value === 'string') processRequest(argument.value, 'require');
      else report(`${file} require 必须使用可静态审计的字符串路径`);
    }
  });
  return { problems: [...problems, ...pluginImportProblems], localImports: [...localImports] };
}

function unitTestFrameworkProblems(file: string, source: string): string[] {
  const parsed = parseSync(file, source);
  const requests = new Set<string>();
  walkAst(parsed.program, (node) => {
    if (node.type === 'ImportDeclaration') {
      const sourceNode = node.source as AstNode | undefined;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      const runtime = node.importKind !== 'type' && (specifiers.length === 0 || specifiers.some((item) => item.importKind !== 'type'));
      if (runtime && typeof sourceNode?.value === 'string') requests.add(sourceNode.value);
      return;
    }
    if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source !== null) {
      const sourceNode = node.source as AstNode | undefined;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      const runtime =
        node.exportKind !== 'type' &&
        (node.type === 'ExportAllDeclaration' || specifiers.length === 0 || specifiers.some((item) => item.exportKind !== 'type'));
      if (runtime && typeof sourceNode?.value === 'string') requests.add(sourceNode.value);
      return;
    }
    if (node.type === 'ImportExpression') {
      const request = node.source as AstNode | undefined;
      if (typeof request?.value === 'string') requests.add(request.value);
      return;
    }
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as AstNode | undefined;
    if (callee?.type !== 'Identifier' || callee.name !== 'require') return;
    const argument = (Array.isArray(node.arguments) ? node.arguments : [])[0] as AstNode | undefined;
    if (typeof argument?.value === 'string') requests.add(argument.value);
  });
  return [...requests]
    .filter((specifier) => /^(?:node:test(?:\/reporters)?|vitest|jest|@jest\/globals|mocha)$/u.test(specifier))
    .map((specifier) => `${file} 测试必须由项目 E2E 入口执行：${specifier}`);
}

function testEntryPatterns(root: string, files: readonly string[], problems: string[]): RegExp[] {
  const configPath = 'e2e.config.ts';
  if (!files.includes(configPath)) {
    problems.push('缺少 e2e.config.ts，无法确定实际 E2E 入口');
    return [];
  }
  const parsed = parseSync(configPath, readFileSync(join(root, configPath), 'utf8'));
  for (const error of parsed.errors) problems.push(`${configPath} 语法错误：${error.message}`);
  let exported: AstNode | undefined;
  walkAst(parsed.program, (node) => {
    if (node.type === 'ExportDefaultDeclaration') exported = node;
  });
  let expression = exported?.declaration as AstNode | undefined;
  while (
    expression &&
    ['TSSatisfiesExpression', 'TSAsExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(expression.type ?? '')
  ) {
    expression = expression.expression as AstNode | undefined;
  }
  const properties =
    expression?.type === 'ObjectExpression' && Array.isArray(expression.properties) ? (expression.properties as AstNode[]) : [];
  let testsValue: AstNode | undefined;
  let declarationCount = 0;
  for (const property of properties) {
    const key = property.key as AstNode | undefined;
    if (!property.computed && (key?.name === 'tests' || key?.value === 'tests')) {
      testsValue = property.value as AstNode | undefined;
      declarationCount += 1;
    }
  }
  if (declarationCount !== 1) {
    problems.push('e2e.config.ts 必须定义唯一的静态 tests 入口');
    return [];
  }
  const values =
    testsValue?.type === 'ArrayExpression' && Array.isArray(testsValue.elements) ? (testsValue.elements as AstNode[]) : [testsValue];
  let patterns: string[] = [];
  for (const entry of values) {
    if (entry?.type !== 'Literal' || typeof entry.value !== 'string') {
      problems.push('e2e.config.ts 的 tests 入口必须由静态字符串组成');
      return [];
    }
    const pattern = entry.value.replaceAll('\\', '/').replace(/^\.\//u, '');
    if (pattern.startsWith('/') || pattern.split('/').includes('..')) {
      problems.push('e2e.config.ts 的 tests 入口不得越过仓库根目录：' + pattern);
      return [];
    }
    patterns = [...patterns, pattern];
  }
  let expressions: RegExp[] = [];
  for (const pattern of patterns) {
    let expression = '^';
    for (let index = 0; index < pattern.length; index += 1) {
      const character = pattern[index];
      if (character === '*' && pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          expression += '(?:.*/)?';
          index += 1;
        } else expression += '.*';
      } else if (character === '*') expression += '[^/]*';
      else if (character === '?') expression += '[^/]';
      else expression += character && '\\^$+?.()|{}[]'.includes(character) ? '\\' + character : (character ?? '');
    }
    expressions = [...expressions, new RegExp(expression + '$', 'u')];
  }
  let matched = false;
  for (const file of files) {
    for (const pattern of expressions) matched = matched || pattern.test(file);
  }
  if (!matched) problems.push('e2e.config.ts 的 tests 入口未匹配任何文件');
  return expressions;
}

function resolveTestImport(root: string, importingFile: string, specifier: string, knownFiles: ReadonlySet<string>): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const target = resolve(root, dirname(importingFile), specifier);
  const rel = relative(root, target).replaceAll('\\', '/');
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('/')) return undefined;
  for (const extension of ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']) {
    const candidate = rel + extension;
    if (knownFiles.has(candidate)) return candidate;
  }
  for (const extension of ['index.ts', 'index.tsx', 'index.mts', 'index.cts', 'index.js', 'index.mjs', 'index.cjs']) {
    const candidate = rel + '/' + extension;
    if (knownFiles.has(candidate)) return candidate;
  }
  return undefined;
}

function testBoundaryProblems(root: string, files: readonly string[]): string[] {
  let problems: string[] = [];
  for (const file of files) {
    if (/^tests\/.*\.[cm]?[jt]sx?$/u.test(file)) {
      problems.push(...unitTestFrameworkProblems(file, readFileSync(join(root, file), 'utf8')));
    }
  }
  const patterns = testEntryPatterns(root, files, problems);
  const knownFiles = new Set(files);
  let pending = files.filter((file) => patterns.some((pattern) => pattern.test(file)));
  const visited = new Set<string>();
  while (pending.length > 0) {
    const file = pending[pending.length - 1];
    pending = pending.slice(0, -1);
    if (!file || visited.has(file)) continue;
    visited.add(file);
    const result = testModuleBoundary(file, readFileSync(join(root, file), 'utf8'));
    problems = [...problems, ...result.problems];
    for (const specifier of result.localImports) {
      const target = resolveTestImport(root, file, specifier, knownFiles);
      if (target === undefined) {
        if (specifier.includes('/src/index')) continue;
        problems = [...problems, `${file} 无法解析本地测试依赖：${specifier}`];
        continue;
      }
      if (!target.startsWith('src/') && !target.startsWith('scripts/')) pending = [...pending, target];
    }
  }
  return [...new Set(problems)];
}

export function standardsProblems(root: string = ROOT): string[] {
  const problems: string[] = [];
  let trackedPaths: string[] = [];
  try {
    trackedPaths = execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
      .map((file) => file.replaceAll('\\', '/'));
  } catch (error) {
    problems.push(`无法读取 Git 跟踪路径：${error instanceof Error ? error.message : String(error)}`);
    return problems.sort();
  }
  trackedPaths = [...new Set(trackedPaths)];
  let sourcePaths: string[] = [];
  try {
    sourcePaths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean)
      .map((file) => file.replaceAll('\\', '/'));
  } catch (error) {
    problems.push(`无法读取 Git 源码路径：${error instanceof Error ? error.message : String(error)}`);
    return problems.sort();
  }
  const files = [...new Set(sourcePaths)].filter((file) => !file.split('/').includes('.git') && existsSync(join(root, file)));
  for (const file of trackedPaths) {
    const rootEntry = file.split('/')[0] ?? '';
    if (!ALLOWED_ROOT_ENTRIES.has(rootEntry)) problems.push(`仓库白名单外根目录或文件：${rootEntry}`);
    if (!isAllowedRepoFile(file)) problems.push(`仓库白名单外文件：${file}`);
  }
  for (const name of FORBIDDEN_TOP_LEVEL) {
    if (trackedPaths.some((file) => file === name || file.startsWith(name + '/'))) {
      problems.push(`仓库白名单外目录或文件仍存在：${name}`);
    }
  }
  for (const file of files) {
    if (
      !/\.(?:[cm]?[jt]sx?|css|html|sh|ps1|py|k|ya?ml|toml|json)$/iu.test(file) ||
      ['pnpm-lock.yaml', 'tests/web-corpus.json'].includes(file)
    )
      continue;
    const text = readFileSync(join(root, file), 'utf8');
    const lines = text.split(/\r\n?|\n/u).length - Number(/(?:\r|\n)$/u.test(text) || !text);
    if (lines > MAX_FILE_LINES) problems.push(file + ' 超过 ' + MAX_FILE_LINES + ' 行上限，实际 ' + lines + ' 行');
  }
  for (const file of files.filter((item) => item.startsWith('src/') && item.endsWith('.ts') && existsSync(join(root, item)))) {
    problems.push(...sourceBoundaryProblems(file, readFileSync(join(root, file), 'utf8')));
  }
  problems.push(...testBoundaryProblems(root, files));
  if (!existsSync(join(root, '.github/workflows'))) problems.push('缺少 .github/workflows');
  return [...new Set(problems)].sort();
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = standardsProblems(ROOT);
  if (problems.length > 0) {
    console.error(`check-standards failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('check-standards: passed');
  }
}
