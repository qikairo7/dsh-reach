import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requiredNodeVersion, resolvePnpmExecutable, runtimeEnvironment, selectNodeRuntime } from './dev-runtime.ts';
import { buildEnvironment } from './verify-live/shared.ts';

const mode = process.argv.at(-1);
const canonical = process.platform === 'win32' ? realpathSync.native : realpathSync;
const root = canonical(process.cwd());
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 15000, windowsHide: true }).trim();
if (!['setup', 'cleanup', 'doctor'].includes(mode ?? '') || canonical(git('rev-parse', '--show-toplevel')) !== root)
  throw new Error('Run setup, cleanup or doctor from the project root.');

const metadata = canonical(git('rev-parse', '--absolute-git-dir'));
const receipt = join(metadata, 'dsh-reach-environment.json');
const owner = JSON.stringify({ root, metadata });
if (mode !== 'doctor') {
  if (
    !lstatSync('.git').isFile() ||
    canonical(git('rev-parse', '--git-common-dir')) === metadata ||
    canonical(readFileSync(join(metadata, 'gitdir'), 'utf8').trim()) !== canonical('.git')
  )
    throw new Error('Expected a registered linked worktree.');
  if (existsSync(receipt) && (!lstatSync(receipt).isFile() || readFileSync(receipt, 'utf8') !== owner))
    throw new Error('Unexpected worktree ownership.');
}

if (mode === 'cleanup') {
  if (!existsSync(receipt)) throw new Error('No setup receipt. Keep this worktree for manual inspection.');
  if (git('status', '--porcelain', '--untracked-files=normal')) throw new Error('Uncommitted changes. Keep this worktree.');
  const generated = new Set(['node_modules/', '.e2e/', 'dist/']);
  const ignored = git(
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '-z',
    '--',
    '.',
    ...[...generated].map((path) => ':(exclude)' + path),
  );
  if (ignored.split('\0').some((path) => path && path !== '.codex/environments/environment.toml'))
    throw new Error('Unrecognized ignored files. Keep this worktree for manual inspection.');
  for (const dir of generated) {
    const path = join(root, dir.slice(0, -1));
    if (existsSync(path) && (!lstatSync(path).isDirectory() || canonical(path) !== path)) throw new Error('Unexpected linked output path.');
  }
  unlinkSync(receipt);
  console.log('Worktree checks passed. Codex owns directory removal.');
} else {
  const expectedNode = requiredNodeVersion(root);
  const runtime = selectNodeRuntime(root);
  const environment = runtimeEnvironment(runtime, buildEnvironment());
  const pnpm = resolvePnpmExecutable(runtime, environment);
  const { packageManager, engines } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    packageManager?: unknown;
    engines?: { node?: unknown };
  };
  const version = execFileSync(pnpm.command, [...pnpm.prefix, '--version'], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
    env: environment,
  }).trim();
  if (packageManager !== 'pnpm@' + version) throw new Error('Expected ' + packageManager + ', found pnpm@' + version);
  if (mode === 'setup')
    execFileSync(pnpm.command, [...pnpm.prefix, 'install', '--frozen-lockfile'], {
      stdio: 'inherit',
      timeout: 300000,
      windowsHide: true,
      env: environment,
    });
  if (mode === 'setup' && !process.env.CI) {
    execFileSync(process.execPath, [join(root, 'scripts', 'pre-commit.ts'), '--install'], {
      cwd: root,
      stdio: 'pipe',
      timeout: 30000,
      windowsHide: true,
      env: environment,
    });
  }
  for (const tool of ['tsc', 'tla', 'e2e', 'oxlint']) {
    if (!existsSync(join(root, 'node_modules', '.bin', tool))) throw new Error('Missing ' + tool + ' in this worktree.');
  }
  const ael = execFileSync('ael', ['--version'], { encoding: 'utf8', timeout: 10000, windowsHide: true, env: environment }).trim();
  if (mode === 'setup' && !existsSync(receipt)) writeFileSync(receipt, owner, { flag: 'wx' });
  console.log(
    JSON.stringify({
      node: 'v' + runtime.version,
      expectedNode,
      nodePath: runtime.command,
      engines: engines?.node,
      packageManager,
      ael,
      jevInProcess: Boolean(process.env.TYPESAFE_AI_API_KEY?.trim()),
    }),
  );
}
