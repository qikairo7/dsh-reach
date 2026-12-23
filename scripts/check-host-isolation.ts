#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createInvariantRegistry, runChecks } from './gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ACCEPTANCE_RUNNER = join(ROOT, 'scripts', 'acceptance-run.ts');
const VERIFY_LIVE = join(ROOT, 'scripts', 'verify-live.ts');
const TSX = import.meta.resolve('tsx');
const ARTIFACT_ROOT = join(tmpdir(), 'dsh-reach-verify');
const PLUGIN_NAME = '@qikairo7/dsh-reach';
const HOST_NAME = '@deepseek-ai/dsh';
const PLUGIN_PARTS = PLUGIN_NAME.split('/');
const PROBE_SENTINEL = 'synthetic-private-probe-sentinel-29';
const PROBE_ENV_FILE = 'fixture-probe-env.json';
const HOST_VERSION = '0.3.0-rc.4';
const PROFILE_VERSION = '0.9.0';
const PROBE_FAIL_EXIT = 7;
const PROBE_NO_HOME_EXIT = 8;
const STRIPPED_ENV = ['PATH', 'DSH_BIN', 'PNPM_BIN', 'DSH_HOME', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'NODE_OPTIONS', 'FIXTURE_PROBE_FAIL'];
const FAKE_PNPM_SOURCE = [
  "const fs = require('node:fs');",
  'const log = process.env.FAKE_PNPM_LOG;',
  'if (log) fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");',
  'process.exit(0);',
].join('\n');

function hostBinSource(profileVersion: string, probeExitCode: number, writesCandidate: boolean): string {
  return [
    "import { createRequire } from 'node:module';",
    "import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
    "import { dirname, join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "import http from 'node:http';",
    "import { value } from 'fixture-dep';",
    'const hostRoot = join(dirname(fileURLToPath(import.meta.url)), "..");',
    'const hostManifest = JSON.parse(readFileSync(join(hostRoot, "package.json"), "utf8"));',
    'const args = process.argv.slice(2);',
    'const pluginName = ' + JSON.stringify(PLUGIN_NAME) + ';',
    'const profileDir = process.env.DSH_PROFILE_DIR || "";',
    'const pluginTarget = join(profileDir, "node_modules", ...pluginName.split("/"));',
    'const probeMarker = join(dirname(fileURLToPath(import.meta.url)), "probe-fail");',
    'if (args.includes("--version")) {',
    '  const home = process.env.DSH_HOME || "";',
    '  if (home !== "") {',
    '    writeFileSync(join(home, ' +
      JSON.stringify(PROBE_ENV_FILE) +
      '), JSON.stringify({ entry: process.argv[1], DSH_HOME: home, DSH_PROFILE_DIR: profileDir, USERPROFILE: process.env.USERPROFILE || "", TEMP: process.env.TEMP || "", FIXTURE_PROBE_FAIL: process.env.FIXTURE_PROBE_FAIL || "" }));',
    '  }',
    '  if (home === "" || profileDir === "") {',
    '    console.error("fixture probe needs the isolated DSH_HOME and DSH_PROFILE_DIR");',
    '    process.exit(' + String(PROBE_NO_HOME_EXIT) + ');',
    '  }',
    '  if (process.env.FIXTURE_PROBE_FAIL === "1" || existsSync(probeMarker)) {',
    '    process.stdout.write(' + JSON.stringify(PROBE_SENTINEL) + ');',
    '    process.stderr.write(' + JSON.stringify(PROBE_SENTINEL) + ' + "\\n" + hostRoot + "\\n" + profileDir + "\\n");',
    '    process.exit(' + String(probeExitCode) + ');',
    '  }',
    '  console.log(hostManifest.version);',
    '  process.exit(0);',
    '}',
    'if (args[0] === "plugin") {',
    ...(writesCandidate
      ? [
          '  mkdirSync(pluginTarget, { recursive: true });',
          '  writeFileSync(join(pluginTarget, "package.json"), JSON.stringify({ name: pluginName, version: ' +
            JSON.stringify(profileVersion) +
            ', type: "module", _fixtureSource: "profile" }));',
          '  writeFileSync(join(pluginTarget, "index.js"), ' +
            JSON.stringify(`export const version = ${JSON.stringify(profileVersion)};\n`) +
            ');',
          '  console.log("fixture plugin add " + value);',
        ]
      : ['  console.log("fixture plugin add skipped the candidate " + value);']),
    '  process.exit(0);',
    '}',
    'const hostRequire = createRequire(join(hostRoot, "package.json"));',
    'const paths = hostRequire.resolve.paths(pluginName) || [];',
    'const found = paths.find((path) => existsSync(join(path, pluginName, "package.json")));',
    'const manifestPath = found !== undefined ? join(found, pluginName, "package.json") : join(profileDir, "node_modules", ...pluginName.split("/"), "package.json");',
    'const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));',
    'if (args[0] !== "web") {',
    '  console.log([manifest.name, manifest.version, manifest._fixtureSource || "unknown", value].join(" "));',
    '  process.exit(0);',
    '}',
    'console.log("fixture-host entry=" + process.argv[1]);',
    'console.log("fixture-host plugin=" + manifestPath);',
    'console.log("fixture-host pluginSource=" + (manifest._fixtureSource || "unknown") + " version=" + manifest.version + " dep=" + value);',
    'const server = http.createServer((request, response) => {',
    '  response.writeHead(200, { "content-type": "text/plain" });',
    '  response.end("fixture host ready");',
    '});',
    'server.listen(0, "127.0.0.1", () => {',
    '  console.log("dsh web: http://127.0.0.1:" + server.address().port);',
    '});',
    'setInterval(() => {}, 1000);',
  ].join('\n');
}

