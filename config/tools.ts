import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUILD_DIR = resolve(ROOT, 'tmp/tools-build');
const COMPILED = process.env.CI === 'true' || process.env.CI === '1';
const INSTALL_ROOTS = ['scripts', 'e2e', 'src'];
const INSTALL_FILES = ['config/build-pr-artifacts.js'];

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function displayPath(path: string): string {
  return relative(ROOT, path).replaceAll('\\', '/');
}

function assertSafePath(base: string, target: string): void {
  const rel = relative(base, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`path escapes scope: ${displayPath(target)}`);
  }
  let current = base;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const stat = lstatOrNull(current);
    if (stat === null) return;
    if (stat.isSymbolicLink()) throw new Error(`refusing symlink: ${displayPath(current)}`);
  }
}

function walk(dir: string): string[] {
  const stat = lstatOrNull(dir);
  if (stat === null) return [];
  if (stat.isSymbolicLink()) throw new Error(`refusing symlink: ${displayPath(dir)}`);
  if (!stat.isDirectory()) throw new Error(`refusing non-directory: ${displayPath(dir)}`);
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    const child = lstatSync(full);
    if (child.isSymbolicLink()) throw new Error(`refusing symlink: ${displayPath(full)}`);
    if (child.isDirectory()) return walk(full);
    if (child.isFile()) return [full];
    throw new Error(`refusing non-regular file: ${displayPath(full)}`);
  });
}

function isInstalledPath(file: string): boolean {
  if (file.startsWith('/') || file.includes('\\') || file.includes('\0')) return false;
  const parts = file.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes(':'))) return false;
  return INSTALL_ROOTS.some((root) => parts[0] === root && file.endsWith('.js')) || INSTALL_FILES.includes(file);
}

function installedEntries(requireComplete: boolean): string[] {
  assertSafePath(ROOT, BUILD_DIR);
  const entries = walk(BUILD_DIR)
    .map((file) => relative(BUILD_DIR, file).replaceAll('\\', '/'))
    .filter(isInstalledPath)
    .sort();
  if (requireComplete) {
    for (const file of INSTALL_FILES) {
      if (!entries.includes(file)) throw new Error(`compiled tool missing: ${file}`);
    }
  }
  return entries;
}

function clean(): void {
  const entries = installedEntries(false);
  const removals: string[] = [];
  for (const file of entries) {
    const source = join(BUILD_DIR, file);
    const target = join(ROOT, file);
    assertSafePath(BUILD_DIR, source);
    assertSafePath(ROOT, target);
    const stat = lstatOrNull(target);
    if (stat === null) continue;
    if (!stat.isFile()) throw new Error(`refusing to remove non-regular file: ${file}`);
    if (!readFileSync(target).equals(readFileSync(source))) throw new Error(`refusing to remove modified file: ${file}`);
    removals.push(target);
  }
  for (const target of removals) rmSync(target, { force: true });
  rmSync(BUILD_DIR, { recursive: true, force: true });
}

function install(): void {
  const entries = installedEntries(true);
  const writes: Array<{ target: string; generated: Buffer }> = [];
  for (const file of entries) {
    const source = join(BUILD_DIR, file);
    const target = join(ROOT, file);
    assertSafePath(BUILD_DIR, source);
    assertSafePath(ROOT, target);
    const generated = readFileSync(source);
    const stat = lstatOrNull(target);
    if (stat === null) {
      writes.push({ target, generated });
      continue;
    }
    if (!stat.isFile()) throw new Error(`refusing to overwrite non-regular file: ${file}`);
    if (!readFileSync(target).equals(generated)) throw new Error(`refusing to overwrite existing file: ${file}`);
  }
  for (const { target, generated } of writes) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, generated);
  }
}

function run(args: string[]): void {
  const [entry, ...rest] = args;
  if (entry === undefined) {
    console.error('usage: node config/tools.ts run <entry> [args...]');
    process.exit(2);
  }
  const file = resolve(ROOT, `${entry}${COMPILED ? '.js' : '.ts'}`);
  if (!existsSync(file)) {
    console.error(`tool missing: ${file}${COMPILED ? '; run pnpm build:tools first' : ''}`);
    process.exit(1);
  }
  const nodeArgs = COMPILED ? [file, ...rest] : ['--import', import.meta.resolve('tsx'), file, ...rest];
  const result = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit', windowsHide: true });
  if (result.error !== undefined) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const [command, ...args] = process.argv.slice(2);
if (command === 'clean') clean();
else if (command === 'install') install();
else if (command === 'run') run(args);
else {
  console.error('usage: node config/tools.ts <clean|install|run> [args...]');
  process.exit(2);
}
