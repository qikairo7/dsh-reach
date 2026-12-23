import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChecks } from '../../scripts/gates-lib.ts';

const cases = `
import { existsSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const trace = (name) => join(import.meta.dirname, '..', name);
const names = ['fetch-private-blocked', 'fetch-url-policy', 'auto-quality-parallel'];
const timeout = existsSync(trace('timeout'));
const interrupt = existsSync(trace('interrupt'));
const timers = new Map();
let nextTimer = 0;
function advanceTimers(ms) {
  const deadline = Date.now() + ms;
  for (const [id, timer] of [...timers]) {
    if (timer.at > deadline) continue;
    timers.delete(id);
    timer.callback(...timer.args);
  }
}
if (process.env.REPLAY_PARENT && timeout) {
  globalThis.setTimeout = (callback, ms = 0, ...args) => {
    const id = ++nextTimer;
    timers.set(id, { callback, at: Date.now() + Number(ms), args });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };
}
if (process.env.REPLAY_PARENT && (timeout || interrupt)) {
  const watch = setInterval(() => {
    if (!existsSync(trace(names[0]))) return;
    clearInterval(watch);
    if (interrupt) process.emit('SIGTERM');
    else advanceTimers(60000);
  }, 10);
  watch.unref();
}
const entries = names.map((name, index) => ({
  name,
  async run() {
    const root = process.cwd();
    if (root !== tmpdir() || root !== homedir()) throw new Error('shared home or temp');
    if (Object.keys(process.env).some((key) => /^(GITHUB_|ACTIONS_|RUNNER_|NODE_OPTIONS|REPLAY_PARENT)/iu.test(key))) {
      throw new Error('parent environment leaked');
    }
    writeFileSync('local', name, { flag: 'wx' });
    writeFileSync(trace(name), JSON.stringify({ pid: process.pid, root }), { flag: 'wx' });
    if (index === 0 && (timeout || interrupt)) await delay(1500);
    if (existsSync(trace('pair')) && index < 2) {
      const until = Date.now() + 5000;
      while (!existsSync(trace(names[1 - index])) && Date.now() < until) await delay(10);
      if (!existsSync(trace(names[1 - index]))) throw new Error('no overlap');
      if (index === 0 && existsSync(trace('miss'))) await delay(150);
    }
    if (index === 0 && existsSync(trace('miss'))) await fetch('https://replay-guard.invalid/miss');
    if (index === 0 && existsSync(trace('crash'))) process.exit(7);
    return [];
  },
}));
export function casesFor() { return entries; }
export default entries;
`;

const compiled = import.meta.url.endsWith('.js');
const ext = compiled ? '.js' : '.ts';
const loader = compiled ? '' : import.meta.resolve('tsx');

interface ReplayTrace {
  pid: number;
  root: string;
}

