import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactDirOf } from './verify-live/shared.ts';

export type IsolatedHost = {
  origin: string;
  sessionPath: string;
  stop: () => Promise<void>;
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runtimeArgs: string[] = [];
const scriptExtension = '.ts';
const outputDir = join(root, '.e2e');
const logDir = join(outputDir, 'logs');

function runVerify(args: string[], logName: string): number | null {
  const logPath = join(logDir, logName);
  const descriptor = openSync(logPath, 'w');
  try {
    const result = spawnSync(process.execPath, [...runtimeArgs, join(root, `scripts/verify-live${scriptExtension}`), ...args], {
      cwd: root,
      env: process.env,
      stdio: ['ignore', descriptor, descriptor],
      windowsHide: true,
    });
    if (result.error !== undefined) throw result.error;
    return result.status;
  } finally {
    closeSync(descriptor);
  }
}

export async function startIsolatedHost(): Promise<IsolatedHost> {
  mkdirSync(logDir, { recursive: true });
  const claim = `agent-e2e-${process.pid}`;
  const home = join(artifactDirOf(claim), 'run', 'home');
  mkdirSync(join(home, '.config'), { recursive: true });
  mkdirSync(join(home, 'Documents'), { recursive: true });
  writeFileSync(join(home, '.config', 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n', 'utf8');
  const sessionPath = join(artifactDirOf(claim), 'session.json');
  const publicSessionPath = join(outputDir, 'dsh-session.json');
  rmSync(publicSessionPath, { force: true });
  const stop = async (): Promise<void> => {
    const covDir = process.env.DSH_E2E_COV_DIR;
    if (covDir !== undefined) {
      const urlsFile = join(covDir, 'probe-urls.txt');
      if (existsSync(urlsFile)) {
        const urls = readFileSync(urlsFile, 'utf8')
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line.startsWith('http://127.0.0.1:'));
        await Promise.allSettled(
          urls.map(async (url) => {
            const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
            if (response.ok) {
              const payload = (await response.json()) as { file?: unknown };
              if (typeof payload.file === 'string') {
                const deadline = Date.now() + 5_000;
                while (!existsSync(payload.file) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
              }
            }
          }),
        );
        rmSync(urlsFile, { force: true });
      }
    }
    const teardownExit = runVerify(['--teardown', sessionPath], 'host-teardown.log');
    if (teardownExit !== 0) {
      throw new Error(`isolated host cleanup failed; see ${join(logDir, 'host-teardown.log')}`);
    }
    rmSync(publicSessionPath, { force: true });
  };
  const startExit = runVerify(['--live', '--claim', claim], 'host-start.log');
  if (startExit !== 2) {
    if (existsSync(sessionPath)) {
      try {
        await stop();
      } catch {}
    }
    throw new Error(`isolated host did not become ready; see ${join(logDir, 'host-start.log')}`);
  }
  const rawSession: unknown = JSON.parse(readFileSync(sessionPath, 'utf8'));
  if (rawSession === null || typeof rawSession !== 'object' || !('origin' in rawSession) || typeof rawSession.origin !== 'string') {
    await stop();
    throw new Error('isolated DSH session has no origin');
  }
  copyFileSync(sessionPath, publicSessionPath);
  chmodSync(publicSessionPath, 0o600);
  return { origin: rawSession.origin, sessionPath, stop };
}
