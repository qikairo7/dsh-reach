#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { liveMode } from './verify-live/live.ts';
import { parseArgs, usage, type VerifyOptions } from './verify-live/options.ts';
import { teardownMode } from './verify-live/teardown.ts';
import { verdictMode } from './verify-live/verdict.ts';
import { errorMessage, finish } from './verify-live/shared.ts';

export { buildAndPack } from './verify-live/build.ts';

async function main(): Promise<void> {
  let options: VerifyOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：${errorMessage(error)}`, usage()]);
    return;
  }
  if (options.mode === 'help') {
    console.log(usage());
    finish('INCONCLUSIVE', ['原因：只打印了用法，没有跑验证']);
    return;
  }
  if (options.mode === 'live') await liveMode(options);
  else if (options.mode === 'teardown') await teardownMode(options);
  else await verdictMode(options);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
