import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';
import {
  ARTIFACT_ROOT,
  inspectHostShadowing,
  npmHostLayoutOf,
  prepareDshHost,
  pruneArtifactRoot,
  readPluginCandidate,
  removeQuietly,
  type ResolvedDsh,
} from '../../scripts/verify-live/shared.ts';

const PLUGIN_NAME = '@fixture/dsh-reach';
const HOST_NAME = '@deepseek-ai/dsh';
const PROBE_SENTINEL = 'synthetic-private-probe-sentinel-20';
const HOST_BIN = `
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { value } from 'fixture-dep';

const hostRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const hostManifest = JSON.parse(readFileSync(join(hostRoot, 'package.json'), 'utf8'));
if (process.argv.includes('--version')) {
  if (process.env.FIXTURE_PROBE_FAIL === '1') {
    process.stdout.write(${JSON.stringify(PROBE_SENTINEL)});
    process.stderr.write(${JSON.stringify(PROBE_SENTINEL)});
    process.exit(7);
  }
  console.log(hostManifest.version);
  process.exit(0);
}

const pluginName = process.env.PLUGIN_NAME ?? '';
const profileDir = process.env.DSH_PROFILE_DIR ?? '';
const hostRequire = createRequire(join(hostRoot, 'package.json'));
const paths = hostRequire.resolve.paths(pluginName) ?? [];
const hostPath = paths.find((path) => existsSync(join(path, pluginName, 'package.json')));
const manifestPath =
  hostPath === undefined
    ? join(profileDir, 'node_modules', ...pluginName.split('/'), 'package.json')
    : join(hostPath, pluginName, 'package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
console.log([manifest.name, manifest.version, manifest._fixtureSource ?? 'unknown', value].join(' '));
`;

interface FixtureOptions {
  oldVersion?: string;
  profilePlugin?: boolean;
  profileVersion?: string;
  missingDependency?: boolean;
  unrelatedSibling?: boolean;
  globalManifest?: 'wrong-name' | 'broken' | 'directory';
  probeFailure?: boolean;
}

