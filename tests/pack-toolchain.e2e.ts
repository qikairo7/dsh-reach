import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');
const packCacheCli = join(root, 'scripts', 'pack-cache.ts');

function hostCorepackHome(): string {
  if (process.env.COREPACK_HOME?.trim()) return process.env.COREPACK_HOME;
  const base =
    process.env.XDG_CACHE_HOME ?? process.env.LOCALAPPDATA ?? join(homedir(), process.platform === 'win32' ? 'AppData/Local' : '.cache');
  return join(base, 'node', 'corepack');
}

function pinnedPnpmVersion(): string {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager?: string };
  const version = manifest.packageManager?.replace(/^pnpm@/u, '').trim();
  if (!version) throw new Error('package.json 未声明 pnpm packageManager pin');
  return version;
}

function isolatedCorepackHome(home: string): string {
  const version = pinnedPnpmVersion();
  const source = join(hostCorepackHome(), 'v1', 'pnpm', version);
  if (!existsSync(source)) {
    throw new Error(`当前环境缺少 Corepack 预热的 pnpm@${version} 缓存，无法执行离线打包测试：${source}`);
  }
  const corepackHome = join(home, 'corepack-cache');
  mkdirSync(join(corepackHome, 'v1', 'pnpm'), { recursive: true });
  symlinkSync(source, join(corepackHome, 'v1', 'pnpm', version), process.platform === 'win32' ? 'junction' : 'dir');
  const knownGood = join(hostCorepackHome(), 'lastKnownGood.json');
  if (existsSync(knownGood)) copyFileSync(knownGood, join(corepackHome, 'lastKnownGood.json'));
  return corepackHome;
}

function systemEnv(pathValue: string, home: string, corepackHome: string): NodeJS.ProcessEnv {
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
    COREPACK_HOME: corepackHome,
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
      packageManager: `pnpm@${pinnedPnpmVersion()}`,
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
  const candidates = [
    join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'pnpm.js'),
    process.env.npm_execpath,
    process.env.PNPM_BIN,
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.trim() === '' || !existsSync(candidate)) continue;
    if (/\.(?:c?js|mjs)$/iu.test(candidate)) return candidate;
  }
  throw new Error('当前环境未找到 Corepack pnpm.js 或 pnpm JavaScript CLI 入口');
}

test.describe('打包工具链解析与隔离', { platforms: ['node'], tags: ['smoke', 'standards'] }, () => {
  test('resolves Corepack pnpm.cmd and bin/pnpm.mjs layout without PNPM_BIN and packs offline', async () => {
    const pnpmEntry = installedPnpmEntry();
    const scratch = mkdtempSync(join(tmpdir(), 'dsh-pack-layout-'));
    try {
      const home = join(scratch, 'home');
      const shimDir = join(scratch, 'corepack-shims');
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
          'const args = process.argv.slice(2);',
          "const result = spawnSync(process.execPath, [target, ...args], { stdio: 'inherit', env: process.env });",
          'process.exit(result.status ?? 1);',
        ].join('\n'),
      );
      const fixture = join(scratch, 'workspace');
      writeFixtureWorkspace(fixture);

      writeFileSync(join(home, '.npmrc'), '');
      const corepackHome = isolatedCorepackHome(home);
      const env = systemEnv(shimDir + delimiter + dirname(process.execPath), home, corepackHome);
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
      const corepackHome = isolatedCorepackHome(home);
      const registry = `http://127.0.0.1:${address.port}/`;
      const isolatedPath = join(scratch, 'isolated-bin');
      mkdirSync(isolatedPath, { recursive: true });
      cpSync(join(dirname(process.execPath), 'node_modules', 'corepack'), join(isolatedPath, 'node_modules', 'corepack'), {
        recursive: true,
      });
      const baseEnv = systemEnv(
        isolatedPath + delimiter + dirname(process.execPath) + delimiter + (process.env.PATH ?? ''),
        home,
        corepackHome,
      );
      const withRegistry = {
        ...baseEnv,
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
