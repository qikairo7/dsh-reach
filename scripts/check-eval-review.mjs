#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WRAPPER = join(ROOT, 'scripts', 'eval-review.mjs');
const VARIABLE = 'DSH_REACH_EVAL_DIR';

function runWrapper(value, args = []) {
  const env = { ...process.env };
  delete env[VARIABLE];
  if (value !== null) env[VARIABLE] = value;
  return spawnSync(process.execPath, [WRAPPER, ...args], { env, encoding: 'utf8' });
}

function missingPath() {
  return join(tmpdir(), `eval-review-absent-${process.pid}-${Date.now()}`);
}

function c567MissingVariableIsRefused() {
  const result = runWrapper(null);
  assert.equal(result.status, 1, `没设环境变量时应退出码 1，实得 ${String(result.status)}`);
  assert.ok(result.stderr.includes(VARIABLE), `报错要点名 ${VARIABLE}，实得 ${JSON.stringify(result.stderr)}`);
  assert.equal(result.stdout, '', '没设环境变量时不该有任何正常输出');
  return `没设 ${VARIABLE} 时报错点名变量并退出码 1，一个字节都不转发`;
}

function c568MissingTargetIsRefused() {
  const absent = missingPath();
  const missing = runWrapper(absent);
  assert.equal(missing.status, 1, `目录不存在时应退出码 1，实得 ${String(missing.status)}`);
  assert.ok(missing.stderr.includes(VARIABLE) && missing.stderr.includes(absent), '报错要点名变量与那个路径');
  const empty = mkdtempSync(join(tmpdir(), 'eval-review-empty-'));
  try {
    const bare = runWrapper(empty);
    assert.equal(bare.status, 1, `目录里没有 run.mjs 时应退出码 1，实得 ${String(bare.status)}`);
    assert.ok(bare.stderr.includes('run.mjs'), '报错要点名缺的是 run.mjs');
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
  return '目录不存在或目录里没有 run.mjs 都报错点名并退出码 1';
}

function c569ArgumentsAndExitCodePassThrough() {
  const directory = mkdtempSync(join(tmpdir(), 'eval-review-run-'));
  try {
    writeFileSync(
      join(directory, 'run.mjs'),
      ['console.log(JSON.stringify(process.argv.slice(2)));', 'process.exit(process.argv[2] === "--fail" ? 7 : 0);', ''].join('\n'),
    );
    const forwarded = runWrapper(directory, ['--list', '--case', 'E09']);
    assert.equal(forwarded.status, 0, `正常跑完应透传退出码 0，实得 ${String(forwarded.status)}`);
    assert.deepEqual(JSON.parse(forwarded.stdout), ['--list', '--case', 'E09'], '参数要原样转发给 run.mjs');
    const failed = runWrapper(directory, ['--fail']);
    assert.equal(failed.status, 7, `run.mjs 的退出码应透传，实得 ${String(failed.status)}`);
    return '参数原样转发给 <DIR>/run.mjs，stdout 照常透出，退出码原样透传';
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const CHECKS = [
  ['C567', c567MissingVariableIsRefused],
  ['C568', c568MissingTargetIsRefused],
  ['C569', c569ArgumentsAndExitCodePassThrough],
];

let passed = 0;
let failed = 0;
for (const [id, body] of CHECKS) {
  try {
    const detail = body();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
