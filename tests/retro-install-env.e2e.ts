import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { makeTempDir, removeTempDir } from './support/release-helpers.ts';
import { cli } from './support/release-e2e.ts';

function packageVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (!manifest || typeof manifest !== 'object' || !('packageManager' in manifest) || typeof manifest.packageManager !== 'string') {
    throw new Error('packageManager missing');
  }
  return manifest.packageManager.split('@')[1] ?? '';
}

function verifyInstall(mode: 'pinned' | 'pnpm-bin' | 'fallback' | 'mismatch') {
  const dir = makeTempDir('live-pack-');
  try {
    const artifact = join(dir, 'dsh-reach-verify', 'pack');
    const run = join(artifact, 'run');
    const pack = join(run, 'pack');
    const bin = join(dir, 'node_modules', 'pnpm', 'bin');
    const receipt = join(dir, 'receipt.json');
    mkdirSync(pack, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(pack, 'stale.tgz'), 'stale');
    writeFileSync(join(dir, 'offline.mjs'), 'globalThis.fetch = () => { throw new Error("unexpected request"); };');
    writeFileSync(join(dir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '');
    writeFileSync(
      join(bin, 'pnpm.mjs'),
      `
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [command, flag, destination] = process.argv.slice(2);
if (command !== 'pack' || flag !== '--pack-destination' || destination !== process.env.PACK_DIR) throw new Error('unexpected pack request');
if (readdirSync(destination).length !== 0) throw new Error('stale package');
writeFileSync(join(destination, 'fresh.tgz'), 'fresh');
`,
    );
    writeFileSync(
      join(run, 'plugin'),
      `
const { readFileSync, writeFileSync } = require('node:fs');
const { basename, delimiter, dirname, join } = require('node:path');
const args = process.argv.slice(2);
const [first, ...rest] = process.env.PATH.split(delimiter);
const original = ${JSON.stringify(dir)};
const isolated = dirname(first) === process.cwd() && basename(first).startsWith('installer-');
const installer = first === original ? 'original' : isolated ? readFileSync(join(first, 'pnpm.exe'), 'utf8') : 'outside';
const pathKept = (isolated ? rest.join(delimiter) : process.env.PATH) === original;
const inherited = ['npm_execpath', 'NPM_TOKEN', 'PNPM_BIN', 'COREPACK_HOME'].filter(key => key in process.env);
const { DSH_HOME, DSH_PROFILE, DSH_E2E_NETWORK_FIXTURE, DSH_E2E_REPO_ROOT, DSH_E2E_NETWORK_LOG } = process.env;
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
  args, installer, pathKept, inherited, content: readFileSync(args.at(-1), 'utf8'), DSH_HOME, DSH_PROFILE,
  DSH_E2E_NETWORK_FIXTURE, DSH_E2E_REPO_ROOT, DSH_E2E_NETWORK_LOG,
}));
console.error('offline install boundary');
process.exitCode = 1;
`,
    );
    const fixture = {
      DSH_E2E_NETWORK_FIXTURE: join(dir, 'network.json'),
      DSH_E2E_REPO_ROOT: join(dir, 'repo'),
      DSH_E2E_NETWORK_LOG: join(dir, 'network.log'),
    };
    const options: string[] = [];
    const tools: NodeJS.ProcessEnv = {};
    if (mode === 'fallback') {
      tools.npm_execpath = join(dir, 'node_modules', 'pnpm', 'bin', 'pnpm.mjs');
      options.push('--e2e-ui');
    }
    if (mode === 'pinned' || mode === 'mismatch') {
      const version = mode === 'pinned' ? packageVersion() : '0.0.0';
      const cache = join(dir, 'node', 'corepack', 'v1', 'pnpm', version);
      mkdirSync(cache, { recursive: true });
      tools.LOCALAPPDATA = dir;
      tools.npm_execpath = join(cache, 'pnpm-native.exe');
      writeFileSync(tools.npm_execpath, 'fixture-pnpm');
      options.push('--e2e-ui');
    }
    if (mode === 'pnpm-bin') {
      const cache = join(dir, 'node', 'corepack', 'v1', 'pnpm', packageVersion());
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, 'pnpm-native.exe'), 'corepack-native-pnpm');
      tools.LOCALAPPDATA = dir;
      options.push('--e2e-ui');
    }
    const result = cli(dir, 'verify-live.ts', ['--live', '--claim', 'pack', ...options], {
      ...tools,
      ...fixture,
      PATH: dir,
      DSH_BIN: process.execPath,
      PACK_DIR: pack,
      NPM_TOKEN: 'install-fixture-token',
    });
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout).toContain('offline install boundary');
    expect(result.stdout.trim().endsWith('NOT VERIFIED')).toBe(true);
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({
      args: ['--profile', 'web', 'add', join(pack, 'fresh.tgz')],
      content: 'fresh',
      installer: mode === 'pinned' ? 'fixture-pnpm' : mode === 'pnpm-bin' ? 'corepack-native-pnpm' : 'original',
      pathKept: true,
      inherited: [],
      DSH_HOME: join(run, 'home'),
      DSH_PROFILE: 'web',
      ...fixture,
    });
    expect(existsSync(artifact)).toBe(false);
  } finally {
    removeTempDir(dir);
  }
}

test.describe('isolated install pnpm resolution', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('isolated host copies matching Corepack native pnpm without leaking environment', () => {
    if (process.platform !== 'win32') return;
    verifyInstall('pinned');
    verifyInstall('pnpm-bin');
    verifyInstall('fallback');
    verifyInstall('mismatch');
  });
});
