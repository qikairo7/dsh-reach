#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';
import { instructionFileProblems, ruleDocumentProblems } from './rule-docs.ts';
import { importEqualsSource, requireCalls, sourceBoundaryProblems, walkAst, type AstNode } from './source-boundary.ts';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export const ALLOWED_WORKFLOWS: ReadonlySet<string> = new Set([
  'check.yml',
  'compatibility.yml',
  'e2e-agent.yml',
  'publish.yml',
  'auto-merge.yml',
  'release-explore.yml',
  'eval-llm.yml',
  'qa-security.yml',
  'wiki.yml',
  'pr-review.yml',
  'ocr-review.yml',
]);

const FORBIDDEN_TOP_LEVEL = new Set(['references', 'proofs', 'patches', 'lean-toolchain', 'e2e', 'pr-artifacts']);

const ALLOWED_ROOT_ENTRIES: ReadonlySet<string> = new Set([
  '.ael',
  '.editorconfig',
  '.gitattributes',
  '.github',
  '.githooks',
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
  if (top === '.githooks') return p === '.githooks/pre-commit';
  return true;
}

export { instructionFileProblems, ruleDocumentProblems };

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
  const isRequire = requireCalls(parsed.program);
  walkAst(parsed.program, (node) => {
    const alias = importEqualsSource(node);
    if (alias !== undefined) return processRequest(alias, 'require', [], node.importKind === 'type');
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
    if (isRequire(node)) {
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
  const isRequire = requireCalls(parsed.program);
  walkAst(parsed.program, (node) => {
    const alias = importEqualsSource(node);
    if (alias !== undefined && node.importKind !== 'type') requests.add(alias);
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
    if (!isRequire(node)) return;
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

const FORBIDDEN_BUREAUCRACY = [
  'scripts/green-zone.ts',
  'scripts/main-gate.ts',
  'green-zone.yml',
  'cloud-review.yml',
  'ocr-runtime.yml',
  'config/coverage.ts',
];

function bureaucracySourceProblems(root: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    if (!/^(?:src|scripts|tests|config)\//u.test(file) && !/^\.github\/workflows\//u.test(file)) continue;
    if (!/\.(?:ts|mjs|yml)$/u.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    if (file === 'scripts/check-standards.ts' || file === 'config/oxlint-contracts.mjs' || file === 'config/rule-manifest.ts') continue;
    for (const needle of FORBIDDEN_BUREAUCRACY) {
      if (text.includes(needle))
        problems.push(`${file} 引用了已废除的审批门禁或覆盖率门禁组件：${needle}；修法：删除该引用，由确定性 CI 检查承担门禁`);
    }
  }
  return problems;
}

export function standardsProblems(root: string = ROOT): string[] {
  const problems: string[] = [];
  let trackedPaths: string[];
  let sourcePaths: string[];
  const paths = (...extra: string[]) =>
    execFileSync('git', ['ls-files', '-z', '--cached', ...extra], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
      .map((file) => file.replaceAll('\\', '/'));
  try {
    trackedPaths = [...new Set(paths())];
    sourcePaths = [...trackedPaths, ...paths('--others', '--exclude-standard')];
  } catch (error) {
    problems.push(`无法读取 Git 源码路径：${error instanceof Error ? error.message : String(error)}`);
    return problems.sort();
  }
  const files = [...new Set(sourcePaths)].filter((file) => !file.split('/').includes('.git') && existsSync(join(root, file)));
  if (trackedPaths.includes('REVIEW.md')) problems.push('REVIEW.md 已废弃，请删除该文件');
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
    problems.push(...instructionFileProblems(file));
  }
  for (const file of files.filter((item) => /\.md$/iu.test(item))) {
    problems.push(...ruleDocumentProblems(file, readFileSync(join(root, file), 'utf8')));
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
  for (const file of files.filter((item) => item.startsWith('src/') && /\.[cm]?[jt]sx?$/iu.test(item))) {
    problems.push(...sourceBoundaryProblems(file, readFileSync(join(root, file), 'utf8')));
  }
  problems.push(...testBoundaryProblems(root, files));
  problems.push(...bureaucracySourceProblems(root, files));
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
