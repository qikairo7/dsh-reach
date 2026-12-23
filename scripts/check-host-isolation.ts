#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createInvariantRegistry, runChecks } from './gates-lib.ts';
import {
  ARTIFACT_ROOT,
  inspectHostShadowing,
  npmHostLayoutOf,
  prepareDshHost,
  pruneArtifactRoot,
  readPluginCandidate,
  removeQuietly,
} from './verify-live/shared.ts';
import type { ResolvedDsh } from './verify-live/shared.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ACCEPTANCE_RUNNER = join(ROOT, 'scripts', 'acceptance-run.ts');
const VERIFY_LIVE = join(ROOT, 'scripts', 'verify-live.ts');
const TSX = import.meta.resolve('tsx');
const PLUGIN_NAME = '@qikairo7/dsh-reach';
const HOST_NAME = '@deepseek-ai/dsh';
const PROBE_SENTINEL = 'synthetic-private-probe-sentinel-29';
const HOST_VERSION = '0.3.0-rc.4';
const PROFILE_VERSION = '0.9.0';

const HOST_BIN_SOURCE = [
  "import { createRequire } from 'node:module';",
  "import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "import { dirname, join } from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  "import http from 'node:http';",
  "import { value } from 'fixture-dep';",
  'const hostRoot = join(dirname(fileURLToPath(import.meta.url)), "..");',
  'const hostManifest = JSON.parse(readFileSync(join(hostRoot, "package.json"), "utf8"));',
  'const args = process.argv.slice(2);',
  'const probeMarker = join(dirname(fileURLToPath(import.meta.url)), "probe-fail");',
  'if (args.includes("--version")) {',
  '  if (process.env.FIXTURE_PROBE_FAIL === "1" || existsSync(probeMarker)) {',
  '    process.stdout.write(' + JSON.stringify(PROBE_SENTINEL) + ');',
  '    process.stderr.write(' + JSON.stringify(PROBE_SENTINEL) + ');',
  '    process.exit(7);',
  '  }',
  '  console.log(hostManifest.version);',
  '  process.exit(0);',
  '}',
  'const pluginName = ' + JSON.stringify(PLUGIN_NAME) + ';',
  'if (args[0] === "plugin") {',
  '  const profileDir = process.env.DSH_PROFILE_DIR || "";',
  '  const target = join(profileDir, "node_modules", ...pluginName.split("/"));',
  '  mkdirSync(target, { recursive: true });',
  '  writeFileSync(join(target, "package.json"), JSON.stringify({ name: pluginName, version: ' +
    JSON.stringify(PROFILE_VERSION) +
    ', type: "module", _fixtureSource: "profile" }));',
  '  writeFileSync(join(target, "index.js"), ' + JSON.stringify(`export const version = ${JSON.stringify(PROFILE_VERSION)};\n`) + ');',
  '  console.log("fixture plugin add " + value);',
  '  process.exit(0);',
  '}',
  'const hostRequire = createRequire(join(hostRoot, "package.json"));',
  'const paths = hostRequire.resolve.paths(pluginName) || [];',
  'const found = paths.find((path) => existsSync(join(path, pluginName, "package.json")));',
  'const manifestPath = found !== undefined ? join(found, pluginName, "package.json") : join(process.env.DSH_PROFILE_DIR || "", "node_modules", ...pluginName.split("/"), "package.json");',
  'const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));',
  'if (args[0] !== "web") {',
  '  console.log([manifest.name, manifest.version, manifest._fixtureSource || "unknown", value].join(" "));',
  '  process.exit(0);',
  '}',
  'if (args[0] === "web") {',
  '  console.log("fixture-host entry=" + process.argv[1]);',
  '  console.log("fixture-host plugin=" + manifestPath);',
  '  console.log("fixture-host pluginSource=" + (manifest._fixtureSource || "unknown") + " version=" + manifest.version + " dep=" + value);',
  '  const server = http.createServer((request, response) => {',
  '    response.writeHead(200, { "content-type": "text/plain" });',
  '    response.end("fixture host ready");',
  '  });',
  '  server.listen(0, "127.0.0.1", () => {',
  '    const address = server.address();',
  '    console.log("dsh web: http://127.0.0.1:" + address.port);',
  '  });',
  '  setInterval(() => {}, 1000);',
  '} else {',
  '  process.exit(2);',
  '}',
].join('\n');

