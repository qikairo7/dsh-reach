import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChecks } from '../../scripts/gates-lib.ts';

const manifest: unknown = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
assert.ok(typeof manifest === 'object' && manifest !== null && 'scripts' in manifest, 'package.json missing scripts');
const { scripts } = manifest;
assert.ok(typeof scripts === 'object' && scripts !== null && 'verify' in scripts, 'package.json missing pnpm verify');
const verifyScriptValue = scripts.verify;
if (typeof verifyScriptValue !== 'string' || verifyScriptValue.length === 0) {
  assert.fail('package.json missing pnpm verify');
}
const verifyScript = verifyScriptValue;
const root = mkdtempSync(join(tmpdir(), 'verify-contract-'));
const pnpm = join(root, 'pnpm.mjs');
const stub = `
const args = process.argv.slice(2);
const [task] = args;
console.log('called ' + args.join(' '));
if (task === process.env.FAIL) process.exit(7);
if (task === process.env.SIGNAL) process.kill(process.pid, 'SIGTERM');
if (task !== process.env.MISSING) {
  if (task === 'check' || task === 'check:invariants') console.log('invariant gates: 1 scripts, 1 passed / 0 failing / 0 skipped in 1 ms');
  if (task === 'e2e') console.log('e2e replay: 1/1 passed in 1ms');
}
`;

function verify(args: readonly string[], expected: readonly string[], status = 0, flags: Readonly<Record<string, string>> = {}) {
  const [node, ...entry] = verifyScript.split(' ');
  assert.equal(node, 'node');
  const result = spawnSync(process.execPath, [...entry, ...args], {
    env: { SystemRoot: process.env.SystemRoot, npm_execpath: pnpm, ...flags },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.ifError(result.error);
  const calls = [...result.stdout.matchAll(/^called (.*)$/gmu)].map((match) => match[1]);
  assert.deepEqual(calls, expected, `${args}: ${result.stdout} ${result.stderr}`);
  assert.equal(result.status, status, `${args}: ${result.stderr}`);
}

try {
  writeFileSync(pnpm, stub);
  await runChecks([
    ['verify-default', () => verify([], ['check', 'e2e'])],
    [
      'verify-single',
      () => {
        for (const task of ['quick', 'check', 'e2e']) verify([task], [task]);
        verify(['verify-live'], ['check:invariants', 'e2e']);
      },
    ],
    [
      'verify-overlap',
      () => {
        verify(['e2e', 'quick', 'verify-live', 'quick', 'check', 'check', 'verify-live'], ['check', 'e2e']);
        verify(['e2e', 'verify-live', 'e2e'], ['check:invariants', 'e2e']);
        verify(['quick', 'verify-live'], ['quick', 'check:invariants', 'e2e']);
        verify(['check', 'verify-live'], ['check', 'e2e']);
        verify(['quick', 'quick'], ['quick']);
      },
    ],
    [
      'verify-stop',
      () => {
        verify([], ['check'], 7, { FAIL: 'check' });
        verify(['verify-live'], ['check:invariants'], 7, { FAIL: 'check:invariants' });
        verify([], ['check'], 1, { SIGNAL: 'check' });
        verify([], ['check', 'e2e'], 7, { FAIL: 'e2e' });
      },
    ],
    [
      'verify-tallies',
      () => {
        verify(['verify-live'], ['check:invariants'], 1, { MISSING: 'check:invariants' });
        verify(['verify-live', 'check'], ['check'], 1, { MISSING: 'check' });
        verify(['verify-live', 'e2e'], ['check:invariants', 'e2e'], 1, { MISSING: 'e2e' });
      },
    ],
    [
      'verify-reject',
      () => {
        for (const arg of ['unknown', 'live', '--live', 'e2e:live', '--loose', '--port']) verify(['quick', arg], [], 2);
      },
    ],
  ]);
} finally {
  rmSync(root, { recursive: true, force: true });
}
