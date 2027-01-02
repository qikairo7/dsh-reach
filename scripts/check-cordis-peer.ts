import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildNpmRunnerArgs } from './release/npm.ts';
import { runCapture } from './verify-live/shared.ts';

const cordis = '@deepseek-ai/cordis';
const version = '4.3.1-alpha.3';
const { name, peerDependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
const current = peerDependencies[cordis];
const previous = current
  .split(' || ')
  .filter((part: string) => part !== version)
  .join(' || ');

async function install(range: string, accepted: boolean) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-peer-'));
  try {
    const write = (dir: string, data: object) => {
      mkdirSync(join(cwd, dir), { recursive: true });
      writeFileSync(join(cwd, dir, 'package.json'), JSON.stringify(data));
    };
    write('cordis', { name: cordis, version });
    write('plugin', { name, version: '1.0.0', peerDependencies: { [cordis]: range } });
    write('.', { private: true, dependencies: { [cordis]: 'file:./cordis', [name]: 'file:./plugin' } });
    const npm = buildNpmRunnerArgs([
      'install',
      '--offline',
      '--strict-peer-deps',
      '--ignore-scripts',
      '--install-links',
      '--no-legacy-peer-deps',
      '--no-force',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--cache',
      join(cwd, 'cache'),
    ]);
    const { code, err, timedOut } = await runCapture(npm.command, npm.args, { cwd, timeoutMs: 30000 });
    if (timedOut || (accepted ? code !== 0 : code !== 1 || !err.includes('ERESOLVE') || !err.includes(cordis) || !err.includes(name)))
      throw new Error('Unexpected Cordis peer install result: ' + code + ' ' + err.slice(-1000));
    console.log('Cordis ' + version + (accepted ? ' installed' : ' rejected (ERESOLVE)') + ' for ' + range);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
}

await install(previous, false);
await install(current, true);
