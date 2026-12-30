import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const verifier = resolve(root, 'scripts/verification.ts');
const node = process.execPath;
const required = readFileSync(resolve(root, '.node-version'), 'utf8').trim();
const originalPath = process.env.PATH ?? '';
const repoManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { packageManager: string };

async function alive(pid: number): Promise<boolean> {
  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
  return new Promise((settle) => {
    const child = spawn('tasklist.exe', ['/FI', 'PID eq ' + String(pid), '/FO', 'CSV', '/NH'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let out = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.once('error', () => settle(false));
    child.once('close', () => settle(out.includes(',"' + String(pid) + '",')));
  });
}

async function runCancellationCase(
  parentExits: boolean,
  timeoutMs: number,
): Promise<{
  code: number | null;
  stderr: string;
  descendant: number;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'reach-verification-cancel-'));
  let child: ReturnType<typeof spawn> | undefined;
  let descendantPid: number | undefined;
  try {
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'fixture'));
    writeFileSync(join(dir, '.node-version'), required + '\n');
    writeFileSync(join(dir, '.gitignore'), 'node_modules\n.e2e\ndist\nfixture\n');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'cancel-fixture',
        type: 'module',
        packageManager: repoManifest.packageManager,
        scripts: { 'check:types': 'node scripts/check-types.mjs' },
      }),
    );
    writeFileSync(
      join(dir, 'scripts', 'check-types.mjs'),
      "import { spawn } from 'node:child_process';\n" +
        "import { appendFileSync } from 'node:fs';\n" +
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });\n" +
        "appendFileSync('fixture/descendant.json', JSON.stringify({ pid: child.pid }));\n" +
        (parentExits ? 'process.exit(0);\n' : 'setInterval(() => {}, 1000);\n'),
    );
    writeFileSync(
      join(dir, 'fake-pnpm.mjs'),
      "import { readFileSync } from 'node:fs';\n" +
        "import { spawnSync } from 'node:child_process';\n" +
        "const script = JSON.parse(readFileSync('package.json', 'utf8')).scripts[process.argv[3]];\n" +
        'if (!script) process.exit(1);\n' +
        "process.exit(spawnSync(script, { shell: true, stdio: 'inherit' }).status ?? 1);\n",
    );
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    const started = Date.now();
    child = spawn(node, [verifier, 'local', 'types=check:types'], {
      cwd: dir,
      windowsHide: true,
      detached: true,
      env: {
        PATH: dirname(node) + delimiter + originalPath,
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: process.env.USERPROFILE,
        HOME: process.env.HOME,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        APPDATA: process.env.APPDATA,
        npm_execpath: join(dir, 'fake-pnpm.mjs'),
        DSH_VERIFICATION_CONFIG: JSON.stringify({ concurrency: 1, timeoutMs }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.stdout?.resume();
    const closed = once(child, 'close');
    const marker = join(dir, 'fixture', 'descendant.json');
    const deadline = Date.now() + 15_000;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
    expect(existsSync(marker)).toBe(true);
    const descendant = JSON.parse(readFileSync(marker, 'utf8')) as { pid: number };
    descendantPid = descendant.pid;
    const [code] = await closed;
    const duration = Date.now() - started;
    if (parentExits) expect(duration).toBeLessThan(15_000);
    await expect.poll(() => alive(descendant.pid), { timeout: 5_000 }).toBe(false);
    return { code: code as number | null, stderr, descendant: descendant.pid };
  } finally {
    if (descendantPid !== undefined && process.platform === 'win32')
      spawnSync('taskkill.exe', ['/PID', String(descendantPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (child?.pid !== undefined) {
      if (process.platform === 'win32')
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
      }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

test('直接进程退出但后代持有 stdio 时不会永久等待，超时场景清理整棵进程树', async () => {
  test.setTimeout(60_000);
  const orphan = await runCancellationCase(true, 20_000);
  expect(orphan.code).toBe(0);
  const timed = await runCancellationCase(false, 1_500);
  expect(timed.code).toBe(1);
  expect(timed.stderr).toContain('Timed out after 1500ms');
});
