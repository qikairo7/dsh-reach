import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');
const packCacheCli = join(root, 'scripts', 'pack-cache.ts');
const pnpmExecutableName = process.platform === 'win32' ? 'pnpm.exe' : 'pnpm';

function hostPnpmVersion(): string {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager?: string };
  const version = manifest.packageManager?.replace(/^pnpm@/u, '').trim();
  if (!version) throw new Error('package.json 未声明 pnpm packageManager pin');
  return version;
}

function isNativeExecutable(file: string): boolean {
  if (!existsSync(file)) return false;
  try {
    const bytes = readFileSync(file);
    if (bytes.length < 64) return false;
    const mz = bytes[0] === 0x4d && bytes[1] === 0x5a;
    const elf = bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
    return mz || elf;
  } catch {
    return false;
  }
}

function hostNativePnpm(): string {
  const localAppData = process.env.LOCALAPPDATA ?? join(tmpdir(), 'local-share');
  const cacheRoot = join(localAppData, 'node', 'corepack', 'v1', 'pnpm', hostPnpmVersion());
  const searchDirs = [process.env.PNPM_HOME, ...(process.env.PATH ?? '').split(delimiter), cacheRoot];
  for (const dir of searchDirs) {
    if (!dir) continue;
    const direct = join(dir, pnpmExecutableName);
    if (isNativeExecutable(direct)) return direct;
    const bundled = join(dir, process.platform === 'win32' ? 'pnpm-native.exe' : 'pnpm-native');
    if (isNativeExecutable(bundled)) return bundled;
  }
  throw new Error('当前环境未找到可离线执行的原生 pnpm 二进制入口');
}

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
    npm_config_userconfig: join(home, '.npmrc'),
  };
  for (const key of ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS', 'windir']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function runPackCacheCli(fixture: string, scratch: string, env: NodeJS.ProcessEnv) {
  return spawnSync(
    process.execPath,
    [packCacheCli, 'pack', fixture, join(fixture, '.e2e', 'cache'), join(scratch, 'packages'), join(scratch, 'logs'), '20000'],
    { cwd: fixture, env, encoding: 'utf8', timeout: 30_000, windowsHide: true },
  );
}

function writeFixtureWorkspace(directory: string): void {
  mkdirSync(join(directory, 'scripts'), { recursive: true });
  mkdirSync(join(directory, 'dist'), { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'pack-toolchain-fixture',
      version: '1.0.0',
      packageManager: 'pnpm@' + hostPnpmVersion(),
      files: ['dist/**/*.js'],
      scripts: { prepack: 'node scripts/build.mjs' },
    }),
  );
  writeFileSync(
    join(directory, 'scripts', 'build.mjs'),
    "import { writeFileSync } from 'node:fs'; writeFileSync('dist/index.js', 'built');\n",
  );
  writeFileSync(join(directory, 'README.md'), 'fixture readme\n');
  writeFileSync(join(directory, 'LICENSE'), 'fixture license\n');
  writeFileSync(join(directory, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
}

test.describe('打包工具链解析与隔离', { platforms: ['node'], tags: ['smoke', 'standards'] }, () => {
  test('resolves pnpm shim layout without PNPM_BIN and packs offline', async () => {
    const nativePnpm = hostNativePnpm();
    const scratch = mkdtempSync(join(tmpdir(), 'dsh-pack-layout-'));
    try {
      const home = join(scratch, 'home');
      const shimDir = join(scratch, 'shim-bin');
      mkdirSync(join(home, 'tmp'), { recursive: true });
      mkdirSync(join(shimDir, 'bin'), { recursive: true });
      const nodeBin = process.execPath;
      writeFileSync(join(shimDir, 'pnpm.cmd'), `@echo off\r\n"${nodeBin}" "%~dp0bin\\pnpm.mjs" %*\r\n`);
      writeFileSync(join(shimDir, 'pnpm'), `#!/bin/sh\nexec "${nodeBin}" "$(dirname "$0")/bin/pnpm.mjs" "$@"\n`, { mode: 0o755 });
      writeFileSync(
        join(shimDir, 'bin', 'pnpm.mjs'),
        [
          "import { spawnSync } from 'node:child_process';",
          'const target = ' + JSON.stringify(nativePnpm) + ';',
          "const result = spawnSync(target, process.argv.slice(2), { stdio: 'inherit', env: process.env });",
          'process.exit(result.status ?? 1);',
        ].join('\n'),
      );
      const fixture = join(scratch, 'workspace');
      writeFixtureWorkspace(fixture);
      writeFileSync(join(home, '.npmrc'), '');
      const env = systemEnv(shimDir + delimiter + dirname(process.execPath), home);
      delete env.PNPM_BIN;
      delete env.npm_execpath;
      const result = runPackCacheCli(fixture, scratch, env);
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
    try {
      const home = join(scratch, 'home');
      mkdirSync(join(home, 'tmp'), { recursive: true });
      writeFileSync(join(home, '.npmrc'), '');
      const fixture = join(scratch, 'workspace');
      writeFixtureWorkspace(fixture);
      const isolatedPath = join(scratch, 'isolated-bin');
      mkdirSync(isolatedPath, { recursive: true });
      copyFileSync(hostNativePnpm(), join(isolatedPath, pnpmExecutableName));
      if (process.platform !== 'win32') chmodSync(join(isolatedPath, pnpmExecutableName), 0o755);
      const registry = 'http://127.0.0.1:' + address.port + '/';
      const withRegistry = {
        ...systemEnv(isolatedPath + delimiter + dirname(process.execPath), home),
        COREPACK_ENABLE_NETWORK: '1',
        COREPACK_DEFAULT_TO_LATEST: '0',
        COREPACK_NPM_REGISTRY: registry,
        PNPM_CONFIG_REGISTRY: registry,
        npm_config_registry: registry,
        PNPM_CONFIG_FETCH_RETRIES: '0',
      };
      const result = runPackCacheCli(fixture, scratch, withRegistry);
      expect(result.status, result.stderr).toBe(0);
      const parsed = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '') as { cacheHit: boolean };
      expect(parsed.cacheHit).toBe(false);
      expect(requests).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
