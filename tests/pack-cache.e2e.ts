import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const script = fileURLToPath(new URL('../scripts/pack-cache.ts', import.meta.url));
const fixtureRoot = resolve(root, '.e2e', 'pack-cache-test');
const workspace = join(fixtureRoot, 'workspace');
const cacheDir = join(fixtureRoot, 'cache');
const packDir = join(fixtureRoot, 'packages');
const logDir = join(fixtureRoot, 'logs');
const buildScript =
  "import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';\nappendFileSync('.build-count', 'build\\n');\nmkdirSync('dist', { recursive: true });\nwriteFileSync('dist/index.js', readFileSync('src/input.txt'));\n";
const nestedBuildScript =
  "import { readFileSync, writeFileSync } from 'node:fs';\nwriteFileSync('dist/index.js', readFileSync('src/dist/input.txt') + readFileSync('scripts/.e2e/input.txt'));\n";
const concurrentBuildScript =
  "import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';\n" +
  'let active = false;\n' +
  "try { mkdirSync('.prepack-active'); active = true; } catch (error) { if (error && error.code === 'EEXIST') appendFileSync('.prepack-overlap', 'overlap\\n'); else throw error; }\n" +
  'try {\n' +
  '  const deadline = Date.now() + 30000;\n' +
  "  while (!existsSync('.prepack-release')) {\n" +
  "    if (Date.now() > deadline) throw new Error('prepack release timeout');\n" +
  '    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);\n' +
  '  }\n' +
  "  mkdirSync('dist', { recursive: true });\n" +
  "  writeFileSync('dist/index.js', readFileSync('src/input.txt'));\n" +
  "  appendFileSync('.build-count', 'build\\n');\n" +
  '} finally {\n' +
  "  if (active) rmSync('.prepack-active', { recursive: true, force: true });\n" +
  '}\n';
const CLI_TIMEOUT_MS = 60_000;

type Result = { tarball: string; buildMs: number; packName: string; logPath: string; cacheHit: boolean };
type Inspection = { key: string; files: string[] };

function testEnvironment(): NodeJS.ProcessEnv {
  const home = join(fixtureRoot, 'home');
  const corepackHome =
    process.env.COREPACK_HOME ??
    join(
      process.env.XDG_CACHE_HOME ?? process.env.LOCALAPPDATA ?? join(homedir(), process.platform === 'win32' ? 'AppData/Local' : '.cache'),
      'node',
      'corepack',
    );
  const env: NodeJS.ProcessEnv = {
    PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
    HOME: home,
    USER: 'pack-cache-fixture',
    USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'),
    LOCALAPPDATA: join(home, 'AppData/Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_STATE_HOME: join(home, '.local/state'),
    TEMP: join(home, 'tmp'),
    TMP: join(home, 'tmp'),
    COREPACK_HOME: corepackHome,
    COREPACK_ENABLE_NETWORK: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
    npm_config_userconfig: join(home, '.npmrc'),
    DSH_TELEMETRY_DISABLED: '1',
  };
  for (const key of [
    'SystemRoot',
    'SystemDrive',
    'ComSpec',
    'PATHEXT',
    'OS',
    'windir',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'PROCESSOR_IDENTIFIER',
    'PROCESSOR_LEVEL',
    'PROCESSOR_REVISION',
  ]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function run(args: string[], timeoutMs = CLI_TIMEOUT_MS + 15_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((settle, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: root,
      env: testEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid !== undefined) {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
      } else {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) settle({ code: code ?? null, out, err: `${err}\n子进程超时 ${timeoutMs}ms` });
      else settle({ code, out, err });
    });
  });
}

function args(mode: 'inspect' | 'pack', timeoutMs = CLI_TIMEOUT_MS, directory = cacheDir): string[] {
  return [mode, workspace, directory, packDir, logDir, String(timeoutMs)];
}

async function json<T>(argv: string[]): Promise<T> {
  const result = await run(argv);
  expect(result.code, result.err).toBe(0);
  return JSON.parse(result.out.trim().split('\n').at(-1) ?? '') as T;
}

