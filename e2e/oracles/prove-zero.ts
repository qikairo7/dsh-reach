#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { policies } from './zero-cases.ts';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function runZero(action: string, target: string, spec: string, args: string[]) {
  const result = spawnSync(process.env.ZERO_BIN ?? 'zero', ['--experimental=prove', action, '--target', target, '--spec', spec, ...args], {
    encoding: 'utf8',
    timeout: 60000,
  });
  if (result.error && 'code' in result.error && result.error.code === 'ENOENT') {
    throw new Error('未找到 Zero。请安装 Zero 并将它加入 PATH，或用 ZERO_BIN 指定可执行文件。', { cause: result.error });
  }
  if (result.error) throw result.error;
  return result;
}

function zero(action: string, target: string, spec: string, args: string[], refute = false) {
  const result = runZero(action, target, spec, args);
  assert.equal(result.status, refute ? 1 : 0, result.stderr || result.stdout.slice(0, 500));
  const output: unknown = JSON.parse(result.stdout);
  assert(record(output));
  assert.equal(output.target, target);
  assert.equal(output.ok, !refute);
  return output;
}

function verifyIntent(id: string, target: string, spec: string) {
  const result = runZero('spec-fmt', target, spec, []);
  assert.equal(result.status, 0, result.stderr);
  const expected = [
    'spec (zerolang-spec-v1)',
    id === 'fast-search' ? 'params: fallbacks: u32' : 'params: available: u32, mode: u32, sources: u32',
    'returns: attempts: u32',
    'frame: priv_stack = [rsp0 - 0, rsp0)',
    ...(id === 'fast-search'
      ? ['ensures[0]: (result.attempts == (if (fallbacks == 0) then 1 else 2))']
      : [
          'requires[0]: (available <= 1)',
          'requires[1]: (mode <= 2)',
          'ensures[0]: (result.attempts == (if (available == 0) then 0 else (if (mode == 0) then 1 else (if (mode == 1) then 2 else (if (sources <= 1) then 1 else (if (sources == 2) then 2 else 3))))))',
        ]),
  ];
  const actual = result.stdout
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/\s+/gu, ' '));
  assert.deepEqual(actual, expected, 'Zero specification differs from the reviewed request limits: ' + id + ' ' + target);
}

function prove(target: string, spec: string, hex: string, refute = false) {
  const args = ['--hex', hex, '--solver', 'z3', '--mode', 'functional'];
  if (target === 'wasm32') args.push('--func', 'limit');
  const receipt = zero('prove', target, spec, args, refute);
  assert.equal(receipt.schema, 'zerolang-proof-receipt-v2');
  assert.equal(receipt.proof_mode, 'functional');
  assert.equal(receipt.solver, 'z3');
  assert.equal(receipt.verdict, refute ? 'REFUTED' : 'PROVED');
  const vcs: unknown = receipt.vcs;
  assert(Array.isArray(vcs) && vcs.length >= 2);
  const conditions: unknown[] = vcs;
  assert(conditions.every(record));
  assert.equal(conditions.filter((vc) => vc.kind === 'non_vacuity' && vc.status === 'sat').length, 1);
  assert(conditions.some((vc) => vc.kind === 'proof'));
  for (const condition of conditions) {
    if (condition.kind === 'non_vacuity') assert.equal(condition.status, 'sat');
    else assert.equal(condition.status, refute ? 'sat' : 'unsat');
  }
  console.log(hex.split(/[\\/]/u).at(-1), receipt.verdict, 'solver=z3', 'mode=functional');
}

const mutations = new Map([
  ['fast-search:wasm32', { before: '41 02 20', after: '41 03 20', fault: 'increase both fast search limits by one' }],
  ['fast-search:linux-x86_64', { before: '0f 95 c0', after: '0f 94 c0', fault: 'reverse the zero fallback condition' }],
  ['cloud-fetch:wasm32', { before: '41 03 20 02', after: '41 04 20 02', fault: 'raise the quality limit from three to four' }],
  ['cloud-fetch:linux-x86_64', { before: 'b8 03 00', after: 'b8 04 00', fault: 'raise the quality limit from three to four' }],
]);

const directory = mkdtempSync(join(tmpdir(), 'dsh-reach-zero-'));
try {
  for (const policy of policies) {
    const folder = join('proofs', 'zero', policy.id);
    const spec = join(folder, 'spec.json');
    const cases = join(directory, policy.id + '.json');
    writeFileSync(cases, JSON.stringify({ cases: policy.cases }));
    const invalid = join(directory, policy.id + '-invalid.json');
    const wrong = policy.cases.flatMap(({ name, inputs, expected }) =>
      [0, 1, 2, 3, 4, 4294967295]
        .filter((attempts) => attempts !== expected.attempts)
        .map((attempts) => ({ name: name + '-wrong-' + attempts, inputs, expected: { attempts } })),
    );
    writeFileSync(invalid, JSON.stringify({ cases: wrong }));
    console.log(policy.id, policy.cases.length, 'cases', wrong.length, 'wrong results');
    for (const target of ['linux-x86_64', 'wasm32']) {
      verifyIntent(policy.id, target, spec);
      const shape = zero('spec-check', target, spec, []);
      assert.equal(shape.schema, 'zerolang-spec-v1');
      assert.equal(shape.ensures, 1);
      const evaluation = zero('spec-eval', target, spec, ['--cases', cases]);
      assert.equal(evaluation.total, policy.cases.length);
      assert.equal(evaluation.passed, policy.cases.length);
      assert.equal(evaluation.failed, 0);
      const rejected = zero('spec-eval', target, spec, ['--cases', invalid], true);
      assert.equal(rejected.failed, wrong.length);
      assert.equal(rejected.passed, 0);
      const failures: unknown = rejected.cases;
      assert(Array.isArray(failures) && failures.length === wrong.length);
      assert(failures.every((failure: unknown) => record(failure) && failure.code === 'ensures-failed'));
      const path = join(folder, target + '.hex');
      prove(target, spec, path);
      const mutation = mutations.get(policy.id + ':' + target);
      assert(mutation, 'missing mutation for ' + policy.id + ' ' + target);
      const { before, after, fault } = mutation;
      const original = readFileSync(path, 'utf8');
      assert.equal(original.split(before).length, 2, 'expected one mutation site to ' + fault);
      const mutant = original.replace(before, after);
      assert.notEqual(mutant, original);
      const bad = join(directory, policy.id + '-' + target + '-wrong.hex');
      writeFileSync(bad, mutant);
      console.log(policy.id, target, fault);
      prove(target, spec, bad, true);
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
