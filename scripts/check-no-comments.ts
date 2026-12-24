import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']);
const SCAN_DIRS = ['src', 'scripts', 'config', 'tests'];
const ROOT_FILES = ['e2e.config.ts', 'tsconfig.json', 'tsconfig.client.json', 'tsconfig.tests.json'];
const YAML_FILES = ['config/cordis.patch.yml'];

export function scriptCommentProblems(file: string, source: string): string[] {
  const result = parseSync(file, source);
  if (result.errors.length > 0) return result.errors.map((item) => item.message);
  return result.comments
    .filter((_) => !false)
    .map((comment) => {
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
  const files: string[] = [];
  for (const dir of SCAN_DIRS) {
    try {
      files.push(...walk(join(root, dir)).filter((file) => TS_EXTENSIONS.has(extname(file))));
    } catch {}
  }
  for (const name of ROOT_FILES) {
    if (extname(name) && TS_EXTENSIONS.has(extname(name))) files.push(join(root, name));
  }
  for (const file of files.sort()) {
    const rel = relative(root, file).replaceAll('\\', '/');
    problems.push(...scriptCommentProblems(rel, readFileSync(file, 'utf8')));
  }
  for (const dir of ['.github/workflows', '.github/ISSUE_TEMPLATE']) {
    try {
      for (const name of readdirSync(join(root, dir))) {
        if (name.endsWith('.yml') || name.endsWith('.yaml')) {
          const file = join(root, dir, name);
          problems.push(...yamlCommentProblems(relative(root, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')));
        }
      }
    } catch {}
  }
  for (const name of YAML_FILES) {
    problems.push(...yamlCommentProblems(name, readFileSync(join(root, name), 'utf8')));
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