function pack(): Promise<Result> {
  return json<Result>(args('pack'));
}

function packInto(directory: string): Promise<Result> {
  return json<Result>(args('pack', CLI_TIMEOUT_MS, directory));
}

function inspect(): Promise<Inspection> {
  return json<Inspection>(args('inspect'));
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function packedText(tarball: string, path: string): string {
  const result = spawnSync('tar', ['-xOzf', basename(tarball), path], {
    cwd: dirname(tarball),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

async function fixtureText(path: string, value: string): Promise<void> {
  await writeFile(join(workspace, path), value);
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for pack cache condition');
    await new Promise<void>((settle) => setTimeout(settle, 25));
  }
}

async function makeFixture(): Promise<void> {
  await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await mkdir(join(fixtureRoot, 'home', 'tmp'), { recursive: true });
  await writeFile(join(fixtureRoot, 'home', '.npmrc'), '', 'utf8');
  for (const folder of ['src', 'config', 'scripts', 'docs', 'dist', 'assets', 'locale'])
    await mkdir(join(workspace, folder), { recursive: true });
  const repository = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { packageManager?: string };
  await writeFile(
    join(workspace, 'package.json'),
    JSON.stringify(
      {
        name: 'pack-cache-fixture',
        version: '1.0.0',
        ...(repository.packageManager === undefined ? {} : { packageManager: repository.packageManager }),
        files: ['dist/**/*.js', '!dist/**/*.map', 'docs/**/*.md', 'assets/**/*', 'locale/*.json'],
        scripts: { prepack: 'node scripts/build.mjs' },
      },
      null,
      2,
    ),
  );
  await fixtureText('scripts/build.mjs', buildScript);
  await fixtureText('src/input.txt', 'source-one\n');
  await fixtureText('config/input.txt', 'config-one\n');
  await fixtureText('.node-version', '22.19.0\n');
  await fixtureText('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
  await fixtureText('README.md', 'readme-one\n');
  await fixtureText('LICENSE', 'license-one\n');
  await fixtureText('docs/guide.md', 'docs-one\n');
  await fixtureText('dist/index.js', 'stale-output\n');
  await fixtureText('dist/index.js.map', 'ignored-map\n');
  await fixtureText('assets/icon.txt', 'asset-one\n');
  await fixtureText('locale/en.json', '{}\n');
  await fixtureText('.env', 'FIXTURE_SECRET=never-pack\n');
}

async function keyEntry(): Promise<{ path: string; tarball: string; manifestPath: string }> {
  const key = (await inspect()).key;
  const path = join(cacheDir, key);
  expect((await readdir(path)).sort()).toEqual(['manifest.json', 'package.tgz']);
  return { path, tarball: join(path, 'package.tgz'), manifestPath: join(path, 'manifest.json') };
}

test.describe('development pack cache', { platforms: ['node'], tags: ['smoke', 'release'], serial: true }, () => {
  test.beforeEach(async () => {
    await makeFixture();
  });

  test.afterAll(async () => {
    await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('reuses the full tarball and invalidates actual content changes', async () => {
    test.setTimeout(120_000);
    const first = await pack();
    expect(first.cacheHit).toBe(false);
    expect(await readFile(join(workspace, '.build-count'), 'utf8')).toBe('build\n');
    const before = await readFile(first.tarball);
    const second = await pack();
    expect(second.cacheHit).toBe(true);
    expect(second.tarball).toBe(first.tarball);
    expect(digest(await readFile(second.tarball))).toBe(digest(before));
    expect(await readFile(second.logPath, 'utf8')).toContain('hit');
    expect(await readFile(join(workspace, '.build-count'), 'utf8')).toBe('build\n');

    const baseline = await inspect();
    expect(baseline.files).toEqual(
      expect.arrayContaining([
        'package.json',
        'README.md',
        'LICENSE',
        'docs/guide.md',
        'assets/icon.txt',
        'locale/en.json',
        'dist/index.js',
      ]),
    );
    expect(baseline.files).not.toContain('dist/index.js.map');
    expect(baseline.files).not.toContain('.env');

    const stats = await import('node:fs/promises').then(({ stat }) => stat(join(workspace, 'src/input.txt')));
    await fixtureText('src/input.txt', 'source-one\n');
    expect((await inspect()).key).toBe(baseline.key);
    await fixtureText('src/input.txt', 'source-two\n');
    const sourceKey = (await inspect()).key;
    expect(sourceKey).not.toBe(baseline.key);
    const changedSource = await pack();
    expect(changedSource.cacheHit).toBe(false);
    expect(changedSource.tarball).not.toBe(first.tarball);
    expect(await readFile(join(workspace, '.build-count'), 'utf8')).toBe('build\nbuild\n');

    await fixtureText('docs/guide.md', 'docs-two\n');
    const docsKey = (await inspect()).key;
    expect(docsKey).not.toBe(sourceKey);
    await fixtureText('scripts/build.mjs', (await readFile(join(workspace, 'scripts/build.mjs'), 'utf8')) + '\n');
    const scriptKey = (await inspect()).key;
    expect(scriptKey).not.toBe(docsKey);
    await fixtureText('config/input.txt', 'config-two\n');
    expect((await inspect()).key).not.toBe(scriptKey);
    await fixtureText('LICENSE', 'license-two\n');
    expect((await inspect()).key).not.toBe(scriptKey);
    await fixtureText('.node-version', '24.24.0\n');
    expect((await inspect()).key).not.toBe(scriptKey);
    await fixtureText('pnpm-lock.yaml', 'lockfileVersion: 9.0\nsettings: {}\n');
    expect((await inspect()).key).not.toBe(scriptKey);
    expect(stats.mtimeMs).toBeGreaterThan(0);
  });

  test('invalidates nested dist and .e2e sources and repacks their current content', async () => {
    test.setTimeout(120_000);
    await mkdir(join(workspace, 'src', 'dist'), { recursive: true });
    await mkdir(join(workspace, 'scripts', '.e2e'), { recursive: true });
    await fixtureText('src/dist/input.txt', 'nested-one\n');
    await fixtureText('scripts/.e2e/input.txt', 'script-one\n');
    await fixtureText('scripts/build.mjs', nestedBuildScript);
    const first = await pack();
    expect(first.cacheHit).toBe(false);
    expect(packedText(first.tarball, 'package/dist/index.js')).toBe('nested-one\nscript-one\n');
    const firstKey = (await inspect()).key;

    await fixtureText('src/dist/input.txt', 'nested-two\n');
    const sourceKey = (await inspect()).key;
    expect(sourceKey).not.toBe(firstKey);
    const sourceChanged = await pack();
    expect(sourceChanged.cacheHit).toBe(false);
    expect(sourceChanged.tarball).not.toBe(first.tarball);
    expect(packedText(sourceChanged.tarball, 'package/dist/index.js')).toBe('nested-two\nscript-one\n');

    await fixtureText('scripts/.e2e/input.txt', 'script-two\n');
    const scriptKey = (await inspect()).key;
    expect(scriptKey).not.toBe(sourceKey);
    const scriptChanged = await pack();
    expect(scriptChanged.cacheHit).toBe(false);
    expect(packedText(scriptChanged.tarball, 'package/dist/index.js')).toBe('nested-two\nscript-two\n');
  });

  test('rejects damaged cache entries without deleting unrelated content', async () => {
    test.setTimeout(120_000);
    const first = await pack();
    const entry = await keyEntry();
    const marker = join(cacheDir, 'unrelated', 'keep.txt');
    await mkdir(join(cacheDir, 'unrelated'), { recursive: true });
    await writeFile(marker, 'keep\n');
    const bytes = await readFile(entry.tarball);
    await writeFile(entry.tarball, Buffer.concat([bytes, Buffer.from('tampered')]));
    expect((await pack()).cacheHit).toBe(false);
    expect(await readFile(marker, 'utf8')).toBe('keep\n');
    const repaired = await keyEntry();
    expect(digest(await readFile(repaired.tarball))).toBe(digest(await readFile(first.tarball)));
    const manifest = JSON.parse(await readFile(repaired.manifestPath, 'utf8')) as { key: string };
    await writeFile(repaired.manifestPath, JSON.stringify({ ...manifest, key: '0'.repeat(64) }));
    expect((await pack()).cacheHit).toBe(false);
    expect(await readFile(marker, 'utf8')).toBe('keep\n');
    expect((await pack()).cacheHit).toBe(true);
  });

  test('serializes cross-process requests and never publishes a failed pack', async () => {
    test.setTimeout(120_000);
    const results = await Promise.all([pack(), pack(), pack(), pack()]);
    expect(results.filter((result) => !result.cacheHit)).toHaveLength(1);
    expect(new Set(results.map((result) => result.tarball)).size).toBe(1);
    expect(await readFile(join(workspace, '.build-count'), 'utf8')).toBe('build\n');
    expect(await readdir(cacheDir)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^\.lock-/u)]));
    const outputNames = await readdir(packDir);

    await fixtureText('scripts/build.mjs', 'process.exit(17)\n');
    const failed = await run(args('pack'));
    expect(failed.code).not.toBe(0);
    const failedKey = (await inspect()).key;
    expect(await readdir(packDir)).toEqual(outputNames);
    expect(await readdir(packDir)).not.toEqual(expect.arrayContaining([expect.stringContaining(failedKey.slice(0, 12))]));
    expect(await readdir(cacheDir)).not.toContain(failedKey);
    await fixtureText('src/input.txt', 'source-recovered\n');
    await fixtureText('scripts/build.mjs', buildScript);
    const recovered = await pack();
    expect(recovered.cacheHit).toBe(false);
    expect(recovered.tarball).not.toContain(failedKey);
    expect(await readFile(join(workspace, 'dist/index.js'), 'utf8')).toBe('source-recovered\n');
    expect((await pack()).cacheHit).toBe(true);
  });

  test('prepack 修改后恢复源文件时拒绝发布与当前输入不一致的产物', async () => {
    test.setTimeout(180_000);
    await fixtureText('src/input.txt', 'source-stable\n');
    await fixtureText(
      'scripts/build.mjs',
      "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';\n" +
        "appendFileSync('.build-count', 'build\\n');\n" +
        "const current = readFileSync('src/input.txt', 'utf8');\n" +
        'let first = false;\n' +
        "try { writeFileSync('.temporary-source-once', 'once', { flag: 'wx' }); first = true; } catch (error) { if (error.code !== 'EEXIST') throw error; }\n" +
        "if (first) writeFileSync('src/input.txt', 'source-temporary\\n');\n" +
        "writeFileSync('dist/index.js', readFileSync('src/input.txt'));\n" +
        "if (first) writeFileSync('src/input.txt', current);\n",
    );
    const result = await pack();
    expect(result.cacheHit).toBe(false);
    expect(packedText(result.tarball, 'package/dist/index.js')).toBe('source-stable\n');
    expect(await readFile(join(workspace, '.build-count'), 'utf8')).toBe('build\nbuild\n');
    expect(await readFile(join(workspace, 'src/input.txt'), 'utf8')).toBe('source-stable\n');
    const key = (await inspect()).key;
    expect(await readdir(cacheDir)).toEqual([key]);
    expect(result.tarball).toContain(key);
    expect(existsSync(join(workspace, '.e2e', 'pack-cache.lock'))).toBe(false);
  });

  test('serializes same workspace across distinct cache dirs without overlapping prepack', async () => {
    test.setTimeout(120_000);
    const cacheA = join(fixtureRoot, 'cache-a');
    const cacheB = join(fixtureRoot, 'cache-b');
    await fixtureText('scripts/build.mjs', concurrentBuildScript);
    const active = join(workspace, '.prepack-active');
    const release = join(workspace, '.prepack-release');
    const overlap = join(workspace, '.prepack-overlap');
    const cacheLog = join(logDir, 'pack-cache.log');
    const first = packInto(cacheA);
    await waitFor(() => existsSync(active));
    const second = packInto(cacheB);
    await waitFor(async () => existsSync(overlap) || (await readFile(cacheLog, 'utf8').catch(() => '')).includes('等待并发打包'));
    await writeFile(release, 'go\n');
    const results = await Promise.all([first, second]);
    expect(results.every((result) => !result.cacheHit)).toBe(true);
    expect(new Set(results.map((result) => result.tarball)).size).toBe(1);
    expect(existsSync(overlap)).toBe(false);
    expect(await readFile(join(workspace, '.build-count'), 'utf8')).toBe('build\nbuild\n');
    expect(existsSync(join(workspace, '.e2e', 'pack-cache.lock'))).toBe(false);
    expect(await readdir(cacheA)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^\.lock-/u)]));
    expect(await readdir(cacheB)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^\.lock-/u)]));
  });

  test('preserves an unconfirmed stale lock and reports it without stealing', async () => {
    test.setTimeout(120_000);
    const staleCache = join(fixtureRoot, 'stale-cache');
    await mkdir(join(workspace, '.e2e'), { recursive: true });
    const lockPath = join(workspace, '.e2e', 'pack-cache.lock');
    const dead = spawnSync(process.execPath, ['-e', '']);
    const owner = { version: 1, pid: dead.pid, token: 'stale-token', created: Date.now(), birth: 'stale-birth' };
    const raw = JSON.stringify(owner);
    await writeFile(lockPath, raw, 'utf8');
    const result = await run(args('pack', CLI_TIMEOUT_MS, staleCache));
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('持有者已失效');
    expect(result.err).toContain('未自动抢占');
    expect(await readFile(lockPath, 'utf8')).toBe(raw);
    expect(await readdir(staleCache)).toEqual([]);
    expect(await readdir(packDir)).toEqual([]);
  });

  test('rejects sensitive packed paths and invalid cache placement', async () => {
    test.setTimeout(120_000);
    const manifestPath = join(workspace, 'package.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { files: string[] };
    await writeFile(manifestPath, JSON.stringify({ ...manifest, files: [...manifest.files, '.env'] }));
    const sensitive = await run(args('pack'));
    expect(sensitive.code).not.toBe(0);
    expect(sensitive.err).toContain('敏感路径');
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    const misplaced = await run(['pack', workspace, resolve(root, 'pack'), packDir, logDir]);
    expect(misplaced.code).not.toBe(0);
    expect(misplaced.err).toContain('.e2e');
  });
});

