import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DSH_COMPATIBILITY } from '../config/compatibility.ts';
import { packPluginOnce } from './e2e-cli.ts';
import { runCapture } from './verify-live/shared.ts';

const cordis = '@deepseek-ai/cordis';
const { host, peers } = DSH_COMPATIBILITY;
const manifest = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const locate = (from: string, name: string) => createRequire(from).resolve(name + '/package.json');

export async function checkPeerInstall(version: string, prefix: string, npm: string) {
  const source = manifest(resolve('package.json'));
  const installedHost = locate(resolve(prefix, 'package.json'), host);
  if (manifest(installedHost).version !== version) throw new Error('Unexpected installed DSH version');
  const dependencies: Record<string, string> = { [host]: version };
  for (const name of [cordis, ...peers]) dependencies[name] = manifest(locate(installedHost, name)).version;
  const tarball = await packPluginOnce();
  const root = mkdtempSync(join(tmpdir(), 'dsh-peer-'));
  try {
    const file = join(root, 'package.json');
    writeFileSync(file, JSON.stringify({ private: true, dependencies }));
    console.log('Strict peer install', dependencies, createHash('sha256').update(readFileSync(tarball)).digest('hex'));
    const args = [
      resolve(npm),
      'install',
      tarball,
      '--prefix',
      root,
      '--strict-peer-deps',
      '--no-legacy-peer-deps',
      '--no-force',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--prefer-offline',
    ];
    const result = await runCapture(process.execPath, args, { cwd: root, timeoutMs: 300_000 });
    if (result.timedOut || result.code !== 0) throw new Error('Strict peer install failed: ' + result.err.slice(-1500));
    const plugin = locate(file, source.name);
    const actual = manifest(plugin);
    if (
      actual.version !== source.version ||
      !actual.peerDependencies?.[cordis] ||
      actual.peerDependencies[cordis] !== source.peerDependencies[cordis]
    )
      throw new Error('Unexpected packed Cordis peer');
    const shared = locate(file, cordis);
    for (const entry of [locate(file, host), plugin]) {
      if (locate(entry, cordis) !== shared) throw new Error('Cordis was not shared with the root');
    }
    for (const [name, expected] of Object.entries(dependencies)) {
      if (manifest(locate(file, name)).version !== expected) throw new Error('Unexpected installed version of ' + name);
    }
    console.log('Strict peer install passed for DSH %s and Cordis %s', version, dependencies[cordis]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
