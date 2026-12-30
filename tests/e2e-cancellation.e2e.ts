import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';
import {
  cleanEnvironment,
  expectFailure,
  formalEvidence,
  makeFixture,
  readVerification,
  stopFixtureChild,
  wrapper,
  wrapperArgs,
  writeProbeTest,
} from './support/e2e-fixture.ts';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

test.describe('E2E cancellation CLI', { platforms: ['node'], tags: ['smoke', 'e2e-cli'] }, () => {
  test('cancellation stops the real runner tree and rejects success; POSIX uses SIGTERM, Windows injects the Node event', async () => {
    test.setTimeout(90_000);
    const fixture = makeFixture();
    const control = join(fixture.root, '.e2e/cancel-control.json');
    const output = join(fixture.root, '.e2e/run');
    let child: ReturnType<typeof spawn> | undefined;
    let grandchild: number | undefined;
    let release = () => {};
    try {
      mkdirSync(join(fixture.root, '.e2e'), { recursive: true });
      const preload = join(fixture.root, 'cancel-preload.mjs');
      writeFileSync(
        preload,
        "import { existsSync } from 'node:fs';\n" +
          "import { basename } from 'node:path';\n" +
          "if (basename(process.argv[1] ?? '') === 'e2e-run.ts') {\n" +
          '  const timer = setInterval(() => {\n' +
          "    if (!existsSync(process.env.DSH_CANCEL_CONTROL + '.cancel')) return;\n" +
          '    clearInterval(timer);\n' +
          "    process.emit('SIGTERM');\n" +
          '  }, 10);\n' +
          '  timer.unref();\n' +
          '}\n',
      );
      writeProbeTest(
        fixture.root,
        'cancellation',
        "const { spawn } = await import('node:child_process');\n" +
          "const { existsSync, writeFileSync } = await import('node:fs');\n" +
          'const control = process.env.DSH_CANCEL_CONTROL;\n' +
          "if (!control) throw new Error('Missing cancellation control');\n" +
          "const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\n" +
          'writeFileSync(control, JSON.stringify({ parent: process.pid, descendant: descendant.pid }));\n' +
          "try { await expect.poll(() => existsSync(control + '.release'), { timeout: 60000 }).toBe(true); }\n" +
          "finally { descendant.kill('SIGKILL'); }",
      );
      release = () => writeFileSync(control + '.release', 'release');
      child = spawn(process.execPath, [wrapper, ...wrapperArgs(['--fast'], output)], {
        cwd: fixture.root,
        env: cleanEnvironment({
          DSH_CANCEL_CONTROL: control,
          ...(process.platform === 'win32' ? { NODE_OPTIONS: '--import ' + pathToFileURL(preload).href } : {}),
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: true,
      });
      let stderr = '';
      child.stdout?.resume();
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      const completion = new Promise<number | null>((resolveExit, reject) => {
        child?.once('error', reject);
        child?.once('close', resolveExit);
      });
      await expect.poll(() => existsSync(control), { timeout: 30_000 }).toBe(true);
      const pids = JSON.parse(readFileSync(control, 'utf8')) as { parent: number; descendant: number };
      grandchild = pids.descendant;
      expect(alive(pids.parent)).toBe(true);
      expect(alive(pids.descendant)).toBe(true);
      if (process.platform === 'win32') writeFileSync(control + '.cancel', 'cancel');
      else expect(child.kill('SIGTERM')).toBe(true);
      expect(await completion, stderr).toBe(143);
      await expect.poll(() => alive(pids.parent), { timeout: 10_000 }).toBe(false);
      await expect.poll(() => alive(pids.descendant), { timeout: 10_000 }).toBe(false);
      expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
      expect(readVerification(output)).toMatchObject({ unchanged: true, exitCode: 143 });
      expectFailure(formalEvidence(fixture.root, 'logic', fixture.revision), 'E2E evidence is fast, interrupted, or stale');
    } finally {
      release();
      if (child !== undefined) stopFixtureChild(child);
      if (grandchild !== undefined && alive(grandchild)) process.kill(grandchild, 'SIGKILL');
      fixture.dispose();
    }
  });
});
