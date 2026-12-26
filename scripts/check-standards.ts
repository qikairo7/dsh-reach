#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export const ALLOWED_WORKFLOWS: ReadonlySet<string> = new Set([
  'check.yml',
  'e2e-agent.yml',
  'publish.yml',
  'green-zone.yml',
  'eval-llm.yml',
  'pr-review.yml',
  'wiki.yml',
  'windows-process-e2e.yml',
]);

const FORBIDDEN_TOP_LEVEL = new Set(['references', 'proofs', 'patches', 'lean-toolchain', 'e2e', 'pr-artifacts']);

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

const DANGEROUS_IMPORTS = new Set(['node:child_process', 'child_process']);

export function isAllowedRepoFile(path: string): boolean {
  const p = path.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (p === '' || p.startsWith('../') || p.startsWith('/')) return false;
  const top = p.split('/')[0] ?? '';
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
  for (const st of parsed.module.staticImports) {
    const spec = st.moduleRequest.value;
    if (DANGEROUS_IMPORTS.has(spec)) {
      problems.push(`${file} 运行时源码禁止直接引入 ${spec}`);
    }
    if (spec.startsWith('.')) {
      const normalized = spec.replace(/^\.\//u, '');
      if (
        normalized.startsWith('scripts/') ||
        normalized.startsWith('../scripts/') ||
        normalized.startsWith('tests/') ||
        normalized.startsWith('../tests/') ||
        normalized.includes('/tests/')
      ) {
        problems.push(`${file} 运行时代码不得依赖测试或门禁脚本：${spec}`);
      }
    }
  }
  walkAst(parsed.program, (node) => {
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

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

export function standardsProblems(root: string = ROOT): string[] {
  const problems: string[] = [];
  const files = walkFiles(root).map((file) => relative(root, file).replaceAll('\\', '/'));
  for (const file of files) {
    if (file === 'pnpm-lock.yaml' || file.startsWith('.git/')) continue;
    if (!isAllowedRepoFile(file)) problems.push(`仓库白名单外文件：${file}`);
  }
  for (const name of FORBIDDEN_TOP_LEVEL) {
    if (existsSync(join(root, name))) problems.push(`仓库白名单外目录或文件仍存在：${name}`);
  }
  for (const file of files.filter((item) => item.startsWith('src/') && item.endsWith('.ts'))) {
    problems.push(...sourceBoundaryProblems(file, readFileSync(join(root, file), 'utf8')));
  }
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
