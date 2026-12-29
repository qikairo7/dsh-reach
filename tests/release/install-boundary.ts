import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'e2e';
import { makeTempDir, removeTempDir } from '../support/release-helpers.ts';
import { cli } from '../support/release-e2e.ts';

export function runIsolatedInstallBoundary() {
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
const args = process.argv.slice(2);
const { DSH_HOME, DSH_PROFILE, DSH_E2E_NETWORK_FIXTURE, DSH_E2E_REPO_ROOT, DSH_E2E_NETWORK_LOG } = process.env;
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
  args, content: readFileSync(args.at(-1), 'utf8'), DSH_HOME, DSH_PROFILE,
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
    const result = cli(dir, 'verify-live.ts', ['--live', '--claim', 'pack'], {
      ...fixture,
      PATH: dir,
      DSH_BIN: process.execPath,
      PACK_DIR: pack,
    });
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout).toContain('offline install boundary');
    expect(result.stdout.trim().endsWith('NOT VERIFIED')).toBe(true);
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({
      args: ['--profile', 'web', 'add', join(pack, 'fresh.tgz')],
      content: 'fresh',
      DSH_HOME: join(run, 'home'),
      DSH_PROFILE: 'web',
      ...fixture,
    });
    expect(existsSync(artifact)).toBe(false);
  } finally {
    removeTempDir(dir);
  }
}