test(
  'pack cache integrates with development entries without changing release packing',
  { platforms: ['node'], tags: ['standards'] },
  async () => {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { files: string[]; scripts: { prepack: string } };
    expect(manifest.scripts.prepack).toBe('pnpm build');
    expect(manifest.files).toEqual(expect.arrayContaining(['LICENSE', 'README.md', '.github/THIRD_PARTY_NOTICES.md']));
    const build = await readFile(pathToFileURL(join(root, 'scripts/verify-live/build.ts')), 'utf8');
    expect(build).toContain('removeQuietly(packDir)');
    expect(build).toContain("'pack', '--pack-destination', packDir");
    expect(build).not.toContain('packWithCache');
    const cli = await readFile(pathToFileURL(join(root, 'scripts/e2e-cli.ts')), 'utf8');
    const packSection = cli.slice(
      cli.indexOf('export async function packPluginOnce'),
      cli.indexOf('export async function runLogicOnlySet'),
    );
    expect(packSection).toContain('packWithCache');
    expect(packSection).not.toContain('rmSync(packDir');
    const release = await readFile(pathToFileURL(join(root, 'scripts/release/tarball.ts')), 'utf8');
    expect(release).toContain("'pack', url");
    expect(release).toContain("'--ignore-scripts'");
    expect(release).not.toContain('packWithCache');
  },
);
