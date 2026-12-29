#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { runCli } from './forge/cli.ts';

export { FORMAT, REPO, VERSION } from './forge/core.ts';
export { D_COM_Q, D_LIST_Q, D_REP_Q } from './forge/collect.ts';
export { runCli } from './forge/cli.ts';

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write('forge-archive 失败：' + (error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  }
}
