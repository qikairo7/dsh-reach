#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const VARIABLE = 'DSH_REACH_EVAL_DIR';
const RUN_FILE = 'run.mjs';

function refuse(message) {
  console.error(`error: ${message}`);
  process.exitCode = 1;
}

const directory = String(process.env[VARIABLE] ?? '').trim();
if (directory === '') {
  refuse(`${VARIABLE} 没有设置：把它指向评审评估集目录（目录里有 ${RUN_FILE}），不猜默认值`);
} else {
  const root = resolve(directory);
  const run = join(root, RUN_FILE);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    refuse(`${VARIABLE}=${directory} 不是目录`);
  } else if (!existsSync(run)) {
    refuse(`${VARIABLE}=${directory} 下没有 ${RUN_FILE}`);
  } else {
    const result = spawnSync(process.execPath, [run, ...process.argv.slice(2)], { stdio: 'inherit' });
    if (result.error !== undefined) {
      refuse(`跑 ${run} 失败：${result.error.message}`);
    } else if (result.status === null) {
      process.exitCode = 1;
    } else {
      process.exitCode = result.status;
    }
  }
}
