import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED_VERSION = '3.10.3';
const USAGE = 'Usage: node scripts/format-check.ts [prettier arguments]';
const READ_ONLY_VALUE_OPTIONS = new Set([
  '--ignore-path',
  '--no-editorconfig',
  '--end-of-line',
  '--print-width',
  '--tab-width',
  '--use-tabs',
  '--semi',
  '--single-quote',
  '--quote-props',
  '--trailing-comma',
  '--bracket-spacing',
  '--bracket-same-line',
  '--jsx-single-quote',
  '--arrow-parens',
  '--prose-wrap',
  '--html-whitespace-sensitivity',
  '--embedded-language-formatting',
  '--parser',
  '--filepath',
]);
const VALUE_ONLY_OPTIONS = new Set([
  '--ignore-path',
  '--end-of-line',
  '--print-width',
  '--tab-width',
  '--embedded-language-formatting',
  '--parser',
  '--filepath',
]);
const FORBIDDEN_OPTIONS = [
  '--write',
  '--no-cache',
  '--cache-strategy',
  '--cache-location',
  '--find-config-path',
  '--file-info',
  '--support-info',
  '--version',
  '-v',
];
const VALUE_OPTIONS = new Set([...VALUE_ONLY_OPTIONS, '--plugin', '--config']);
const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function classifyArguments(args: string[]): { forbidden: string[]; needsUncachedCheck: boolean } {
  const forbidden: string[] = [];
  let needsUncachedCheck = false;
  let expectsValue = false;
  for (const arg of args) {
    if (expectsValue) {
      expectsValue = false;
      if (!arg.startsWith('-') || /^-\d/u.test(arg)) continue;
    }
    if (arg.startsWith('-') && !arg.startsWith('--')) {
      if (arg.includes('w') || arg.includes('v')) forbidden.push(arg);
      continue;
    }
    const [name] = arg.startsWith('--') ? arg.split('=', 1) : [arg];
    if (name === '--') break;
    if (name === '--plugin' || name === '--config' || name === '--config-precedence' || name === '--no-config') {
      needsUncachedCheck = true;
      if (name === '--plugin' || name === '--config') {
        forbidden.push(arg);
        expectsValue = !arg.includes('=');
      }
      continue;
    }
    if (name === '--ignore-path') needsUncachedCheck = true;
    if (name !== undefined && FORBIDDEN_OPTIONS.includes(name)) forbidden.push(arg);
    else if (name !== undefined && arg.startsWith('--') && !READ_ONLY_VALUE_OPTIONS.has(name)) forbidden.push(arg);
    if (name !== undefined && VALUE_OPTIONS.has(name) && !arg.includes('=')) expectsValue = true;
  }
  return { forbidden, needsUncachedCheck };
}

function ignoredDirectories(root: string): string[] {
  let source = '';
  try {
    source = readFileSync(join(root, '.prettierignore'), 'utf8');
  } catch {
    return [];
  }
  const patterns = new Set<string>();
  for (const raw of source.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line.endsWith('/') || line.startsWith('#') || line.startsWith('!')) continue;
    const directory = line.replace(/^\/+|\/+$/gu, '');
    if (directory !== '' && !/[*?[\]{}]/u.test(directory)) patterns.add(directory + '/**');
  }
  return [...patterns];
}

function hasNestedConfiguration(root: string): boolean {
  const patterns = ['**/.prettierrc', '**/.prettierrc.*', '**/prettier.config.*', '**/package.json'];
  const files = globSync(patterns, {
    cwd: root,
    exclude: ['**/node_modules/**', '**/.git/**', 'dist/**', '.e2e/**', ...ignoredDirectories(root)],
  });
  return files.some((file) => resolve(root, file) !== join(root, 'package.json'));
}

function hasRootPlugins(manifest: unknown, config: unknown): boolean {
  const manifestPlugins = (manifest as { plugins?: unknown } | undefined)?.plugins;
  const configPlugins = (config as { plugins?: unknown } | undefined)?.plugins;
  const overrides = (config as { overrides?: Array<{ options?: { plugins?: unknown } }> } | undefined)?.overrides ?? [];
  if (manifestPlugins !== undefined || configPlugins !== undefined) return true;
  return overrides.some((override) => override.options?.plugins !== undefined);
}

export async function formatCheck(args: string[]): Promise<void> {
  if (args.length === 0) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  if (args.some((arg) => arg === '--help' || arg === '-h')) {
    console.log(USAGE);
    return;
  }
  const { forbidden, needsUncachedCheck: requiresUncachedCheck } = classifyArguments(args);
  if (forbidden.length > 0) throw new Error('format-check owns cache and read-only options: ' + forbidden.join(' '));
  let needsUncachedCheck = requiresUncachedCheck;
  const packageManifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    devDependencies?: { prettier?: string };
    prettier?: { plugins?: unknown[] };
  };
  if (packageManifest.devDependencies?.prettier !== EXPECTED_VERSION) throw new Error('Expected Prettier ' + EXPECTED_VERSION);
  const prettierPath = require.resolve('prettier/bin/prettier.cjs');
  const installed = JSON.parse(readFileSync(require.resolve('prettier/package.json'), 'utf8')) as { version: string };
  if (installed.version !== EXPECTED_VERSION) throw new Error('Expected Prettier ' + EXPECTED_VERSION + ', found ' + installed.version);
  const lockSource = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
  const lock = lockSource.match(/(?:^|\n)\s{2}prettier@([^:\s]+):/u)?.[1];
  if (lock !== EXPECTED_VERSION)
    throw new Error('Expected Prettier ' + EXPECTED_VERSION + ' in pnpm-lock.yaml, found ' + (lock ?? 'nothing'));
  const prettier = await import('prettier');
  const config = await prettier.resolveConfig(join(ROOT, 'package.json'));
  if (hasNestedConfiguration(ROOT)) needsUncachedCheck = true;
  if (hasRootPlugins(packageManifest.prettier ?? {}, config ?? {})) needsUncachedCheck = true;
  const cacheDirectory = join(ROOT, 'node_modules', '.cache', 'prettier');
  const cache = join(cacheDirectory, '.prettier-cache');
  mkdirSync(cacheDirectory, { recursive: true });
  if (needsUncachedCheck) rmSync(cache, { force: true });
  const experimental = Boolean(process.env.PRETTIER_EXPERIMENTAL_CLI) || args.includes('--experimental-cli');
  const cacheArgs = needsUncachedCheck
    ? []
    : ['--cache', ...(experimental ? [] : ['--cache-strategy', 'content']), '--cache-location', cache];
  const result = spawnSync(process.execPath, [prettierPath, ...args, '--check', ...cacheArgs], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    timeout: 300_000,
  });
  if (result.error) throw result.error;
  const status = result.status ?? 1;
  if (status !== 0) process.exitCode = status;
  if (status === 0)
    console.log(
      needsUncachedCheck
        ? 'format-check: Prettier ' + installed.version + ' cache disabled for unsummarized plugin inputs'
        : 'format-check: Prettier ' + installed.version + ' content cache ' + cache,
    );
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await formatCheck(process.argv.slice(2));