interface Fixture {
  root: string;
  modules: string;
  hostRoot: string;
  entry: string;
  run: string;
  profileDir: string;
  env: NodeJS.ProcessEnv;
  dsh: ResolvedDsh;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writePlugin(modules: string, version: string, source: string): void {
  const packageDir = join(modules, ...PLUGIN_NAME.split('/'));
  writeJson(join(packageDir, 'package.json'), {
    name: PLUGIN_NAME,
    version,
    type: 'module',
    _fixtureSource: source,
  });
  writeFileSync(join(packageDir, 'index.js'), `export const version = ${JSON.stringify(version)};\n`);
}

function makeFixture(options: FixtureOptions = {}): Fixture {
  mkdirSync(ARTIFACT_ROOT, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-host-isolation-'));
  const modules = join(root, 'npm', 'node_modules');
  const hostRoot = join(modules, ...HOST_NAME.split('/'));
  const entry = join(hostRoot, 'lib', 'bin.js');
  mkdirSync(join(hostRoot, 'lib'), { recursive: true });
  writeJson(join(hostRoot, 'package.json'), {
    name: HOST_NAME,
    version: '0.3.0-rc.4',
    type: 'module',
    dependencies: { 'fixture-dep': '1.0.0' },
  });
  writeFileSync(entry, HOST_BIN);
  if (!options.missingDependency) {
    writeJson(join(modules, 'fixture-dep', 'package.json'), {
      name: 'fixture-dep',
      version: '1.0.0',
      main: './index.js',
      type: 'module',
    });
    writeFileSync(join(modules, 'fixture-dep', 'index.js'), 'export const value = "dependency-ok";\n');
  }
  if (options.unrelatedSibling) {
    writeJson(join(modules, 'unrelated-tool', 'package.json'), {
      name: 'unrelated-tool',
      version: '1.0.0',
      type: 'module',
    });
    writeFileSync(join(modules, 'unrelated-tool', 'index.js'), 'export const unrelated = true;\n');
  }
  const globalPackageDir = join(modules, ...PLUGIN_NAME.split('/'));
  if (options.globalManifest === 'wrong-name') {
    writeJson(join(globalPackageDir, 'package.json'), {
      name: '@fixture/other',
      version: '0.5.0',
      type: 'module',
      _fixtureSource: 'global',
    });
    writeFileSync(join(globalPackageDir, 'index.js'), 'export const version = "0.5.0";\n');
  } else if (options.globalManifest === 'broken') {
    mkdirSync(globalPackageDir, { recursive: true });
    writeFileSync(join(globalPackageDir, 'package.json'), '{broken');
  } else if (options.globalManifest === 'directory') {
    mkdirSync(join(globalPackageDir, 'package.json'), { recursive: true });
  } else if (options.oldVersion !== undefined) {
    writePlugin(modules, options.oldVersion, 'global');
  }

  const run = mkdtempSync(join(ARTIFACT_ROOT, 'host-isolation-'));
  const profileDir = join(run, 'home', 'profiles', 'web');
  mkdirSync(profileDir, { recursive: true });
  if (options.profilePlugin !== false) {
    writePlugin(join(profileDir, 'node_modules'), options.profileVersion ?? '0.6.0', 'profile');
  }
  const env = {
    ...process.env,
    DSH_PROFILE_DIR: profileDir,
    PLUGIN_NAME: PLUGIN_NAME,
    FIXTURE_PROBE_FAIL: options.probeFailure ? '1' : '0',
  };
  return {
    root,
    modules,
    hostRoot,
    entry,
    run,
    profileDir,
    env,
    dsh: { command: process.execPath, prefix: [entry], source: 'fixture' },
  };
}

function resolveFromHost(fixture: Fixture, entry: string): string {
  return execFileSync(process.execPath, [entry], {
    cwd: fixture.run,
    env: fixture.env,
    encoding: 'utf8',
  }).trim();
}

function sourceSnapshot(fixture: Fixture): Record<string, string> {
  const files = [
    join(fixture.hostRoot, 'package.json'),
    join(fixture.hostRoot, 'lib', 'bin.js'),
    join(fixture.modules, 'fixture-dep', 'package.json'),
    join(fixture.modules, 'fixture-dep', 'index.js'),
    join(fixture.modules, ...PLUGIN_NAME.split('/'), 'package.json'),
    join(fixture.modules, ...PLUGIN_NAME.split('/'), 'index.js'),
    join(fixture.modules, 'unrelated-tool', 'package.json'),
    join(fixture.modules, 'unrelated-tool', 'index.js'),
  ];
  return Object.fromEntries(files.filter(existsSync).map((file) => [file, readFileSync(file, 'utf8')]));
}

async function cleanup(fixture: Fixture): Promise<void> {
  try {
    await removeQuietly(fixture.run);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

afterAll(async () => {
  await pruneArtifactRoot();
});

describe('npm host isolation', () => {
  test('a clean host reuses the npm entry without copying', async () => {
    const fixture = makeFixture();
    try {
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      expect(result.host.isolated).toBe(false);
      expect(result.host.anchor).toBe('verified-clean');
      expect(result.host.tempRoot).toBeUndefined();
      expect(result.host.prefix).toEqual([fixture.entry]);
      expect(readdirSync(fixture.run).filter((name) => name.startsWith('host-'))).toEqual([]);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a same-version package earlier than the profile is detected and isolated', async () => {
    const fixture = makeFixture({ oldVersion: '0.6.0' });
    try {
      expect(resolveFromHost(fixture, fixture.entry)).toContain('global');
      const before = await inspectHostShadowing(join(fixture.hostRoot, 'package.json'), PLUGIN_NAME);
      expect(before.status).toBe('conflict');
      expect(before.candidates[0]?.version).toBe('0.6.0');
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      expect(result.host.isolated).toBe(true);
      expect(result.host.anchor).toBe('isolated');
      if (result.host.tempRoot === undefined) throw new Error('missing temporary host root');
      expect(resolveFromHost(fixture, result.host.prefix[0])).toContain('profile');
      const isolatedPackageJson = join(result.host.tempRoot, 'node_modules', ...HOST_NAME.split('/'), 'package.json');
      expect(existsSync(isolatedPackageJson)).toBe(true);
      const after = await inspectHostShadowing(isolatedPackageJson, PLUGIN_NAME);
      expect(after.status).toBe('clean');
    } finally {
      await cleanup(fixture);
    }
  });

  test('a different-version package earlier than the profile is detected and isolated', async () => {
    const fixture = makeFixture({ oldVersion: '0.5.0' });
    try {
      expect(resolveFromHost(fixture, fixture.entry)).toContain('0.5.0 global');
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      expect(result.host.isolated).toBe(true);
      expect(result.host.anchor).toBe('isolated');
      expect(resolveFromHost(fixture, result.host.prefix[0])).toContain('0.6.0 profile');
    } finally {
      await cleanup(fixture);
    }
  });

  test('an unrelated sibling in the outer node_modules is not linked', async () => {
    const fixture = makeFixture({ oldVersion: '0.6.0', unrelatedSibling: true });
    try {
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      expect(result.host.anchor).toBe('isolated');
      if (result.host.tempRoot === undefined) throw new Error('missing temporary host root');
      const privateModules = join(result.host.tempRoot, 'node_modules');
      expect(existsSync(join(privateModules, 'fixture-dep', 'package.json'))).toBe(true);
      expect(existsSync(join(privateModules, 'unrelated-tool'))).toBe(false);
      expect(existsSync(join(privateModules, ...PLUGIN_NAME.split('/')))).toBe(false);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a conflict that survives isolation is rejected', async () => {
    const fixture = makeFixture({ oldVersion: '0.6.0' });
    try {
      writePlugin(join(fixture.run, 'node_modules'), '0.5.0', 'ancestor');
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected isolation to fail');
      expect(result.message).toContain('同名包');
    } finally {
      await cleanup(fixture);
    }
  });

  test('an isolated --version probe failure reports only its fixed stage and exit code', async () => {
    const fixture = makeFixture({ oldVersion: '0.6.0', probeFailure: true });
    try {
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected the isolated probe to fail');
      expect(result.message).toContain('--version');
      expect(result.message).toContain('退出码 7');
      expect(result.message).not.toContain(PROBE_SENTINEL);
      expect(result.message).not.toContain(fixture.run);
      expect(result.message).not.toContain(fixture.profileDir);
    } finally {
      await cleanup(fixture);
    }
  });

  test('fixture env overrides a polluted FIXTURE_PROBE_FAIL value', async () => {
    vi.stubEnv('FIXTURE_PROBE_FAIL', '1');
    try {
      const fixture = makeFixture({ oldVersion: '0.6.0' });
      try {
        expect(fixture.env.FIXTURE_PROBE_FAIL).toBe('0');
        const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
        if (!result.ok) throw new Error(result.message);
        expect(result.host.anchor).toBe('isolated');
      } finally {
        await cleanup(fixture);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  const shadowCases: ReadonlyArray<readonly [string, NonNullable<FixtureOptions['globalManifest']>]> = [
    ['wrong-name manifest', 'wrong-name'],
    ['broken manifest', 'broken'],
    ['directory named package.json', 'directory'],
  ];

  test.each(shadowCases)('a %s in the plugin slot is treated as a shadow', async (_label, globalManifest) => {
    const fixture = makeFixture({ globalManifest });
    try {
      const before = await inspectHostShadowing(join(fixture.hostRoot, 'package.json'), PLUGIN_NAME);
      expect(before.status).toBe('conflict');
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      expect(result.host.anchor).toBe('isolated');
      expect(result.host.isolated).toBe(true);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a profile candidate is read by name and version without comparing the repository version', async () => {
    const fixture = makeFixture({ profileVersion: '9.9.9' });
    try {
      const result = await readPluginCandidate(fixture.profileDir, PLUGIN_NAME);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.message);
      expect(result.name).toBe(PLUGIN_NAME);
      expect(result.version).toBe('9.9.9');
    } finally {
      await cleanup(fixture);
    }
  });

  test('a missing profile candidate is not verified', async () => {
    const fixture = makeFixture({ profilePlugin: false });
    try {
      const result = await readPluginCandidate(fixture.profileDir, PLUGIN_NAME);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a missing candidate');
      expect(result.message).toContain('候选');
    } finally {
      await cleanup(fixture);
    }
  });

  test('a missing dependency outside the private modules is not verified', async () => {
    const fixture = makeFixture({ oldVersion: '0.6.0', missingDependency: true });
    try {
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected the isolated entry to fail');
      expect(result.message).toContain('fixture-dep');
      expect(result.message).toContain('无法从私有目录或外层解析');
    } finally {
      await cleanup(fixture);
    }
  });

  test('removal leaves the source host and user dependencies intact', async () => {
    const fixture = makeFixture({ oldVersion: '0.5.0' });
    try {
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      const before = sourceSnapshot(fixture);
      await removeQuietly(fixture.run);
      expect(existsSync(fixture.run)).toBe(false);
      expect(sourceSnapshot(fixture)).toEqual(before);
    } finally {
      await cleanup(fixture);
    }
  });

  test('fixture cleanup removes its root and rethrows when run cleanup fails', async () => {
    const fixture = makeFixture();
    const originalRun = fixture.run;
    fixture.run = join(fixture.root, 'outside-run');
    try {
      await expect(cleanup(fixture)).rejects.toThrow('拒绝访问');
      expect(existsSync(fixture.root)).toBe(false);
    } finally {
      fixture.run = originalRun;
      await cleanup(fixture);
    }
  });

  test('a configured DSH_BIN keeps its original entry and does not claim an anchor check', async () => {
    const fixture = makeFixture({ oldVersion: '0.6.0' });
    try {
      const configured: ResolvedDsh = { command: fixture.entry, prefix: [], source: 'DSH_BIN' };
      const result = await prepareDshHost(configured, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      expect(result.host.isolated).toBe(false);
      expect(result.host.anchor).toBe('unverified');
      expect(result.host.prefix).toEqual([]);
      expect(result.evidence.join('\n')).toContain('未核验');
      expect(npmHostLayoutOf(configured)).toBeUndefined();
    } finally {
      await cleanup(fixture);
    }
  });
});