function configuredPluginSource(profileVersion: string): string {
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const pluginName = ' + JSON.stringify(PLUGIN_NAME) + ';',
    'const target = path.join(process.env.DSH_PROFILE_DIR || "", "node_modules", ...pluginName.split("/"));',
    'fs.mkdirSync(target, { recursive: true });',
    'fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ name: pluginName, version: ' +
      JSON.stringify(profileVersion) +
      ', type: "module", _fixtureSource: "configured" }));',
    'fs.writeFileSync(path.join(target, "index.js"), ' +
      JSON.stringify(`export const version = ${JSON.stringify(profileVersion)};\n`) +
      ');',
    'console.log("fixture plugin add configured");',
  ].join('\n');
}

function configuredWebSource(): string {
  return [
    "const fs = require('node:fs');",
    "const http = require('node:http');",
    "const path = require('node:path');",
    'const pluginName = ' + JSON.stringify(PLUGIN_NAME) + ';',
    'const manifestPath = path.join(process.env.DSH_PROFILE_DIR || "", "node_modules", ...pluginName.split("/"), "package.json");',
    'const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));',
    'console.log("fixture-host entry=" + process.argv[1]);',
    'console.log("fixture-host main=" + __filename);',
    'console.log("fixture-host plugin=" + manifestPath);',
    'console.log("fixture-host pluginSource=" + (manifest._fixtureSource || "unknown") + " version=" + manifest.version + " dep=configured");',
    'const server = http.createServer((request, response) => {',
    '  response.writeHead(200, { "content-type": "text/plain" });',
    '  response.end("fixture host ready");',
    '});',
    'server.listen(0, "127.0.0.1", () => {',
    '  console.log("dsh web: http://127.0.0.1:" + server.address().port);',
    '});',
    'setInterval(() => {}, 1000);',
  ].join('\n');
}

interface FixtureOptions {
  readonly shadowVersion?: string;
  readonly shadowManifest?: 'wrong-name' | 'broken' | 'directory';
  readonly shadowBesidePnpm?: boolean;
  readonly profileVersion?: string;
  readonly missingDependency?: boolean;
  readonly unrelatedSibling?: boolean;
  readonly probeFailure?: boolean;
  readonly probeExitCode?: number;
  readonly pluginAddSkipsCandidate?: boolean;
  readonly configuredDshBin?: boolean;
  readonly ambient?: Readonly<Record<string, string>>;
}

interface PrepareTarget {
  readonly fixture: Fixture;
  readonly claim: string;
  readonly artifactDir: string;
  readonly runDir: string;
}

interface ScenarioOptions extends FixtureOptions {
  readonly prepare?: (target: PrepareTarget) => void;
}

interface Fixture {
  readonly root: string;
  readonly ledgerDir: string;
  readonly shimDir: string;
  readonly binDir: string;
  readonly modules: string;
  readonly entry: string;
  readonly packagePath: string;
  readonly profileVersion: string;
  readonly publicEnv: NodeJS.ProcessEnv;
  readonly sourceBefore: Record<string, string>;
}

interface FixtureDirs {
  readonly root: string;
  readonly shimDir: string;
  readonly binDir: string;
}

interface AttemptRecord {
  readonly attempt: number;
  readonly exitCode: number | null;
  readonly status: string;
  readonly timedOut: boolean;
}