function replay(args: readonly string[], flags: readonly string[], status: number, counts: string) {
  const root = mkdtempSync(join(tmpdir(), 'replay-contract-'));
  try {
    const lib = join(root, 'lib');
    const temp = join(root, 'temp');
    const output = join(root, 'output');
    mkdirSync(lib);
    mkdirSync(temp);
    writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
    for (const file of [`replay${ext}`, `lib/run${ext}`]) copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
    const writeFixture = (name: string, source: string) => {
      writeFileSync(join(lib, `${name}.mjs`), source);
      writeFileSync(join(lib, `${name}${ext}`), `export * from './${name}.mjs';`);
    };
    writeFixture('offline-guard', `export * from ${JSON.stringify(new URL(`../lib/offline-guard${ext}`, import.meta.url).href)};`);
    writeFixture(
      'recorder',
      flags.includes('guard')
        ? `export function installReplay() {} export function verifyReplayGuard() { throw Error('guard'); }`
        : `export * from ${JSON.stringify(new URL(`../lib/recorder${ext}`, import.meta.url).href)};`,
    );
    writeFixture('harness', 'export function createHarness() { return {}; }');
    writeFileSync(join(lib, 'cases.mjs'), cases);
    writeFileSync(join(lib, `cases${ext}`), "export * from './cases.mjs';\nexport { default } from './cases.mjs';");
    for (const flag of flags) writeFileSync(join(root, flag), '');
    const env: NodeJS.ProcessEnv = {
      TMP: temp,
      TEMP: temp,
      TMPDIR: temp,
      GITHUB_OUTPUT: output,
      GITHUB_ENV: output,
      GITHUB_PATH: output,
      REPLAY_PARENT: '1',
      ...(compiled ? {} : { E2E_TSX_LOADER: loader, TSX_DISABLE_CACHE: '1' }),
    };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const entry = `replay${ext}`;
    const result = spawnSync(process.execPath, compiled ? [entry, ...args] : ['--import', loader, entry, ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    });
    assert.equal(result.status, status, result.error?.message ?? result.stderr);
    assert.equal(readFileSync(output, 'utf8'), `e2e_counts=${counts}\n`);
    assert.deepEqual(readdirSync(temp), []);
    const traces = readdirSync(root)
      .filter((name) => /^(?:fetch-|auto-)/u.test(name))
      .map((name): ReplayTrace => {
        const trace: unknown = JSON.parse(readFileSync(join(root, name), 'utf8'));
        assert.ok(trace !== null && typeof trace === 'object', `${name} trace 必须是对象`);
        assert.ok('pid' in trace && typeof trace.pid === 'number', `${name} trace 必须带 pid`);
        assert.ok('root' in trace && typeof trace.root === 'string', `${name} trace 必须带 root`);
        return { pid: trace.pid, root: trace.root };
      });
    const executed = Number(counts.split('/')[1]);
    assert.equal(traces.length, executed);
    assert.equal(new Set(traces.map(({ pid }) => pid)).size, executed);
    assert.equal(new Set(traces.map(({ root }) => root)).size, executed);
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

await runChecks([
  [
    'replay-isolation',
    () => {
      const result = replay(['--jobs=2', 'fetch-', 'url-policy'], ['pair'], 0, '2/2/2');
      assert.match(
        result.stdout,
        /PASS replay-guard.*\nPASS fetch-private-blocked.*\nPASS fetch-url-policy.*\ne2e replay: 2\/2 passed in \d+ms/u,
      );
    },
  ],
  [
    'replay-stop',
    () => {
      const serial = replay(['--jobs=1'], ['miss'], 1, '0/1/3');
      assert.match(serial.stderr, /ReplayMissError/u);
      const parallel = replay(['--jobs=2'], ['pair', 'miss'], 1, '1/2/3');
      assert.match(parallel.stderr, /FAIL fetch-private-blocked/u);
      assert.match(parallel.stdout, /PASS fetch-url-policy/u);
    },
  ],
  [
    'replay-continue',
    () => {
      const loose = replay(['--jobs=1', '--loose', '--keep-going'], ['miss'], 1, '2/3/3');
      assert.match(loose.stderr, /replay missed GET/u);
      assert.doesNotMatch(loose.stderr, /ReplayMissError/u);
      assert.match(replay(['--keep-going'], ['crash'], 1, '2/3/3').stderr, /FAIL fetch-private-blocked/u);
    },
  ],
  [
    'replay-timeout',
    () => {
      assert.match(replay(['--jobs=1'], ['timeout'], 1, '0/1/3').stderr, /FAIL fetch-private-blocked: .*timed out.*60000/u);
    },
  ],
  [
    'replay-interrupt',
    () => {
      assert.match(replay(['--jobs=1', '--keep-going'], ['interrupt'], 143, '0/1/3').stderr, /SIGTERM/u);
    },
  ],
  [
    'replay-no-dispatch',
    () => {
      assert.match(replay([], ['guard'], 1, '0/0/3').stderr, /FAIL replay-guard/u);
      replay(['no-such-case'], [], 2, '0/0/0');
      for (const jobs of ['0', '1.5', 'NaN']) replay([`--jobs=${jobs}`], [], 2, '0/0/0');
    },
  ],
]);
