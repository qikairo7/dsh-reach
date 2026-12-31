import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');
const packCacheCli = join(root, 'scripts', 'pack-cache.ts');

function systemEnv(pathValue: string, home: string): NodeJS.ProcessEnv {
  const corepackHome =
    process.env.COREPACK_HOME ??
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'node', 'corepack') : join(home, '..', 'host-corepack'));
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
    ...(existsSync(corepackHome) ? { COREPACK_HOME: corepackHome } : {}),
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

function installedPnpmEntry(): string {
  for (const candidate of [process.env.npm_execpath, process.env.PNPM_BIN]) {
    if (candidate !== undefined && candidate.trim() !== '' && existsSync(candidate)) return candidate;
  }
  throw new Error('当前环境未提供可执行的 pnpm 入口（npm_execpath / PNPM_BIN）');
}

test.describe('打包工具链解析与隔离', { platforms: ['node'], tags: ['smoke', 'standards'] }, () => {
  test('resolves Corepack pnpm.cmd and bin/pnpm.mjs layout without PNPM_BIN and packs offline', async () => {
    const pnpmEntry = installedPnpmEntry();
    const scratch = mkdtempSync(join(tmpdir(), 'dsh-pack-layout-'));
    try {
      const home = join(scratch, 'home');
      const shimDir = join(scratch, 'corepack');
      mkdirSync(join(home, 'tmp'), { recursive: true });
      mkdirSync(join(shimDir, 'bin'), { recursive: true });
      writeFileSync(join(shimDir, 'pnpm.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0bin\\pnpm.mjs" %*\r\n`);
      writeFileSync(join(shimDir, 'pnpm'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/bin/pnpm.mjs" "$@"\n`, {
        mode: 0o755,
      });
      writeFileSync(
        join(shimDir, 'bin', 'pnpm.mjs'),
        [
          "import { spawnSync } from 'node:child_process';",
          `const target = ${JSON.stringify(pnpmEntry)};`,
          'const script = /\\.(?:[cm]?js)$/u.test(target);',
          'const args = process.argv.slice(2);',
          "const result = spawnSync(script ? process.execPath : target, script ? [target, ...args] : args, { stdio: 'inherit', env: process.env });",
          'process.exit(result.status ?? 1);',
        ].join('\n'),
      );
      const fixture = join(scratch, 'workspace');
      writeFixtureWorkspace(fixture);

      writeFileSync(join(home, '.npmrc'), '');
      const result = runPackCacheCli(fixture, scratch, systemEnv(shimDir + delimiter + dirname(process.execPath), home));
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
      const env = {
        ...systemEnv(dirname(process.execPath) + delimiter + (process.env.PATH ?? ''), home),
        PNPM_CONFIG_REGISTRY: `http://127.0.0.1:${address.port}/`,
        PNPM_CONFIG_FETCH_RETRIES: '0',
      };
      const result = runPackCacheCli(fixture, scratch, env);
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
