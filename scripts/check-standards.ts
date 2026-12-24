#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export const ALLOWED_WORKFLOWS: ReadonlySet<string> = new Set(['check.yml', 'e2e-agent.yml', 'publish.yml', 'green-zone.yml']);

const FORBIDDEN_TOP_LEVEL = new Set([
  'docs',
  'references',
  'proofs',
  'patches',
  'lean-toolchain',
  'CONTRIBUTING.md',
  'README.en.md',
  'e2e',
  'pr-artifacts',
]);

const FORBIDDEN_PATH_PREFIXES = ['scripts/pr-artifacts/', 'scripts/helpers/', 'e2e/', 'docs/', 'references/', 'proofs/', 'patches/'];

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
const SRC_IMPORT_EXCEPTIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({});

export function isAllowedRepoFile(path: string): boolean {
  const p = path.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (p === '' || p.startsWith('../') || p.startsWith('/')) return false;
  const top = p.split('/')[0] ?? '';
  if (FORBIDDEN_TOP_LEVEL.has(top)) return false;
  if (FORBIDDEN_PATHS.has(p)) return false;
  if (FORBIDDEN_PATH_PREFIXES.some((prefix) => p.startsWith(prefix))) return false;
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
    if (DANGEROUS_IMPORTS.has(spec) && !(SRC_IMPORT_EXCEPTIONS[file] ?? []).includes(spec)) {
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
  void basename;
  void extname;
  return [...new Set(problems)].sort();
}

export function repositoryReadmeVersionProblems(root: string = ROOT): string[] {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const match = readme.match(/当前版本[:：]\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/u) ?? readme.match(/v(\d+\.\d+\.\d+)/u);
  if (typeof manifest.version !== 'string') return ['package.json 缺少 version'];
  if (match === null) return ['README.md 未声明当前版本'];
  return match[1] === manifest.version ? [] : [`README.md 声明版本 ${match[1]} 与 package.json ${manifest.version} 不一致`];
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = [...standardsProblems(ROOT), ...repositoryReadmeVersionProblems(ROOT)];
  if (problems.length > 0) {
    console.error(`check-standards failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('check-standards: passed');
  }
}
