import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { R0_GENERATED_PATHS, isSha } from './auto-merge-policy.ts';

export interface GeneratedProof {
  readonly expected: Readonly<Record<string, string>>;
  readonly observed: Readonly<Record<string, string>>;
  readonly expected_modes: Readonly<Record<string, string>>;
  readonly observed_modes: Readonly<Record<string, string>>;
}

interface CommandResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}

type RunCommand = (command: string, args: readonly string[], timeout: number) => Promise<CommandResult>;
type ReadApi = (args: readonly ['api', ...string[]]) => Promise<unknown>;

const GENERATOR_BY_PATH: Readonly<Record<string, string>> = {
  'docs/configuration.en.md': 'scripts/config-reference.ts',
  'docs/configuration.md': 'scripts/config-reference.ts',
  'docs/dependencies.md': 'scripts/dependency-reference.ts',
};
const MAX_TREE_ENTRIES = 100_000;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function localMode(path: string): string | null {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return '120000';
  if (!stat.isFile()) return null;
  return (stat.mode & 0o111) === 0 ? '100644' : '100755';
}

async function readHeadTree(
  repository: string,
  head: string,
  readApi: ReadApi,
): Promise<ReadonlyMap<string, { readonly mode: string; readonly type: string }> | null> {
  try {
    const tree = await readApi(['api', '--method', 'GET', '-F', 'recursive=1', `repos/${repository}/git/trees/${head}`]);
    if (!isObject(tree) || tree.sha !== head || tree.truncated !== false || !Array.isArray(tree.tree)) return null;
    if (tree.tree.length > MAX_TREE_ENTRIES) return null;
    const entries = new Map<string, { readonly mode: string; readonly type: string }>();
    for (const raw of tree.tree) {
      if (!isObject(raw) || typeof raw.path !== 'string' || raw.path === '' || typeof raw.mode !== 'string') return null;
      if (typeof raw.type !== 'string' || !isSha(raw.sha) || entries.has(raw.path)) return null;
      entries.set(raw.path, { mode: raw.mode, type: raw.type });
    }
    return entries;
  } catch {
    return null;
  }
}

export async function proveGenerated(options: {
  readonly repo: string;
  readonly trustedHead: string;
  readonly repository: string;
  readonly head: string;
  readonly files: readonly string[];
  readonly readApi: ReadApi;
  readonly run: RunCommand;
  readonly timeout: number;
}): Promise<GeneratedProof | null> {
  if (
    !isSha(options.trustedHead) ||
    !isSha(options.head) ||
    options.files.length === 0 ||
    options.files.some((path) => !(R0_GENERATED_PATHS as readonly string[]).includes(path) || GENERATOR_BY_PATH[path] === undefined)
  )
    return null;
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-r0-'));
  const baseline = join(root, 'baseline');
  const archive = join(root, 'trusted.tar');
  const deps = join(baseline, 'node_modules');
  mkdirSync(baseline);
  const previous = process.cwd();
  let linked = false;
  let moved = false;
  let result: GeneratedProof | null = null;
  try {
    const archived = await options.run(
      'git',
      ['-C', resolve(options.repo), 'archive', '--format=tar', `--output=${archive}`, options.trustedHead],
      options.timeout,
    );
    if (!archived.ok) return null;
    const extracted = await options.run('tar', ['-xf', archive, '-C', baseline], options.timeout);
    if (!extracted.ok) return null;
    for (const path of R0_GENERATED_PATHS) {
      const target = join(baseline, path);
      if (existsSync(target) && !lstatSync(target).isFile()) return null;
    }
    const installed = resolve(options.repo, 'node_modules');
    if (existsSync(installed)) {
      symlinkSync(installed, deps, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    }
    process.chdir(baseline);
    moved = true;
    for (const script of new Set(Object.values(GENERATOR_BY_PATH))) {
      const output = await options.run(process.execPath, [join(baseline, script), '--write'], options.timeout);
      if (!output.ok) return null;
    }
    const expected: Record<string, string> = {};
    const expectedModes: Record<string, string> = {};
    for (const path of options.files) {
      const target = join(baseline, path);
      const mode = localMode(target);
      if (mode === null || mode === '120000') return null;
      expected[path] = readFileSync(target, 'utf8');
      expectedModes[path] = mode;
    }
    process.chdir(previous);
    moved = false;
    const tree = await readHeadTree(options.repository, options.head, options.readApi);
    if (tree === null) return null;
    const observed: Record<string, string> = {};
    const observedModes: Record<string, string> = {};
    for (const path of options.files) {
      const entry = tree.get(path);
      if (entry === undefined || entry.type !== 'blob') return null;
      const raw = await options.readApi([
        'api',
        '--method',
        'GET',
        '-f',
        `ref=${options.head}`,
        `repos/${options.repository}/contents/${path}`,
      ]);
      if (!isObject(raw) || raw.encoding !== 'base64' || typeof raw.content !== 'string') return null;
      const content = Buffer.from(raw.content.replace(/\s/gu, ''), 'base64').toString('utf8');
      observed[path] = content;
      observedModes[path] = entry.mode;
    }
    result = { expected, observed, expected_modes: expectedModes, observed_modes: observedModes };
  } catch {
    return null;
  } finally {
    if (moved) process.chdir(previous);
    let safeToRemove = true;
    if (linked) {
      try {
        unlinkSync(deps);
      } catch {
        result = null;
        safeToRemove = false;
      }
    }
    if (safeToRemove) {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
      } catch {
        result = null;
      }
    }
  }
  return result;
}
