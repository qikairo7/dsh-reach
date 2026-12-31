import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');

function systemEnv(pathValue: string, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: pathValue,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'),
    LOCALAPPDATA: join(home, 'AppData/Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    TEMP: join(home, 'tmp'),
    TMP: join(home, 'tmp'),
    COREPACK_ENABLE_NETWORK: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
  };
  for (const key of ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS', 'windir']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function writeFixtureWorkspace(directory: string): void {
  mkdirSync(join(directory, 'scripts'), { recursive: true });
  mkdirSync(join(directory, 'dist'), { recursive: true });
  const repository = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager?: string };
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'pack-toolchain-fixture',
      version: '1.0.0',
      ...(repository.packageManager === undefined ? {} : { packageManager: repository.packageManager }),
      files: ['dist/**/*.js'],
      scripts: { prepack: 'node scripts/build.mjs' },
    }),
  );
  writeFileSync(
    join(directory, 'scripts/build.mjs'),
    "import { writeFileSync } from 'node:fs'; writeFileSync('dist/index.js', 'built');\n",
  );
  writeFileSync(join(directory, 'README.md'), 'fixture readme\n');
  writeFileSync(join(directory, 'LICENSE'), 'fixture license\n');
  writeFileSync(join(directory, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
}

function nativePnpmBinary(): string | undefined {
  const base =
    process.env.COREPACK_HOME !== undefined
      ? join(process.env.COREPACK_HOME, 'v1', 'pnpm')
      : process.env.LOCALAPPDATA !== undefined
        ? join(process.env.LOCALAPPDATA, 'node', 'corepack', 'v1', 'pnpm')
        : undefined;
  if (base === undefined || !existsSync(base)) return undefined;
  const versions = readdirSync(base).sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
  for (const version of versions) {
    const candidate = join(base, version, process.platform === 'win32' ? 'pnpm-native.exe' : 'pnpm');
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

test.describe('打包工具链解析与隔离', { platforms: ['node'], tags: ['smoke', 'standards'] }, () => {
  test('resolves Corepack pnpm.cmd and bin/pnpm.mjs layout without PNPM_BIN and packs offline', async () => {
    const nativeBin = nativePnpmBinary();
    if (nativeBin === undefined) throw new Error('本机缺少 pnpm 原生二进制，无法验证 Corepack 解析');
    const scratch = mkdtempSync(join(tmpdir(), 'dsh-pack-layout-'));
    try {
      const home = join(scratch, 'home');
      const shimDir = join(scratch, 'corepack');
      mkdirSync(join(home, 'tmp'), { recursive: true });
      mkdirSync(join(shimDir, 'bin'), { recursive: true });
      writeFileSync(join(shimDir, 'pnpm.cmd'), '@echo off\r\nnode "%~dp0bin\\pnpm.mjs" %*\r\n');
      writeFileSync(
        join(shimDir, 'bin', 'pnpm.mjs'),
        [
          "import { spawnSync } from 'node:child_process';",
          `const target = ${JSON.stringify(nativeBin)};`,
          "const result = spawnSync(target, process.argv.slice(2), { stdio: 'inherit', env: process.env });",
          'process.exit(result.status ?? 1);',
        ].join('\n'),
      );
      const fixture = join(scratch, 'workspace');
      writeFixtureWorkspace(fixture);

      const script = [
        `const { resolvePnpm } = await import(${JSON.stringify(pathToFileURL(join(root, 'scripts/verify-live/shared.ts')).href)});`,
        'const pnpm = await resolvePnpm();',
        'if (!pnpm) { console.error("resolvePnpm returned undefined"); process.exit(2); }',
        `const { packWithCache } = await import(${JSON.stringify(pathToFileURL(join(root, 'scripts/pack-cache.ts')).href)});`,
        `const result = await packWithCache({ pnpm, root: ${JSON.stringify(fixture)}, cacheDir: ${JSON.stringify(join(fixture, '.e2e/cache'))}, packDir: ${JSON.stringify(join(scratch, 'out'))}, logDir: ${JSON.stringify(join(scratch, 'logs'))}, timeoutMs: 20000 });`,
        'process.stdout.write(JSON.stringify(result));',
      ].join('\n');
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: fixture,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
        env: systemEnv(shimDir + delimiter + dirname(process.execPath), home),
      });
      expect(result.status, result.stderr).toBe(0);
      const parsed = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '') as { tarball: string; cacheHit: boolean };
      expect(parsed.cacheHit).toBe(false);
      expect(parsed.tarball.endsWith('.tgz')).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('packs with packageManager pin without requesting registry metadata', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end('{"error":"offline test server"}');
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('本地测试服务器未绑定端口');
    const scratch = mkdtempSync(join(tmpdir(), 'dsh-pack-offline-'));
    const previousRegistry = process.env.PNPM_CONFIG_REGISTRY;
    const previousRetries = process.env.PNPM_CONFIG_FETCH_RETRIES;
    try {
      const home = join(scratch, 'home');
      mkdirSync(join(home, 'tmp'), { recursive: true });
      const fixture = join(scratch, 'workspace');
      writeFixtureWorkspace(fixture);
      process.env.PNPM_CONFIG_REGISTRY = `http://127.0.0.1:${address.port}/`;
      process.env.PNPM_CONFIG_FETCH_RETRIES = '0';

      const { packEnvironment, resolvePnpm } = await import('../scripts/verify-live/shared.ts');
      const { packWithCache } = await import('../scripts/pack-cache.ts');
      const pnpm = await resolvePnpm();
      expect(pnpm).toBeDefined();
      if (pnpm === undefined) return;
      const result = await packWithCache({
        pnpm,
        root: fixture,
        cacheDir: join(fixture, '.e2e', 'cache'),
        packDir: join(scratch, 'packages'),
        logDir: join(scratch, 'logs'),
        timeoutMs: 10_000,
      });
      expect(result.cacheHit).toBe(false);
      expect(packEnvironment().PNPM_CONFIG_PM_ON_FAIL).toBe('ignore');
      expect(requests).toEqual([]);
    } finally {
      if (previousRegistry === undefined) delete process.env.PNPM_CONFIG_REGISTRY;
      else process.env.PNPM_CONFIG_REGISTRY = previousRegistry;
      if (previousRetries === undefined) delete process.env.PNPM_CONFIG_FETCH_RETRIES;
      else process.env.PNPM_CONFIG_FETCH_RETRIES = previousRetries;
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
