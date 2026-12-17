#!/usr/bin/env node

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readEnvFile } from './lib/harness.ts';
import { installRecorder } from './lib/recorder.ts';
import { invokeCase, resolveCaseEnv, select, type CaseEnvSpec } from './lib/run.ts';
import { errorMessage } from '../src/errors.ts';

export function recordEnv(entry: CaseEnvSpec, machineEnv: Readonly<Record<string, string>>, withEnv: boolean): Record<string, string> {
  return resolveCaseEnv(entry, withEnv === true ? machineEnv : {}, 'record');
}

export function recordArgs(argv: string[]): { withEnv: boolean; filters: string[] } {
  return { withEnv: argv.includes('--with-env'), filters: argv.filter((arg) => !arg.startsWith('--')) };
}

const USAGE =
  '用法：pnpm e2e:record [--with-env] <用例筛选>…\n  筛选参数按用例名的子串匹配，命中任一即录；--help 打印本用法；不带筛选参数不录任何夹具，防止全量重录。';

type RecordStartup = { usage: true; exitCode: number } | { usage: false; withEnv: boolean; filters: string[] };

export function recordStartup(argv: string[]): RecordStartup {
  if (argv.includes('--help')) return { usage: true, exitCode: 0 };
  const { withEnv, filters } = recordArgs(argv);
  if (filters.length === 0) return { usage: true, exitCode: 2 };
  return { usage: false, withEnv, filters };
}

export async function main(argv: string[]): Promise<void> {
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
    const outcome = await invokeCase(entry, recordEnv(entry, machineEnv, withEnv), 'record').finally(() => recorder.restore());
    const problems = outcome.problems;
    const error = outcome.error;
    const ok = error === undefined && problems.length === 0;
    if (ok) {
      recorder.save();
      console.log(`RECORDED ${entry.name} (${recorder.count()} exchange(s))`);
    } else {
      failed += 1;
      console.error(`FAILED ${entry.name}: ${error === undefined ? problems.join('; ') : errorMessage(error)}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main(process.argv.slice(2));
