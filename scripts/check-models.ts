import { spawn } from 'node:child_process';
import { once } from 'node:events';

async function checkModel(name: string) {
  const file = 'scripts/check-' + name + '.ts';
  const start = Date.now();
  const child = spawn(process.execPath, [file], { stdio: 'inherit', windowsHide: true, timeout: 300_000 });
  const [code, signal] = await once(child, 'close');
  if (code !== 0) throw new Error(file + ' failed: ' + (signal ?? code));
  console.log('PASS %s (%d ms)', file, Date.now() - start);
}

async function checkGroup(names: readonly string[]) {
  for (const name of names) {
    try {
      await checkModel(name);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  }
}

const groups = [
  ['turn', 'delivery', 'verification-model'],
  ['tla', 'review-model', 'adaptive', 'cooldown'],
];
await Promise.all(groups.map(checkGroup));
