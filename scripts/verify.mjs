import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { BUILD_TIMEOUT_MS, INVARIANT_TALLY, REPLAY_TALLY, RUN_TIMEOUT_MS } from './verify-live/shared.mjs';

const requested = new Set(process.argv.slice(2));
for (const task of requested) {
  if (!['quick', 'check', 'e2e', 'verify-live'].includes(task)) {
    console.error(`不支持参数「${task}」。用法：pnpm verify [quick] [check] [e2e] [verify-live]`);
    process.exit(2);
  }
}

const offline = requested.has('verify-live');
const tasks = [];
if (!requested.size || requested.has('check')) tasks.push('check');
else {
  if (requested.has('quick')) tasks.push('quick');
  if (offline) tasks.push('check:invariants');
}
if (!requested.size || requested.has('e2e') || offline) tasks.push('e2e');

for (const task of tasks) {
  const monitored = offline && task !== 'quick';
  const replay = task === 'e2e';
  const tally = replay ? REPLAY_TALLY : INVARIANT_TALLY;
  const child = spawn(process.execPath, [process.env.npm_execpath, task], {
    stdio: ['inherit', monitored ? 'pipe' : 'inherit', 'inherit'],
    windowsHide: true,
    timeout: monitored ? (replay ? RUN_TIMEOUT_MS : BUILD_TIMEOUT_MS) : 0,
    killSignal: 'SIGKILL',
  });
  let found = false;
  if (monitored) {
    child.stdout.pipe(process.stdout, { end: false });
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (tally.test(line)) found = true;
    });
  }
  const [code, signal] = await once(child, 'close');
  if (signal) console.error(`pnpm ${task} 收到 ${signal}，验证中止。`);
  if (code !== 0) process.exit(code ?? 1);
  if (monitored && !found) {
    console.error(`pnpm ${task} 未输出${replay ? '回放' : '不变量'}汇总。`);
    process.exit(1);
  }
}
