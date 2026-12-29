import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from 'e2e';
import {
  DEFAULT_PACKAGE_NAME,
  DEFAULT_VERSION,
  completeReleaseAssetNames,
  createTarballFixture,
  createTempGitRepo,
  runOrThrow,
} from './release-helpers.ts';

const scripts = join(import.meta.dirname, '..', '..', 'scripts');
export const helpers = pathToFileURL(join(import.meta.dirname, 'release-helpers.ts')).href;
export const registry = 'https://registry.npmjs.org';
export const packageUrl = registry + '/' + DEFAULT_PACKAGE_NAME + '/-/dsh-reach-0.6.1.tgz';
export const token = 'npm_testSuperSecretToken1234567890';

export function manifest(dir: string, version: string) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version }));
}

export function cli(dir: string, script: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, ['--import', './offline.mjs', join(scripts, script), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: dir,
      USERPROFILE: dir,
      TEMP: dir,
      TMP: dir,
      TMPDIR: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: 'file',
      npm_config_offline: 'true',
      ...env,
    },
  });
  if (result.error) throw result.error;
  return result;
}

export function runPublishCli(dir: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const log = join(dir, 'commands.log');
  writeFileSync(log, '');
  const result = cli(dir, 'publish-release.ts', args, {
    npm_execpath: join(dir, 'npm.js'),
    RELEASE_ASSETS: JSON.stringify(completeReleaseAssetNames()),
    ...env,
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { ...result, calls };
}

export function installCommands(dir: string) {
  writeFileSync(join(dir, 'npm.js'), 'throw new Error("unexpected npm invocation");');
  writeFileSync(
    join(dir, 'offline.mjs'),
    `
import cp from 'node:child_process';
import { appendFileSync, copyFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
const env = process.env;
const real = cp.spawnSync;
const log = value => appendFileSync('commands.log', value + '\\n');
const reply = (stdout, status = 0, stderr = '') => ({ stdout, status, stderr });
const refuse = () => { log('unexpected'); throw new Error('unexpected external operation'); };
globalThis.fetch = refuse;
cp.spawnSync = (command, args, options) => {
  if (command === 'git' && args[0] === 'ls-remote') {
    const baseline = env.BASELINE + '\\trefs/tags/v0.6.0\\n';
    const target = env.REMOTE_TAG ? env.REMOTE_TAG + '\\trefs/tags/v0.6.1\\n' : '';
    return reply((args.length === 3 ? baseline : '') + target);
  }
  if (command === 'git' && (['rev-parse', 'rev-list', 'merge-base', 'for-each-ref', 'show', 'log'].includes(args[0]) ||
    (args[0] === 'tag' && args[1] === '--points-at') || (args[0] === 'remote' && args[1] === 'get-url'))) return real(command, args, options);
  if (command === 'tar' || (command === process.execPath && basename(args[0]) === 'release-notes.ts' && args[1] === 'generate')) {
    return real(command, args, options);
  }
  if (command === 'gh' && args.slice(0, 3).join(' ') === 'release view v0.6.1') {
    log('gh release view v0.6.1');
    if (env.RELEASE === 'absent') return reply('', 1, 'release not found');
    const names = JSON.parse(env.RELEASE_ASSETS);
    if (env.RELEASE === 'partial') names.splice(names.indexOf('SHA256SUMS'), 1);
    return reply(JSON.stringify({ tagName: 'v0.6.1', isDraft: false, isPrerelease: false, assets: names.map(name => ({ name })) }));
  }
  if (command !== process.execPath || args[0] !== env.npm_execpath) return refuse();
  const [action, ...rest] = args.slice(1);
  if (action === 'whoami') {
    const credential = env.NODE_AUTH_TOKEN || env.NPM_TOKEN;
    if (!credential || options.env.NODE_AUTH_TOKEN !== credential || args.some(value => value.includes(credential))) return refuse();
    log(args.slice(1).join(' '));
    if (env.AUTH_STATUS === '0') return reply('fixture-user\\n');
    return reply('', Number(env.AUTH_STATUS), 'npm error code ' + env.AUTH_CODE + '\\nhttps://registry.npmjs.org/:_authToken=' + credential + ' denied');
  }
  if (action === 'view') {
    log(args.slice(1).join(' '));
    if (env.NPM_VIEW_STATUS !== undefined) {
      return reply(env.NPM_VIEW_STDOUT ?? '', Number(env.NPM_VIEW_STATUS), env.NPM_VIEW_STDERR ?? '');
    }
    return env.TARBALL ? reply('"0.6.1"') : reply('', 1, 'E404');
  }
  if (action === 'pack' && rest[1] === '--pack-destination' && rest.includes('--ignore-scripts')) {
    log('pack ' + rest[0]);
    if (env.TARBALL === 'unavailable') return reply('', 1, 'offline');
    copyFileSync(env.TARBALL, join(rest[2], 'download.tgz'));
    return reply('download.tgz\\n');
  }
  return refuse();
};
syncBuiltinESMExports();
`,
  );
}

export const queries = ['gh release view v0.6.1', 'view ' + DEFAULT_PACKAGE_NAME + '@0.6.1 version --json --registry=' + registry];
export const download = 'pack ' + packageUrl;

export function preparePreflight({ dir, baseSha, headSha }: ReturnType<typeof createTempGitRepo>) {
  installCommands(dir);
  manifest(dir, DEFAULT_VERSION);
  const notes = join(dir, 'notes');
  const generation = cli(dir, 'release-notes.ts', ['generate', 'v0.6.0', headSha, DEFAULT_VERSION, notes]);
  expect(generation.status, generation.stderr).toBe(0);
  const local = createTarballFixture(dir, 'local.tgz');
  runOrThrow('git', ['remote', 'add', 'origin', '.'], dir);
  return (tag: string, release: 'absent' | 'partial' | 'complete', tarball: string, env: NodeJS.ProcessEnv = {}) =>
    runPublishCli(dir, ['preflight', 'v0.6.0', headSha, DEFAULT_VERSION, notes, local], {
      BASELINE: baseSha,
      REMOTE_TAG: tag,
      RELEASE: release,
      TARBALL: tarball,
      ...env,
    });
}