interface PublicObservation {
  readonly label: string;
  readonly claim: string;
  readonly fixture: Fixture;
  readonly artifactDir: string;
  readonly runDir: string;
  readonly acceptanceStatus: number | null;
  readonly acceptanceStderr: string;
  readonly attemptLog: string;
  readonly attempt: AttemptRecord | undefined;
  readonly session: Record<string, unknown> | undefined;
  readonly homeDir: string;
  readonly webLog: string;
  readonly pluginAddLog: string;
  readonly pnpmCalls: readonly string[];
  readonly runEntries: readonly string[];
  readonly isolatedHostDir: string | undefined;
  readonly isolatedPackageJson: string | undefined;
  readonly probeEnv: Record<string, unknown> | undefined;
  readonly candidateManifest: Record<string, unknown> | undefined;
  readonly privateDepLinked: boolean;
  readonly privateDepIsLink: boolean;
  readonly privateDepTarget: string;
  readonly unrelatedLinked: boolean;
  readonly pluginSlotLinked: boolean;
  readonly sourceAfter: Record<string, string>;
  readonly teardownStatus: number | null;
  readonly teardownStdout: string;
  readonly artifactExists: boolean;
  readonly sourceAfterTeardown: Record<string, string>;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writePlugin(modules: string, version: string, source: string): void {
  const packageDir = join(modules, ...PLUGIN_PARTS);
  writeJson(join(packageDir, 'package.json'), {
    name: PLUGIN_NAME,
    version,
    type: 'module',
    _fixtureSource: source,
  });
  writeFileSync(join(packageDir, 'index.js'), `export const version = ${JSON.stringify(version)};\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function readJsonRecord(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(isRecord(parsed), `${path} must hold a JSON object`);
  return parsed;
}

function readTextIfExist(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function readPnpmCalls(path: string): string[] {
  if (!existsSync(path)) return [];
  const calls: string[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const parsed: unknown = JSON.parse(line);
    assert.ok(isStringArray(parsed), `the fake pnpm must log argument arrays: ${line}`);
    calls.push(parsed.join(' '));
  }
  return calls;
}

function readAttempt(ledger: Record<string, unknown> | undefined): AttemptRecord | undefined {
  const attempts = ledger?.attempts;
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  const first: unknown = attempts[0];
  if (!isRecord(first)) return undefined;
  return {
    attempt: typeof first.attempt === 'number' ? first.attempt : Number.NaN,
    exitCode: typeof first.exitCode === 'number' ? first.exitCode : null,
    status: typeof first.status === 'string' ? first.status : '',
    timedOut: first.timedOut === true,
  };
}

function treeSnapshot(root: string, dir: string, snapshot: Record<string, string> = {}): Record<string, string> {
  if (!existsSync(dir)) return snapshot;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) treeSnapshot(root, full, snapshot);
    else if (entry.isFile()) snapshot[relative(root, full).replaceAll('\\', '/')] = readFileSync(full, 'utf8');
  }
  return snapshot;
}

function sourceSnapshot(dirs: FixtureDirs): Record<string, string> {
  return { ...treeSnapshot(dirs.root, dirs.shimDir), ...treeSnapshot(dirs.root, dirs.binDir) };
}

function publicEnvironment(dirs: FixtureDirs, options: FixtureOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toLowerCase() === 'path' || STRIPPED_ENV.includes(name)) continue;
    env[name] = value;
  }
  env.PATH = [dirs.shimDir, dirs.binDir, process.env.PATH ?? ''].join(delimiter);
  env.FAKE_PNPM_LOG = join(dirs.root, 'pnpm-calls.log');
  if (options.configuredDshBin === true) env.DSH_BIN = process.execPath;
  for (const [name, value] of Object.entries(options.ambient ?? {})) env[name] = value;
  return env;
}

function makeFixture(options: FixtureOptions): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-host-isolation-'));
  const shimDir = join(root, 'npm');
  const binDir = join(root, 'bin');
  const modules = join(shimDir, 'node_modules');
  const hostRoot = join(modules, ...HOST_NAME.split('/'));
  const entry = join(hostRoot, 'lib', 'bin.js');
  const profileVersion = options.profileVersion ?? PROFILE_VERSION;
  mkdirSync(join(hostRoot, 'lib'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeJson(join(hostRoot, 'package.json'), {
    name: HOST_NAME,
    version: HOST_VERSION,
    type: 'module',
    dependencies: { 'fixture-dep': '1.0.0' },
  });
  writeFileSync(entry, hostBinSource(profileVersion, options.probeExitCode ?? PROBE_FAIL_EXIT, options.pluginAddSkipsCandidate !== true));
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
  const shadowDir = join(modules, ...PLUGIN_PARTS);
  if (options.shadowManifest === 'wrong-name') {
    writeJson(join(shadowDir, 'package.json'), {
      name: '@fixture/other',
      version: '0.5.0',
      type: 'module',
      _fixtureSource: 'global',
    });
    writeFileSync(join(shadowDir, 'index.js'), 'export const version = "0.5.0";\n');
  } else if (options.shadowManifest === 'broken') {
    mkdirSync(shadowDir, { recursive: true });
    writeFileSync(join(shadowDir, 'package.json'), '{broken');
  } else if (options.shadowManifest === 'directory') {
    mkdirSync(join(shadowDir, 'package.json'), { recursive: true });
  } else if (options.shadowVersion !== undefined) {
    writePlugin(modules, options.shadowVersion, 'global');
  }
  if (options.shadowBesidePnpm === true) writePlugin(join(binDir, 'node_modules'), PROFILE_VERSION, 'beside-pnpm');
  writeFileSync(join(shimDir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh'), '@echo off\n');
  writeFileSync(join(binDir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '@echo off\n');
  const fakePnpmPath = join(binDir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  mkdirSync(dirname(fakePnpmPath), { recursive: true });
  writeFileSync(fakePnpmPath, FAKE_PNPM_SOURCE);
  const packagePath = join(root, 'fixture-package.tgz');
  writeFileSync(packagePath, 'synthetic package archive\n');
  const fixture: Fixture = {
    root,
    shimDir,
    binDir,
    ledgerDir: join(root, 'ledger'),
    modules,
    entry,
    packagePath,
    profileVersion,
    publicEnv: publicEnvironment({ root, shimDir, binDir }, options),
    sourceBefore: sourceSnapshot({ root, shimDir, binDir }),
  };
  return fixture;
}

function runPublicScenario(label: string, options: ScenarioOptions): PublicObservation {
  const fixture = makeFixture(options);
  const claim = `p29-a-${label}-${Math.random().toString(36).slice(2, 8)}`;
  const artifactDir = join(ARTIFACT_ROOT, claim);
  const runDir = join(artifactDir, 'run');
  const sessionPath = join(artifactDir, 'session.json');
  if (options.configuredDshBin === true) {
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'plugin.js'), configuredPluginSource(fixture.profileVersion));
    writeFileSync(join(runDir, 'web.js'), configuredWebSource());
  }
  options.prepare?.({ fixture, claim, artifactDir, runDir });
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
  const attempt = readAttempt(readJsonRecord(join(fixture.ledgerDir, `${claim}.json`)));
  const session = readJsonRecord(sessionPath);
  const homeLine = attemptLog.split('\n').find((line) => line.startsWith('DSH_HOME='));
  const homeDir = homeLine === undefined ? '' : homeLine.slice('DSH_HOME='.length).trim();
  const runEntries = existsSync(runDir) ? readdirSync(runDir) : [];
  const logPath = typeof session?.logPath === 'string' ? session.logPath : '';
  const webLog = logPath !== '' && existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  const pluginAddLogPath = join(runDir, 'logs', 'plugin-add.log');
  const pluginAddLog = existsSync(pluginAddLogPath) ? readFileSync(pluginAddLogPath, 'utf8') : '';
  const hostName = runEntries.find((name) => name.startsWith('host-'));
  const isolatedHostDir = hostName === undefined ? undefined : join(runDir, hostName);
  const isolatedPackageJson =
    isolatedHostDir === undefined
      ? undefined
      : readTextIfExist(join(isolatedHostDir, 'node_modules', ...HOST_NAME.split('/'), 'package.json'));
  const probeEnvPath = homeDir === '' ? '' : join(homeDir, PROBE_ENV_FILE);
  const probeEnv = probeEnvPath === '' ? undefined : readJsonRecord(probeEnvPath);
  const candidateManifest = session === undefined ? undefined : readJsonRecord(profileCandidatePath(session));
  const privateDepDir = isolatedHostDir === undefined ? '' : join(isolatedHostDir, 'node_modules', 'fixture-dep');
  const privateDepLinked = privateDepDir !== '' && readTextIfExist(join(privateDepDir, 'package.json')) !== undefined;
  const privateDepIsLink = privateDepDir !== '' && existsSync(privateDepDir) && lstatSync(privateDepDir).isSymbolicLink();
  const privateDepTarget = privateDepIsLink ? realpathSync(privateDepDir) : '';
  const unrelatedLinked = isolatedHostDir !== undefined && existsSync(join(isolatedHostDir, 'node_modules', 'unrelated-tool'));
  const pluginSlotLinked = isolatedHostDir !== undefined && existsSync(join(isolatedHostDir, 'node_modules', ...PLUGIN_PARTS));
  const sourceAfter = sourceSnapshot(fixture);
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
  return {
    label,
    claim,
    fixture,
    artifactDir,
    runDir,
    acceptanceStatus: acceptance.status,
    acceptanceStderr: acceptance.stderr,
    attemptLog,
    attempt,
    session,
    homeDir,
    webLog,
    pluginAddLog,
    pnpmCalls: readPnpmCalls(join(fixture.root, 'pnpm-calls.log')),
    runEntries,
    isolatedHostDir,
    isolatedPackageJson,
    probeEnv,
    candidateManifest,
    privateDepLinked,
    privateDepIsLink,
    privateDepTarget,
    unrelatedLinked,
    pluginSlotLinked,
    sourceAfter,
    teardownStatus,
    teardownStdout,
    artifactExists: existsSync(artifactDir),
    sourceAfterTeardown: sourceSnapshot(fixture),
  };
}

function cleanupScenario(observation: PublicObservation): void {
  try {
    rmSync(observation.artifactDir, { recursive: true, force: true });
  } catch {}
  rmSync(observation.fixture.root, { recursive: true, force: true });
}

async function withPublicScenario(
  label: string,
  options: ScenarioOptions,
  body: (observation: PublicObservation) => string,
): Promise<string> {
  const observation = runPublicScenario(label, options);
  try {
    return body(observation);
  } finally {
    cleanupScenario(observation);
  }
}

function assertReady(observation: PublicObservation): Record<string, unknown> {
  const { label } = observation;
  assert.equal(
    observation.acceptanceStatus,
    1,
    `${label}: verify-live ready exits 2, so acceptance-run must record a failed attempt: ${observation.acceptanceStderr}`,
  );
  assert.equal(observation.attempt?.status, 'failed', `${label}: the ledger must record one failed attempt`);
  assert.equal(observation.attempt?.exitCode, 2, `${label}: verify-live must stop at INCONCLUSIVE after ready`);
  assert.match(observation.attemptLog, /原因：实例已就绪，冒烟结果还没跑/u, `${label}: the attempt log must report a ready instance`);
  assert.match(observation.attemptLog, /^INCONCLUSIVE$/mu, `${label}: the attempt log must end INCONCLUSIVE`);
  assert.ok(
    observation.pnpmCalls.some((call) => call.includes('acceptance:preflight')),
    `${label}: the acceptance run must pass through its preflight`,
  );
  assert.ok(
    observation.attemptLog.includes(`产物目录：${observation.artifactDir}`),
    `${label}: the public artifact directory must be the claim under the artifact root`,
  );
  assert.equal(resolve(observation.homeDir), resolve(observation.runDir, 'home'), `${label}: DSH_HOME must sit in the run directory`);
  assert.ok(observation.session !== undefined, `${label}: ready must write the session file`);
  assert.equal(observation.session.artifactDir, observation.artifactDir, `${label}: the session must record the artifact directory`);
  assert.equal(
    resolve(String(observation.session.tempDir)),
    resolve(observation.runDir),
    `${label}: the session must record the run directory`,
  );
  return observation.session;
}

function assertRejected(observation: PublicObservation, verdict: 'INCONCLUSIVE' | 'NOT VERIFIED'): void {
  const { label } = observation;
  assert.equal(
    observation.acceptanceStatus,
    1,
    `${label}: a rejected host exits non-zero, so acceptance-run must record a failed attempt: ${observation.acceptanceStderr}`,
  );
  assert.equal(observation.attempt?.status, 'failed', `${label}: the ledger must record one failed attempt`);
  assert.equal(observation.attempt?.exitCode, verdict === 'INCONCLUSIVE' ? 2 : 1, `${label}: verify-live must finish ${verdict}`);
  assert.match(observation.attemptLog, new RegExp(`^${verdict}$`, 'mu'), `${label}: the attempt log must end ${verdict}`);
  assert.ok(
    observation.pnpmCalls.some((call) => call.includes('acceptance:preflight')),
    `${label}: the acceptance run must pass through its preflight`,
  );
  assert.equal(observation.session, undefined, `${label}: a rejected host must not write a ready session`);
  assert.equal(observation.teardownStatus, null, `${label}: a rejected host leaves nothing to tear down`);
  assert.equal(observation.artifactExists, false, `${label}: liveFailure must clean the artifact directory`);
}

function assertTeardownVerified(observation: PublicObservation): void {
  const { label } = observation;
  assert.equal(observation.teardownStatus, 0, `${label}: teardown must verify cleanup: ${observation.teardownStdout}`);
  assert.match(observation.teardownStdout, /^VERIFIED$/mu, `${label}: teardown must print VERIFIED`);
  assert.match(
    observation.teardownStdout,
    /临时目录：基线 无；处理 已删除；差值 无；阈值 已删除/u,
    `${label}: teardown must remove the run directory`,
  );
  assert.match(
    observation.teardownStdout,
    /产物目录：基线 无；处理 已删除；差值 无；阈值 已删除/u,
    `${label}: teardown must remove the artifact directory`,
  );
  assert.equal(observation.artifactExists, false, `${label}: teardown must remove the artifact directory`);
}

function reasonLine(observation: PublicObservation): string {
  const line = observation.attemptLog.split('\n').find((candidate) => candidate.startsWith('原因：'));
  assert.ok(line !== undefined, `${observation.label}: the attempt log must state a reason: ${observation.attemptLog}`);
  return line.trim();
}

function webLogLine(observation: PublicObservation, prefix: string): string {
  const line = observation.webLog.split('\n').find((candidate) => candidate.startsWith(prefix));
  assert.ok(line !== undefined, `${observation.label}: the web log must record ${prefix}: ${observation.webLog}`);
  return line.slice(prefix.length).trim();
}

function profileCandidatePath(session: Record<string, unknown>): string {
  return join(String(session.profileDir), 'node_modules', ...PLUGIN_PARTS, 'package.json');
}

async function cleanHostReusesTheNpmEntry(): Promise<string> {
  return withPublicScenario('clean', { shadowBesidePnpm: true }, (observation) => {
    const session = assertReady(observation);
    assert.equal(session.dshAnchor, 'verified-clean', 'a same-name package outside the host resolution chain must not trigger isolation');
    assert.match(
      observation.attemptLog,
      /宿主入口：基线 无；处理 宿主安装锚点已核验：未发现先于 profile 的同名包，复用原入口；差值 无；阈值 已核验或明确标为未核验/u,
      'a clean host must reuse the npm entry with a verified anchor',
    );
    assert.equal(observation.isolatedHostDir, undefined, 'a clean host must not be copied');
    assert.equal(session.dshVersion, HOST_VERSION, 'the reused npm entry must answer --version with the host version');
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host entry=')),
      resolve(observation.fixture.entry),
      'a clean host must run the original npm entry',
    );
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host plugin=')),
      resolve(profileCandidatePath(session)),
      'the reused entry must resolve the profile candidate',
    );
    assert.equal(
      observation.webLog.includes('pluginSource=beside-pnpm'),
      false,
      'the package beside pnpm must not shadow the profile candidate',
    );
    assert.deepEqual(
      observation.sourceAfter,
      observation.fixture.sourceBefore,
      'reusing the npm entry must leave the source tree untouched',
    );
    assertTeardownVerified(observation);
    return 'anchor=verified-clean entry=npm';
  });
}

async function shadowEarlierThanProfileIsIsolated(): Promise<string> {
  const cases: readonly (readonly [string, string])[] = [
    ['same-version', PROFILE_VERSION],
    ['different-version', '0.5.0'],
  ];
  const observed: string[] = [];
  for (const [label, shadowVersion] of cases) {
    observed.push(
      await withPublicScenario(`shadow-${label}`, { shadowVersion }, (observation) => {
        const session = assertReady(observation);
        assert.equal(session.dshAnchor, 'isolated', `${label} shadow must force isolation`);
        assert.match(
          observation.attemptLog,
          /宿主入口：基线 无；处理 发现先于 profile 的同名包，已复制宿主 package\.json 与 lib 并用私有 node_modules 隔离入口；差值 无；阈值 已核验或明确标为未核验/u,
          `${label} shadow must be reported as isolated`,
        );
        const hostDir = observation.isolatedHostDir;
        assert.ok(hostDir !== undefined, `${label} shadow must produce one isolated copy`);
        assert.deepEqual(
          observation.runEntries.filter((name) => name.startsWith('host-')),
          [basename(hostDir)],
          'exactly one isolated copy must exist',
        );
        const isolatedHost = join(hostDir, 'node_modules', ...HOST_NAME.split('/'));
        assert.equal(
          observation.isolatedPackageJson,
          observation.fixture.sourceBefore[`npm/node_modules/${HOST_NAME}/package.json`],
          'the isolated package.json must equal the source manifest',
        );
        assert.equal(
          resolve(webLogLine(observation, 'fixture-host entry=')),
          resolve(isolatedHost, 'lib', 'bin.js'),
          'the running entry must be the isolated copy',
        );
        assert.equal(
          resolve(webLogLine(observation, 'fixture-host plugin=')),
          resolve(profileCandidatePath(session)),
          'the isolated entry must resolve the profile candidate',
        );
        assert.match(
          observation.webLog,
          /fixture-host pluginSource=profile version=0\.9\.0/u,
          `${label} shadow must not change the profile candidate`,
        );
        assert.equal(observation.webLog.includes('pluginSource=global'), false, 'the isolated entry must not resolve the outer shadow');
        assert.deepEqual(observation.sourceAfter, observation.fixture.sourceBefore, 'isolation must copy the source host, never move it');
        assertTeardownVerified(observation);
        return `${label}=isolated`;
      }),
    );
  }
  return observed.join('; ');
}

async function unrelatedSiblingIsNotLinked(): Promise<string> {
  return withPublicScenario('sibling', { shadowVersion: PROFILE_VERSION, unrelatedSibling: true }, (observation) => {
    const session = assertReady(observation);
    assert.equal(session.dshAnchor, 'isolated', 'a shadowed host must be isolated before dependencies are linked');
    assert.equal(observation.privateDepLinked, true, 'the declared dependency must be linked into the private node_modules');
    assert.equal(observation.privateDepIsLink, true, 'the declared dependency must be linked, not copied');
    assert.equal(
      observation.privateDepTarget,
      realpathSync(join(observation.fixture.modules, 'fixture-dep')),
      'the private dependency must point at the source dependency',
    );
    assert.equal(observation.unrelatedLinked, false, 'an unrelated sibling package must not be linked');
    assert.equal(observation.pluginSlotLinked, false, 'the plugin slot must not be linked');
    assert.match(observation.webLog, /dep=dependency-ok/u, 'the isolated host must resolve its declared dependency at run time');
    return 'fixture-dep linked by link; unrelated-tool and the plugin slot absent';
  });
}

async function conflictSurvivingIsolationIsRejected(): Promise<string> {
  return withPublicScenario(
    'surviving-directory',
    {
      shadowVersion: PROFILE_VERSION,
      prepare: ({ runDir }) => {
        mkdirSync(join(runDir, 'node_modules', ...PLUGIN_PARTS, 'package.json'), { recursive: true });
      },
    },
    (observation) => {
      assertRejected(observation, 'INCONCLUSIVE');
      assert.equal(
        reasonLine(observation),
        '原因：隔离后的临时入口仍能找到同名包，未验证',
        'a surviving shadow of any manifest form must be rejected',
      );
      assert.equal(observation.attemptLog.includes('探针'), false, 'a surviving shadow must be rejected before the probe runs');
      return 'surviving directory-form shadow rejected before the probe';
    },
  );
}

async function probeFailureIsRedacted(): Promise<string> {
  return withPublicScenario('probe-exit', { shadowVersion: PROFILE_VERSION, probeFailure: true, probeExitCode: 9 }, (observation) => {
    assertRejected(observation, 'INCONCLUSIVE');
    const reason = reasonLine(observation);
    assert.equal(
      reason,
      '原因：隔离入口 --version 探针失败，退出码 9，未验证',
      'a failed probe must report only the stage and its exit code',
    );
    const secrets: readonly (readonly [string, string])[] = [
      ['probe sentinel', PROBE_SENTINEL],
      ['fixture root', observation.fixture.root],
    ];
    for (const [name, secret] of secrets) {
      assert.equal(observation.attemptLog.includes(secret), false, `${name} must not leak into the acceptance log`);
      assert.equal(observation.acceptanceStderr.includes(secret), false, `${name} must not leak into acceptance stderr`);
    }
    assert.doesNotMatch(
      reason,
      /dsh-reach-verify|[\\/]host-|[\\/]profiles[\\/]/u,
      'the reason must not leak the isolated root or the profile path',
    );
    return 'probe failure reported as --version exit 9 without sentinel, isolated root or profile path';
  });
}

async function isolatedEnvControlsTheProbe(): Promise<string> {
  return withPublicScenario('probe-env', { shadowVersion: PROFILE_VERSION, ambient: { FIXTURE_PROBE_FAIL: '1' } }, (observation) => {
    const session = assertReady(observation);
    assert.equal(observation.fixture.publicEnv.FIXTURE_PROBE_FAIL, '1', 'the ambient environment must ask the probe to fail');
    assert.equal(
      session.dshAnchor,
      'isolated',
      'the isolation probe must pass under the isolated environment despite the ambient failure request',
    );
    const probeEnv = observation.probeEnv;
    assert.ok(probeEnv !== undefined, 'the isolation probe must run with the isolated DSH_HOME');
    assert.equal(probeEnv.FIXTURE_PROBE_FAIL, '', 'the ambient FIXTURE_PROBE_FAIL must not reach the probe');
    assert.equal(resolve(String(probeEnv.DSH_HOME)), resolve(observation.runDir, 'home'), 'the probe must see the isolated home');
    assert.equal(resolve(String(probeEnv.DSH_PROFILE_DIR)), resolve(String(session.profileDir)), 'the probe must see the isolated profile');
    assert.equal(
      resolve(String(probeEnv.USERPROFILE)),
      resolve(observation.runDir, 'home'),
      'the probe must see the isolated user profile',
    );
    assert.ok(observation.isolatedHostDir !== undefined, 'the probe must target an isolated copy');
    assert.equal(
      resolve(String(probeEnv.entry)),
      resolve(observation.isolatedHostDir, 'node_modules', ...HOST_NAME.split('/'), 'lib', 'bin.js'),
      'the recorded probe must be the isolated entry',
    );
    assertTeardownVerified(observation);
    return 'probe ran with the isolated env; ambient FIXTURE_PROBE_FAIL ignored';
  });
}

async function shadowManifestFormsAreDetected(): Promise<string> {
  const forms: readonly ('wrong-name' | 'broken' | 'directory')[] = ['wrong-name', 'broken', 'directory'];
  const observed: string[] = [];
  for (const form of forms) {
    observed.push(
      await withPublicScenario(`form-${form}`, { shadowManifest: form }, (observation) => {
        const session = assertReady(observation);
        assert.equal(session.dshAnchor, 'isolated', `${form} manifest in the plugin slot must be treated as a shadow`);
        assert.match(
          observation.attemptLog,
          /发现先于 profile 的同名包，已复制宿主 package\.json 与 lib 并用私有 node_modules 隔离入口/u,
          `${form} manifest must be reported as a shadow`,
        );
        assert.ok(observation.isolatedHostDir !== undefined, `${form} shadow must produce an isolated copy`);
        assert.match(observation.webLog, /fixture-host pluginSource=profile/u, `${form} shadow must not reach the isolated entry`);
        assertTeardownVerified(observation);
        return `${form}=isolated`;
      }),
    );
  }
  return observed.join('; ');
}

async function profileCandidateIsReadByNameAndVersion(): Promise<string> {
  return withPublicScenario('candidate', { profileVersion: '9.9.9' }, (observation) => {
    const session = assertReady(observation);
    assert.match(
      observation.attemptLog,
      /插件候选版本：基线 无；处理 @qikairo7\/dsh-reach@9\.9\.9；差值 无；阈值 名称与版本可读/u,
      'the candidate must be read from the profile by name and version',
    );
    assert.deepEqual(
      observation.candidateManifest,
      { name: PLUGIN_NAME, version: '9.9.9', type: 'module', _fixtureSource: 'profile' },
      'the profile candidate must be the one the host installed',
    );
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host plugin=')),
      resolve(profileCandidatePath(session)),
      'the running host must load that candidate',
    );
    assert.match(
      observation.webLog,
      /fixture-host pluginSource=profile version=9\.9\.9/u,
      'the running host must report the candidate version',
    );
    assert.match(observation.pluginAddLog, /^exit 0$/mu, 'plugin add must succeed before the candidate is read');
    return '@qikairo7/dsh-reach@9.9.9';
  });
}

async function missingProfileCandidateIsNotVerified(): Promise<string> {
  return withPublicScenario('no-candidate', { pluginAddSkipsCandidate: true }, (observation) => {
    assertRejected(observation, 'INCONCLUSIVE');
    assert.equal(
      reasonLine(observation),
      '原因：插件候选清单不可读，未验证',
      'a missing profile candidate must stop the run before the instance starts',
    );
    assert.match(
      observation.attemptLog,
      /fixture plugin add skipped the candidate/u,
      'the fixture must report a successful install without a candidate',
    );
    assert.equal(observation.attemptLog.includes('dsh web:'), false, 'no instance may start without a candidate');
    return 'missing candidate reported as unreadable before the instance starts';
  });
}

async function missingDeclaredDependencyIsNotVerified(): Promise<string> {
  return withPublicScenario('no-dep', { shadowVersion: PROFILE_VERSION, missingDependency: true }, (observation) => {
    assertRejected(observation, 'INCONCLUSIVE');
    assert.equal(
      reasonLine(observation),
      '原因：宿主声明依赖 fixture-dep 无法从私有目录或外层解析，未验证',
      'a missing declared dependency must stop before the probe',
    );
    assert.equal(observation.attemptLog.includes('探针'), false, 'a missing dependency must be rejected before the probe runs');
    return 'fixture-dep reported unresolvable before the probe';
  });
}

async function teardownPreservesTheSourceHost(): Promise<string> {
  return withPublicScenario('teardown', { shadowVersion: '0.5.0', unrelatedSibling: true }, (observation) => {
    const session = assertReady(observation);
    assert.equal(session.dshAnchor, 'isolated', 'the scenario must exercise an isolated copy');
    assert.ok(observation.isolatedHostDir !== undefined, 'the scenario must exercise an isolated copy');
    assert.deepEqual(observation.sourceAfter, observation.fixture.sourceBefore, 'isolation must leave the source host untouched');
    assertTeardownVerified(observation);
    assert.deepEqual(
      observation.sourceAfterTeardown,
      observation.fixture.sourceBefore,
      'teardown must leave the source host and its dependencies intact',
    );
    const outsideDir = join(observation.fixture.root, 'outside');
    mkdirSync(outsideDir, { recursive: true });
    const outsideSession = join(outsideDir, 'session.json');
    writeFileSync(outsideSession, `${JSON.stringify(session, null, 2)}\n`);
    const refused = spawnSync(process.execPath, ['--import', TSX, VERIFY_LIVE, '--teardown', outsideSession], {
      cwd: ROOT,
      env: observation.fixture.publicEnv,
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(
      refused.status,
      1,
      `teardown of a session outside the artifact root must be NOT VERIFIED: ${refused.stdout}${refused.stderr}`,
    );
    assert.match(refused.stdout, /^NOT VERIFIED$/mu, 'an outside session must be refused');
    assert.match(
      refused.stdout,
      /原因：会话路径或主张校验失败，未发送信号、未删除目录：拒绝访问 /u,
      'the refusal must name the access check',
    );
    assert.equal(existsSync(outsideSession), true, 'a session outside the artifact root must survive the refused teardown');
    assert.deepEqual(
      sourceSnapshot(observation.fixture),
      observation.fixture.sourceBefore,
      'a refused teardown must leave the source tree intact',
    );
    return 'teardown VERIFIED with the source intact; outside session refused with 拒绝访问 and kept';
  });
}

async function configuredDshBinStaysUnverified(): Promise<string> {
  return withPublicScenario('dsh-bin', { shadowVersion: PROFILE_VERSION, configuredDshBin: true }, (observation) => {
    const session = assertReady(observation);
    assert.equal(session.dshSource, 'DSH_BIN', 'the configured DSH_BIN must win over the npm shim on PATH');
    assert.equal(session.dshAnchor, 'unverified', 'a configured DSH_BIN must not claim an anchor check');
    assert.match(
      observation.attemptLog,
      /宿主入口：基线 无；处理 宿主安装锚点未核验：DSH_BIN 或非 npm 入口，保留原入口；差值 无；阈值 已核验或明确标为未核验/u,
      'a configured entry must be reported as unverified',
    );
    assert.equal(observation.isolatedHostDir, undefined, 'a configured entry must not be isolated although the npm layout is shadowed');
    assert.match(String(session.dshVersion), /^v\d+\.\d+\.\d+/u, 'the configured command must answer --version itself');
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host entry=')),
      resolve(observation.runDir, 'web'),
      'the configured command must be invoked with the original arguments',
    );
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host main=')),
      resolve(observation.runDir, 'web.js'),
      'the configured command must run the planted entry from the run directory',
    );
    assert.match(observation.webLog, /fixture-host pluginSource=configured/u, 'the configured command must install its own candidate');
    assert.match(observation.pluginAddLog, /fixture plugin add configured/u, 'the configured command must run plugin add itself');
    assertTeardownVerified(observation);
    return 'dshSource=DSH_BIN anchor=unverified';
  });
}

async function publicEntryCleanHostReusesEntry(): Promise<string> {
  return withPublicScenario('public-clean', { unrelatedSibling: true }, (observation) => {
    const session = assertReady(observation);
    assert.equal(session.dshAnchor, 'verified-clean', 'the public entry must report a verified clean anchor');
    assert.match(
      String(session.dshSource).replaceAll('\\', '/'),
      /\/npm\/dsh(?:\.cmd)?$/u,
      'the public entry must resolve dsh from the npm shim on PATH',
    );
    assert.equal(observation.isolatedHostDir, undefined, 'a clean host must not copy the host');
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host entry=')),
      resolve(observation.fixture.entry),
      'a clean host must run the original npm entry',
    );
    assert.match(observation.webLog, /fixture-host pluginSource=profile/u, 'the plugin must resolve from the profile candidate');
    assert.equal(observation.webLog.includes('fixture-host pluginSource=global'), false, 'a global shadow must not be used');
    assertTeardownVerified(observation);
    return 'anchor=verified-clean teardown=VERIFIED';
  });
}

async function publicEntryShadowHostIsIsolated(): Promise<string> {
  return withPublicScenario('public-shadow', { shadowVersion: PROFILE_VERSION, unrelatedSibling: true }, (observation) => {
    const session = assertReady(observation);
    assert.equal(session.dshAnchor, 'isolated', 'the public entry must isolate a shadowed host');
    const hostDir = observation.isolatedHostDir;
    assert.ok(hostDir !== undefined, 'the isolated host must live under the run directory');
    assert.equal(observation.privateDepLinked, true, 'the declared dependency must be linked privately');
    assert.equal(observation.unrelatedLinked, false, 'an unrelated sibling must not be linked');
    assert.equal(observation.pluginSlotLinked, false, 'the plugin slot must not be linked');
    assert.equal(
      resolve(webLogLine(observation, 'fixture-host entry=')),
      resolve(observation.runDir, basename(hostDir), 'node_modules', ...HOST_NAME.split('/'), 'lib', 'bin.js'),
      'the running entry must be the isolated copy',
    );
    assert.match(observation.webLog, /fixture-host pluginSource=profile/u, 'the isolated host must resolve the profile plugin');
    assert.equal(
      observation.webLog.includes('fixture-host pluginSource=global'),
      false,
      'the isolated host must not resolve the outer shadow',
    );
    assertTeardownVerified(observation);
    return `anchor=isolated entry=${basename(hostDir)} pluginSource=profile`;
  });
}

async function publicEntryProbeFailureIsRedacted(): Promise<string> {
  return withPublicScenario('public-probe', { shadowVersion: PROFILE_VERSION, probeFailure: true }, (observation) => {
    assertRejected(observation, 'INCONCLUSIVE');
    assert.equal(
      reasonLine(observation),
      '原因：隔离入口 --version 探针失败，退出码 7，未验证',
      'a failed probe must report the stage and its exit code',
    );
    assert.equal(observation.attemptLog.includes(PROBE_SENTINEL), false, 'probe output must not leak through acceptance logs');
    assert.equal(observation.attemptLog.includes('dsh-reach-host-isolation-'), false, 'fixture root path must not leak');
    return 'probe failure reported as --version exit 7 without sentinel or paths';
  });
}

async function publicEntryConflictSurvivingIsolationIsRejected(): Promise<string> {
  let preparedRunDir = '';
  return withPublicScenario(
    'public-conflict',
    {
      shadowVersion: PROFILE_VERSION,
      prepare: ({ runDir }) => {
        preparedRunDir = runDir;
        writePlugin(join(runDir, 'node_modules'), '0.5.0', 'ancestor');
      },
    },
    (observation) => {
      assertRejected(observation, 'INCONCLUSIVE');
      assert.equal(reasonLine(observation), '原因：隔离后的临时入口仍能找到同名包，未验证', 'a surviving shadow must be rejected');
      assert.ok(preparedRunDir !== '', 'the conflict scenario must pre-create an ancestor shadow');
      assert.equal(preparedRunDir, observation.runDir, 'the ancestor shadow must sit in the run directory');
      return 'surviving shadow rejected before ready';
    },
  );
}

const registry = createInvariantRegistry();

registry.invariant('host-isolation-clean-host-reuses-entry', cleanHostReusesTheNpmEntry);
registry.invariant('host-isolation-shadow-earlier-than-profile', shadowEarlierThanProfileIsIsolated);
registry.invariant('host-isolation-unrelated-sibling-not-linked', unrelatedSiblingIsNotLinked);
registry.invariant('host-isolation-conflict-surviving-rejected', conflictSurvivingIsolationIsRejected);
registry.invariant('host-isolation-probe-failure-redacted', probeFailureIsRedacted);
registry.invariant('host-isolation-passed-env-controls-probe', isolatedEnvControlsTheProbe);
registry.invariant('host-isolation-shadow-manifest-forms', shadowManifestFormsAreDetected);
registry.invariant('host-isolation-profile-candidate-read', profileCandidateIsReadByNameAndVersion);
registry.invariant('host-isolation-missing-profile-candidate', missingProfileCandidateIsNotVerified);
registry.invariant('host-isolation-missing-declared-dependency', missingDeclaredDependencyIsNotVerified);
registry.invariant('host-isolation-removal-preserves-source', teardownPreservesTheSourceHost);
registry.invariant('host-isolation-dsh-bin-unverified', configuredDshBinStaysUnverified);
registry.invariant('host-isolation-public-entry-clean', publicEntryCleanHostReusesEntry);
registry.invariant('host-isolation-public-entry-shadow', publicEntryShadowHostIsIsolated);
registry.invariant('host-isolation-public-entry-probe-failure', publicEntryProbeFailureIsRedacted);
registry.invariant('host-isolation-public-entry-conflict', publicEntryConflictSurvivingIsolationIsRejected);

try {
  await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
} finally {
  try {
    rmdirSync(ARTIFACT_ROOT);
  } catch {}
}