const FAKE_PNPM_SOURCE = [
  "const fs = require('node:fs');",
  'const log = process.env.FAKE_PNPM_LOG;',
  'if (log) fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");',
  'process.exit(0);',
].join('\n');

interface FixtureOptions {
  readonly oldVersion?: string;
  readonly profilePlugin?: boolean;
  readonly profileVersion?: string;
  readonly missingDependency?: boolean;
  readonly unrelatedSibling?: boolean;
  readonly globalManifest?: 'wrong-name' | 'broken' | 'directory';
  readonly probeFailure?: boolean;
}

interface Fixture {
  readonly root: string;
  readonly shimDir: string;
  readonly binDir: string;
  readonly modules: string;
  readonly hostRoot: string;
  readonly entry: string;
  readonly run: string;
  readonly profileDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly dsh: ResolvedDsh;
  readonly packagePath: string;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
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
  const shimDir = join(root, 'npm');
  const binDir = join(root, 'bin');
  const modules = join(shimDir, 'node_modules');
  const hostRoot = join(modules, ...HOST_NAME.split('/'));
  const entry = join(hostRoot, 'lib', 'bin.js');
  mkdirSync(join(hostRoot, 'lib'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeJson(join(hostRoot, 'package.json'), {
    name: HOST_NAME,
    version: HOST_VERSION,
    type: 'module',
    dependencies: { 'fixture-dep': '1.0.0' },
  });
  writeFileSync(entry, HOST_BIN_SOURCE);
  if (options.probeFailure === true) writeFileSync(join(hostRoot, 'lib', 'probe-fail'), '1');
  if (options.missingDependency !== true) {
    writeJson(join(modules, 'fixture-dep', 'package.json'), {
      name: 'fixture-dep',
      version: '1.0.0',
      main: './index.js',
      type: 'module',
    });
    writeFileSync(join(modules, 'fixture-dep', 'index.js'), 'export const value = "dependency-ok";\n');
  }
  if (options.unrelatedSibling === true) {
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
  writeFileSync(join(shimDir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh'), '@echo off\n');
  writeFileSync(join(binDir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '@echo off\n');
  const fakePnpmPath = join(binDir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  mkdirSync(dirname(fakePnpmPath), { recursive: true });
  writeFileSync(fakePnpmPath, FAKE_PNPM_SOURCE);
  const run = mkdtempSync(join(ARTIFACT_ROOT, 'p29-a-host-'));
  const profileDir = join(run, 'home', 'profiles', 'web');
  mkdirSync(profileDir, { recursive: true });
  if (options.profilePlugin !== false) {
    writePlugin(join(profileDir, 'node_modules'), options.profileVersion ?? PROFILE_VERSION, 'profile');
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_PROFILE_DIR: profileDir,
    FIXTURE_PROBE_FAIL: options.probeFailure === true ? '1' : '0',
  };
  const packagePath = join(root, 'fixture-package.tgz');
  writeFileSync(packagePath, 'synthetic package archive\n');
  return {
    root,
    shimDir,
    binDir,
    modules,
    hostRoot,
    entry,
    run,
    profileDir,
    env,
    dsh: { command: process.execPath, prefix: [entry], source: 'fixture' },
    packagePath,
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

function cleanupFixture(fixture: Fixture): void {
  rmSync(fixture.root, { recursive: true, force: true });
}

async function cleanupRun(fixture: Fixture): Promise<void> {
  try {
    await removeQuietly(fixture.run);
  } finally {
    cleanupFixture(fixture);
  }
}

async function cleanHostReusesNpmEntry(): Promise<string> {
  const fixture = makeFixture();
  try {
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    if (!result.ok) throw new Error(result.message);
    assert.equal(result.host.isolated, false, 'clean host must not be copied');
    assert.equal(result.host.anchor, 'verified-clean', 'clean host must claim a verified anchor');
    assert.equal(result.host.tempRoot, undefined, 'clean host must not allocate a temp root');
    assert.deepEqual(result.host.prefix, [fixture.entry], 'clean host must reuse the npm entry');
    assert.deepEqual(
      readdirSync(fixture.run).filter((name) => name.startsWith('host-')),
      [],
      'clean host must not create an isolated copy',
    );
    return 'anchor=verified-clean';
  } finally {
    await cleanupRun(fixture);
  }
}

async function shadowEarlierThanProfileIsIsolated(): Promise<string> {
  const observed: string[] = [];
  const cases: readonly (readonly [string, string, string])[] = [
    ['same-version', PROFILE_VERSION, 'profile'],
    ['different-version', '0.5.0', 'profile'],
  ];
  for (const [label, oldVersion, expected] of cases) {
    const fixture = makeFixture({ oldVersion });
    try {
      assert.ok(resolveFromHost(fixture, fixture.entry).includes('global'), 'fixture must resolve the outer shadow first');
      const before = await inspectHostShadowing(join(fixture.hostRoot, 'package.json'), PLUGIN_NAME);
      assert.equal(before.status, 'conflict', `${label} shadow must be reported as a conflict`);
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      assert.equal(result.host.isolated, true, `${label} shadow must force isolation`);
      assert.equal(result.host.anchor, 'isolated', `${label} shadow must not claim a clean anchor`);
      assert.ok(result.host.tempRoot !== undefined, 'isolated host must expose its temp root');
      assert.ok(resolveFromHost(fixture, result.host.prefix[0]).includes(expected), 'isolated entry must resolve the profile candidate');
      const isolatedPackageJson = join(result.host.tempRoot, 'node_modules', ...HOST_NAME.split('/'), 'package.json');
      assert.equal(existsSync(isolatedPackageJson), true, 'isolated host must copy package.json');
      const after = await inspectHostShadowing(isolatedPackageJson, PLUGIN_NAME);
      assert.equal(after.status, 'clean', 'isolated entry must not see the outer shadow');
      observed.push(`${label}=${after.status}`);
    } finally {
      await cleanupRun(fixture);
    }
  }
  return observed.join('; ');
}

async function unrelatedSiblingIsNotLinked(): Promise<string> {
  const fixture = makeFixture({ oldVersion: PROFILE_VERSION, unrelatedSibling: true });
  try {
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    if (!result.ok) throw new Error(result.message);
    assert.equal(result.host.anchor, 'isolated');
    assert.ok(result.host.tempRoot !== undefined, 'missing temporary host root');
    const privateModules = join(result.host.tempRoot, 'node_modules');
    assert.equal(existsSync(join(privateModules, 'fixture-dep', 'package.json')), true, 'declared dependency must be linked');
    assert.equal(existsSync(join(privateModules, 'unrelated-tool')), false, 'unrelated sibling must not be linked');
    assert.equal(existsSync(join(privateModules, ...PLUGIN_NAME.split('/'))), false, 'plugin slot must not be linked');
    return 'private dependency only';
  } finally {
    await cleanupRun(fixture);
  }
}

async function conflictSurvivingIsolationIsRejected(): Promise<string> {
  const fixture = makeFixture({ oldVersion: PROFILE_VERSION });
  try {
    writePlugin(join(fixture.run, 'node_modules'), '0.5.0', 'ancestor');
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    assert.equal(result.ok, false, 'isolation must fail when the shadow survives');
    if (result.ok) throw new Error('expected isolation to fail');
    assert.match(result.message, /同名包/u);
    return result.message;
  } finally {
    await cleanupRun(fixture);
  }
}

async function probeFailureIsRedacted(): Promise<string> {
  const fixture = makeFixture({ oldVersion: PROFILE_VERSION, probeFailure: true });
  try {
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    assert.equal(result.ok, false, 'failed probe must not verify');
    if (result.ok) throw new Error('expected the isolated probe to fail');
    assert.match(result.message, /--version/u);
    assert.match(result.message, /退出码 7/u);
    assert.equal(result.message.includes(PROBE_SENTINEL), false, 'probe output must not leak');
    assert.equal(result.message.includes(fixture.run), false, 'run path must not leak');
    assert.equal(result.message.includes(fixture.profileDir), false, 'profile path must not leak');
    return result.message;
  } finally {
    await cleanupRun(fixture);
  }
}

async function passedEnvControlsTheProbe(): Promise<string> {
  const fixture = makeFixture({ oldVersion: PROFILE_VERSION });
  const previous = process.env.FIXTURE_PROBE_FAIL;
  process.env.FIXTURE_PROBE_FAIL = '1';
  try {
    assert.equal(fixture.env.FIXTURE_PROBE_FAIL, '0', 'fixture env must override polluted ambient value');
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    if (!result.ok) throw new Error(`probe must use the passed env, not ambient process env: ${result.message}`);
    assert.equal(result.host.anchor, 'isolated');
    return 'passed env wins over ambient FIXTURE_PROBE_FAIL';
  } finally {
    if (previous === undefined) delete process.env.FIXTURE_PROBE_FAIL;
    else process.env.FIXTURE_PROBE_FAIL = previous;
    await cleanupRun(fixture);
  }
}

async function shadowManifestFormsAreDetected(): Promise<string> {
  const observed: string[] = [];
  const forms: readonly ('wrong-name' | 'broken' | 'directory')[] = ['wrong-name', 'broken', 'directory'];
  for (const form of forms) {
    const fixture = makeFixture({ globalManifest: form });
    try {
      const before = await inspectHostShadowing(join(fixture.hostRoot, 'package.json'), PLUGIN_NAME);
      assert.equal(before.status, 'conflict', `${form} manifest in the plugin slot must be a shadow`);
      const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
      if (!result.ok) throw new Error(result.message);
      assert.equal(result.host.anchor, 'isolated', `${form} shadow must isolate`);
      assert.equal(result.host.isolated, true);
      observed.push(`${form}=conflict`);
    } finally {
      await cleanupRun(fixture);
    }
  }
  return observed.join('; ');
}

async function profileCandidateReadByNameAndVersion(): Promise<string> {
  const fixture = makeFixture({ profileVersion: '9.9.9' });
  try {
    const result = await readPluginCandidate(fixture.profileDir, PLUGIN_NAME);
    if (!result.ok) throw new Error(result.message);
    assert.equal(result.name, PLUGIN_NAME);
    assert.equal(result.version, '9.9.9');
    return `${result.name}@${result.version}`;
  } finally {
    await cleanupRun(fixture);
  }
}

async function missingProfileCandidateIsNotVerified(): Promise<string> {
  const fixture = makeFixture({ profilePlugin: false });
  try {
    const result = await readPluginCandidate(fixture.profileDir, PLUGIN_NAME);
    assert.equal(result.ok, false, 'missing candidate must not verify');
    if (result.ok) throw new Error('expected a missing candidate');
    assert.match(result.message, /候选/u);
    return result.message;
  } finally {
    await cleanupRun(fixture);
  }
}

async function missingDeclaredDependencyIsNotVerified(): Promise<string> {
  const fixture = makeFixture({ oldVersion: PROFILE_VERSION, missingDependency: true });
  try {
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    assert.equal(result.ok, false, 'missing declared dependency must not verify');
    if (result.ok) throw new Error('expected the isolated entry to fail');
    assert.match(result.message, /fixture-dep/u);
    assert.match(result.message, /无法从私有目录或外层解析/u);
    return result.message;
  } finally {
    await cleanupRun(fixture);
  }
}

async function removalPreservesSourceHostAndDependencies(): Promise<string> {
  const fixture = makeFixture({ oldVersion: '0.5.0' });
  try {
    const result = await prepareDshHost(fixture.dsh, PLUGIN_NAME, fixture.run, fixture.env);
    if (!result.ok) throw new Error(result.message);
    const before = sourceSnapshot(fixture);
    await removeQuietly(fixture.run);
    assert.equal(existsSync(fixture.run), false, 'run directory must be removed');
    assert.deepEqual(sourceSnapshot(fixture), before, 'source host and user dependencies must stay intact');
    const outside = join(fixture.root, 'outside-run');
    mkdirSync(outside);
    let rejected = '';
    try {
      await removeQuietly(outside);
    } catch (error) {
      assert.ok(error instanceof Error);
      rejected = error.message;
    }
    assert.match(rejected, /拒绝访问/u);
    assert.equal(existsSync(outside), true, 'paths outside the artifact root must not be removed');
    return rejected;
  } finally {
    cleanupFixture(fixture);
  }
}

async function configuredDshBinKeepsEntryUnverified(): Promise<string> {
  const fixture = makeFixture({ oldVersion: PROFILE_VERSION });
  try {
    const configured: ResolvedDsh = { command: fixture.entry, prefix: [], source: 'DSH_BIN' };
    const result = await prepareDshHost(configured, PLUGIN_NAME, fixture.run, fixture.env);
    if (!result.ok) throw new Error(result.message);
    assert.equal(result.host.isolated, false);
    assert.equal(result.host.anchor, 'unverified', 'configured DSH_BIN must not claim an anchor check');
    assert.deepEqual(result.host.prefix, []);
    assert.ok(result.evidence.join('\n').includes('未核验'), 'DSH_BIN evidence must say unverified');
    assert.equal(npmHostLayoutOf(configured), undefined, 'DSH_BIN must not map to an npm host layout');
    return result.host.anchor;
  } finally {
    await cleanupRun(fixture);
  }
}

interface PublicFixture extends Fixture {
  readonly ledgerDir: string;
  readonly publicEnv: NodeJS.ProcessEnv;
}

function withPublicEntry(fixture: Fixture): PublicFixture {
  const ledgerDir = join(fixture.root, 'ledger');
  const publicEnv: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toLowerCase() === 'path') continue;
    if (name === 'DSH_BIN' || name === 'PNPM_BIN' || name === 'DSH_PROFILE_DIR' || name === 'NODE_OPTIONS') continue;
    publicEnv[name] = value;
  }
  publicEnv.PATH = [fixture.shimDir, fixture.binDir, process.env.PATH ?? ''].join(delimiter);
  publicEnv.FAKE_PNPM_LOG = join(fixture.root, 'pnpm-calls.log');
  return { ...fixture, ledgerDir, publicEnv };
}

interface PublicObservation {
  readonly acceptanceStatus: number | null;
  readonly acceptanceStderr: string;
  readonly attemptLog: string;
  readonly ledger: unknown;
  readonly session: Record<string, unknown> | undefined;
  readonly webLog: string;
  readonly runEntries: readonly string[];
  readonly hostEntry: string;
  readonly privateDepLinked: boolean;
  readonly unrelatedLinked: boolean;
  readonly pluginSlotLinked: boolean;
  readonly teardownStatus: number | null;
  readonly teardownStdout: string;
  readonly artifactExists: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJsonRecord(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(isRecord(parsed), `${path} must hold a JSON object`);
  return parsed;
}

async function runPublicScenario(
  label: string,
  options: FixtureOptions,
  prepare: (fixture: PublicFixture, claim: string) => void = () => undefined,
): Promise<PublicObservation> {
  const fixture = withPublicEntry(makeFixture(options));
  const claim = `p29-a-${label}-${Math.random().toString(36).slice(2, 8)}`;
  prepare(fixture, claim);
  try {
    const acceptance = spawnSync(
      process.execPath,
      [
        '--import',
        TSX,
        ACCEPTANCE_RUNNER,
        '--ledger',
        fixture.ledgerDir,
        '--claim',
        claim,
        '--timeout-ms',
        '120000',
        '--',
        process.execPath,
        '--import',
        TSX,
        VERIFY_LIVE,
        '--live',
        '--package',
        fixture.packagePath,
        '--claim',
        claim,
      ],
      { cwd: ROOT, env: fixture.publicEnv, encoding: 'utf8', timeout: 180_000 },
    );
    const attemptLogPath = join(fixture.ledgerDir, `${claim}.attempt-1.log`);
    const attemptLog = existsSync(attemptLogPath) ? readFileSync(attemptLogPath, 'utf8') : '';
    const ledger = readJsonRecord(join(fixture.ledgerDir, `${claim}.json`));
    const artifact = join(ARTIFACT_ROOT, claim);
    const run = join(artifact, 'run');
    const sessionPath = join(artifact, 'session.json');
    const session = readJsonRecord(sessionPath);
    const runEntries = existsSync(run) ? readdirSync(run) : [];
    const webLogPath = typeof session?.logPath === 'string' ? session.logPath : '';
    const webLog = webLogPath !== '' && existsSync(webLogPath) ? readFileSync(webLogPath, 'utf8') : '';
    const hostDir = runEntries.find((name) => name.startsWith('host-'));
    const privateModules = hostDir === undefined ? undefined : join(run, hostDir, 'node_modules');
    const privateDepLinked = privateModules !== undefined && existsSync(join(privateModules, 'fixture-dep', 'package.json'));
    const unrelatedLinked = privateModules !== undefined && existsSync(join(privateModules, 'unrelated-tool'));
    const pluginSlotLinked = privateModules !== undefined && existsSync(join(privateModules, ...PLUGIN_NAME.split('/')));
    let teardownStatus: number | null = null;
    let teardownStdout = '';
    if (existsSync(sessionPath)) {
      const teardown = spawnSync(process.execPath, ['--import', TSX, VERIFY_LIVE, '--teardown', sessionPath], {
        cwd: ROOT,
        env: fixture.publicEnv,
        encoding: 'utf8',
        timeout: 60_000,
      });
      teardownStatus = teardown.status;
      teardownStdout = teardown.stdout;
    }
    const artifactExists = existsSync(artifact);
    return {
      acceptanceStatus: acceptance.status,
      acceptanceStderr: acceptance.stderr,
      attemptLog,
      ledger,
      session,
      webLog,
      runEntries,
      hostEntry: fixture.entry,
      privateDepLinked,
      unrelatedLinked,
      pluginSlotLinked,
      teardownStatus,
      teardownStdout,
      artifactExists,
    };
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

function ledgerExitCode(ledger: unknown): number | undefined {
  if (typeof ledger !== 'object' || ledger === null || !('attempts' in ledger)) return undefined;
  const attempts = ledger.attempts;
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  const first = attempts[0];
  if (typeof first !== 'object' || first === null || !('exitCode' in first)) return undefined;
  return typeof first.exitCode === 'number' ? first.exitCode : undefined;
}

async function publicEntryCleanHostReusesEntry(): Promise<string> {
  const observation = await runPublicScenario('clean', { unrelatedSibling: true });
  assert.equal(
    observation.acceptanceStatus,
    1,
    `verify-live ready exits 2 so acceptance records a failed attempt: ${observation.acceptanceStderr}`,
  );
  assert.equal(ledgerExitCode(observation.ledger), 2, 'verify-live must stop at INCONCLUSIVE after ready');
  assert.match(observation.attemptLog, /INCONCLUSIVE/u);
  assert.match(observation.attemptLog, /宿主安装锚点已核验：未发现先于 profile 的同名包，复用原入口/u);
  assert.ok(observation.session !== undefined, 'ready session must be written');
  assert.equal(observation.session.dshAnchor, 'verified-clean', 'public entry must report a verified clean anchor');
  assert.match(String(observation.session.dshSource).replaceAll('\\', '/'), /\/npm\/dsh(?:\.cmd)?$/u);
  assert.deepEqual(
    observation.runEntries.filter((name) => name.startsWith('host-')),
    [],
    'clean host must not copy the host',
  );
  assert.ok(observation.webLog.includes('fixture-host pluginSource=profile'), 'plugin must resolve from the profile candidate');
  assert.equal(observation.webLog.includes('fixture-host pluginSource=global'), false, 'global shadow must not be used');
  const cleanEntryLine = observation.webLog.split('\n').find((line) => line.startsWith('fixture-host entry='));
  assert.ok(cleanEntryLine !== undefined, 'web log must record the running entry');
  assert.equal(
    resolve(cleanEntryLine.slice('fixture-host entry='.length).trim()),
    resolve(observation.hostEntry),
    'clean host must run the original npm entry',
  );
  assert.equal(observation.teardownStatus, 0, `teardown must verify cleanup: ${observation.teardownStdout}`);
  assert.match(observation.teardownStdout, /VERIFIED/u);
  assert.equal(observation.artifactExists, false, 'teardown must remove the artifact directory');
  return 'anchor=verified-clean teardown=VERIFIED';
}

async function publicEntryShadowHostIsIsolated(): Promise<string> {
  const observation = await runPublicScenario('shadow', { oldVersion: PROFILE_VERSION, unrelatedSibling: true });
  assert.equal(observation.acceptanceStatus, 1, observation.acceptanceStderr);
  assert.equal(ledgerExitCode(observation.ledger), 2, 'verify-live must stop at INCONCLUSIVE after ready');
  assert.match(observation.attemptLog, /发现先于 profile 的同名包，已复制宿主 package\.json 与 lib 并用私有 node_modules 隔离入口/u);
  assert.ok(observation.session !== undefined, 'ready session must be written');
  assert.equal(observation.session.dshAnchor, 'isolated', 'public entry must isolate a shadowed host');
  assert.equal(typeof observation.session.tempDir, 'string', 'session must record the temp run dir');
  const hostDir = observation.runEntries.find((name) => name.startsWith('host-'));
  assert.ok(hostDir !== undefined, 'isolated host must live under the run directory');
  const tempDir = String(observation.session.tempDir);
  assert.equal(observation.privateDepLinked, true, 'declared dependency must be linked privately');
  assert.equal(observation.unrelatedLinked, false, 'unrelated sibling must not be linked');
  assert.equal(observation.pluginSlotLinked, false, 'plugin slot must not be linked');
  const entryLine = observation.webLog.split('\n').find((line) => line.startsWith('fixture-host entry='));
  assert.ok(entryLine !== undefined, 'web log must record the running entry');
  const runningEntry = entryLine.slice('fixture-host entry='.length).trim();
  assert.equal(
    resolve(runningEntry),
    resolve(tempDir, hostDir, 'node_modules', ...HOST_NAME.split('/'), 'lib', 'bin.js'),
    'the running entry must be the isolated copy',
  );
  assert.ok(observation.webLog.includes('fixture-host pluginSource=profile'), 'isolated host must resolve the profile plugin');
  assert.equal(observation.webLog.includes('fixture-host pluginSource=global'), false, 'isolated host must not resolve the outer shadow');
  assert.equal(observation.teardownStatus, 0, `teardown must verify cleanup: ${observation.teardownStdout}`);
  assert.match(observation.teardownStdout, /VERIFIED/u);
  assert.equal(observation.artifactExists, false, 'teardown must remove the artifact directory');
  return `anchor=isolated entry=${hostDir} pluginSource=profile`;
}

async function publicEntryProbeFailureIsRedacted(): Promise<string> {
  const observation = await runPublicScenario('probe', { oldVersion: PROFILE_VERSION, probeFailure: true });
  assert.equal(observation.acceptanceStatus, 1, observation.acceptanceStderr);
  assert.equal(ledgerExitCode(observation.ledger), 2, 'failed probe must finish INCONCLUSIVE');
  assert.match(observation.attemptLog, /--version/u);
  assert.match(observation.attemptLog, /退出码 7/u);
  assert.equal(observation.attemptLog.includes(PROBE_SENTINEL), false, 'probe output must not leak through acceptance logs');
  assert.equal(observation.attemptLog.includes('dsh-reach-host-isolation-'), false, 'fixture root path must not leak');
  assert.equal(observation.session, undefined, 'failed probe must not write a ready session');
  assert.equal(observation.artifactExists, false, 'liveFailure must clean the artifact directory');
  return 'probe failure reported as --version exit 7 without sentinel or paths';
}

async function publicEntryConflictSurvivingIsolationIsRejected(): Promise<string> {
  let preparedClaim = '';
  const observation = await runPublicScenario('conflict', { oldVersion: PROFILE_VERSION }, (_fixture, claim) => {
    preparedClaim = claim;
    writePlugin(join(ARTIFACT_ROOT, claim, 'run', 'node_modules'), '0.5.0', 'ancestor');
  });
  assert.equal(observation.acceptanceStatus, 1, observation.acceptanceStderr);
  assert.equal(ledgerExitCode(observation.ledger), 2, 'surviving shadow must finish INCONCLUSIVE');
  assert.match(observation.attemptLog, /同名包/u);
  assert.match(observation.attemptLog, /隔离后的临时入口仍能找到同名包，未验证/u);
  assert.equal(observation.session, undefined, 'rejected host must not write a ready session');
  assert.equal(observation.artifactExists, false, 'liveFailure must clean the artifact directory');
  assert.ok(preparedClaim !== '', 'conflict scenario must pre-create an ancestor shadow');
  return 'surviving shadow rejected before ready';
}

const registry = createInvariantRegistry();

registry.invariant('host-isolation-clean-host-reuses-entry', cleanHostReusesNpmEntry);
registry.invariant('host-isolation-shadow-earlier-than-profile', shadowEarlierThanProfileIsIsolated);
registry.invariant('host-isolation-unrelated-sibling-not-linked', unrelatedSiblingIsNotLinked);
registry.invariant('host-isolation-conflict-surviving-rejected', conflictSurvivingIsolationIsRejected);
registry.invariant('host-isolation-probe-failure-redacted', probeFailureIsRedacted);
registry.invariant('host-isolation-passed-env-controls-probe', passedEnvControlsTheProbe);
registry.invariant('host-isolation-shadow-manifest-forms', shadowManifestFormsAreDetected);
registry.invariant('host-isolation-profile-candidate-read', profileCandidateReadByNameAndVersion);
registry.invariant('host-isolation-missing-profile-candidate', missingProfileCandidateIsNotVerified);
registry.invariant('host-isolation-missing-declared-dependency', missingDeclaredDependencyIsNotVerified);
registry.invariant('host-isolation-removal-preserves-source', removalPreservesSourceHostAndDependencies);
registry.invariant('host-isolation-dsh-bin-unverified', configuredDshBinKeepsEntryUnverified);
registry.invariant('host-isolation-public-entry-clean', publicEntryCleanHostReusesEntry);
registry.invariant('host-isolation-public-entry-shadow', publicEntryShadowHostIsIsolated);
registry.invariant('host-isolation-public-entry-probe-failure', publicEntryProbeFailureIsRedacted);
registry.invariant('host-isolation-public-entry-conflict', publicEntryConflictSurvivingIsolationIsRejected);

try {
  await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
} finally {
  await pruneArtifactRoot();
}
