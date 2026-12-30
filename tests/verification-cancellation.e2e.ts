import { execFileSync, spawn } from 'node:child_process';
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('直接进程退出但后代持有 stdio 时，超时仍清理进程树并结束验证', async () => {
  test.setTimeout(30_000);
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'reach-verification-cancel-'));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'fixture'));
    writeFileSync(join(dir, '.node-version'), required + '\n');
    writeFileSync(join(dir, '.gitignore'), 'node_modules\n.e2e\ndist\n');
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
        'process.exit(0);\n',
    );
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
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
        npm_execpath: process.env.npm_execpath ?? 'pnpm',
        DSH_VERIFICATION_CONFIG: JSON.stringify({ concurrency: 1, timeoutMs: 1500 }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const closed = once(child, 'close');
    const marker = join(dir, 'fixture', 'descendant.json');
    const deadline = Date.now() + 15_000;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
    expect(existsSync(marker)).toBe(true);
    const descendant = JSON.parse(readFileSync(marker, 'utf8')) as { pid: number };
    expect(alive(descendant.pid)).toBe(true);
    const [code] = await closed;
    expect(code).toBe(1);
    expect(stderr).toContain('Timed out after 1500ms');
    await expect.poll(() => alive(descendant.pid), { timeout: 5_000 }).toBe(false);
  } finally {
    if (child?.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
