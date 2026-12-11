#!/usr/bin/env node

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHarness, readEnvFile } from './lib/harness.mjs';
import { installRecorder } from './lib/recorder.mjs';
import { select } from './lib/run.mjs';

export function recordEnv(entry, machineEnv, withEnv) {
  if (entry.isolatedEnv === true) return { ...(entry.env ?? {}) };
  const env = withEnv === true ? { ...(entry.env ?? {}), ...machineEnv } : { ...(entry.env ?? {}) };
  if (entry.singleKey === undefined) return env;
  for (const name of Object.keys(env)) if (name.startsWith(`${entry.singleKey}_`)) delete env[name];
  return env;
}

export function recordArgs(argv) {
  return { withEnv: argv.includes('--with-env'), filters: argv.filter((arg) => !arg.startsWith('--')) };
}

const USAGE =
  '用法：node e2e/record.mjs [--with-env] <用例筛选>…\n  筛选参数按用例名的子串匹配，命中任一即录；--help 打印本用法；不带筛选参数不录任何夹具，防止全量重录。';

export function recordStartup(argv) {
  if (argv.includes('--help')) return { usage: true, exitCode: 0 };
  const { withEnv, filters } = recordArgs(argv);
  if (filters.length === 0) return { usage: true, exitCode: 2 };
  return { usage: false, withEnv, filters };
}

export async function main(argv) {
  const startup = recordStartup(argv);
  if (startup.usage) {
    (startup.exitCode === 0 ? console.log : console.error)(USAGE);
    process.exitCode = startup.exitCode;
    return;
  }
  const { withEnv, filters } = startup;
  const machineEnv = withEnv ? readEnvFile() : {};
  const loaded = Object.keys(machineEnv).filter((name) => machineEnv[name].length > 0).length;
  const chosen = select(filters, 'replay');
  if (chosen.length === 0) {
    console.error('e2e record: no replayable case matched the filter');
    process.exitCode = 2;
    return;
  }
  const source = withEnv
    ? `${loaded} machine key(s) read from .env, values never printed`
    : 'keyless, pass --with-env to read keys from .env';
  console.log(`e2e record: ${chosen.length} case(s), ${source}`);
  console.log('e2e record: fixtures are recorded without credentials so that replay never depends on this machine');
  let failed = 0;
  for (const entry of chosen) {
    if (entry.requiresKey !== undefined && (machineEnv[entry.requiresKey] ?? '').length === 0) {
      console.log(`SKIP ${entry.name} (needs ${entry.requiresKey}; run with --with-env)`);
      continue;
    }
    const recorder = installRecorder(entry.name);
    let problems = [];
    let error;
    try {
      const harness = createHarness({ overrides: entry.settings ?? {}, env: recordEnv(entry, machineEnv, withEnv) });
      problems = await entry.run(harness);
    } catch (failure) {
      error = failure;
    } finally {
      recorder.restore();
    }
    const ok = error === undefined && problems.length === 0;
    if (ok) {
      recorder.save();
      console.log(`RECORDED ${entry.name} (${recorder.count()} exchange(s))`);
    } else {
      failed += 1;
      console.error(`FAILED ${entry.name}: ${error === undefined ? problems.join('; ') : error.message}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main(process.argv.slice(2));
