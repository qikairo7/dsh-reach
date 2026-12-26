import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']);
const YAML_EXTENSIONS = new Set(['.yaml', '.yml']);
const SCAN_DIRS = ['src', 'scripts', 'config', 'tests', '.github/workflows', '.github/ISSUE_TEMPLATE'];

export function scriptCommentProblems(file: string, source: string): string[] {
  const result = parseSync(file, source);
  if (result.errors.length > 0) return result.errors.map((item) => item.message);
  return result.comments.map((comment) => {
    const before = source.slice(0, comment.start);
    const line = before.split(/\r?\n/u).length;
    return `${file}:${line} 含注释，违反 0 注释约定（注释豁免只走集中配置）`;
  });
}

export function yamlCommentProblems(file: string, source: string): string[] {
  const problems: string[] = [];
  const lines = source.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trimStart().startsWith('#!')) continue;
    let single = false;
    let double = false;
    for (let cursor = 0; cursor < line.length; cursor += 1) {
      const ch = line[cursor];
      if (ch === "'" && !double && line[cursor - 1] !== '\\') single = !single;
      else if (ch === '"' && !single && line[cursor - 1] !== '\\') double = !double;
      else if (ch === '#' && !single && !double && (cursor === 0 || /\s/u.test(line[cursor - 1] ?? ''))) {
        problems.push(`${file}:${index + 1} YAML 含注释，违反 0 注释约定`);
        break;
      }
    }
  }
  return problems;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

export function collectCommentProblems(root: string): string[] {
  const problems: string[] = [];
  const files = [join(root, 'e2e.config.ts'), join(root, 'pnpm-workspace.yaml')];
  for (const dir of SCAN_DIRS) {
    const path = join(root, dir);
    if (existsSync(path)) walk(path, files);
  }
  for (const file of files.sort()) {
    const rel = relative(root, file).replaceAll('\\', '/');
    const extension = extname(file);
    if (YAML_EXTENSIONS.has(extension)) problems.push(...yamlCommentProblems(rel, readFileSync(file, 'utf8')));
    if (TS_EXTENSIONS.has(extension)) problems.push(...scriptCommentProblems(rel, readFileSync(file, 'utf8')));
  }
  return problems;
}

export function checkNoComments(root = ROOT): void {
  const problems = collectCommentProblems(root);
  if (problems.length > 0) {
    throw new Error(`0 注释检查失败（${problems.length} 处）：\n${problems.slice(0, 30).join('\n')}`);
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    checkNoComments(ROOT);
    console.log('check-no-comments: passed (0 comments)');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
