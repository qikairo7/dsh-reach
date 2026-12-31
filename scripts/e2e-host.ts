import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHostForwardEnv } from '../config/e2e-agent.ts';
import { artifactDirOf, buildEnvironment } from './verify-live/shared.ts';

export type IsolatedHost = {
  slot: number;
  origin: string;
  sessionPath: string;
  publicSessionPath: string;
  networkLogPath: string | undefined;
  dumpCoverage: () => Promise<void>;
  stop: () => Promise<void>;
};

export type IsolatedHostOptions = {
  slot?: number;
  packagePath?: string;
  networkLogPath?: string;
  publicSessionPath?: string;
  modelPort: number;
  port?: number;
  signal?: AbortSignal;
  modelPatchPath?: string;
  hostCredentialEnv?: Readonly<Record<string, string>>;
  forwardEnvKeys?: readonly string[];
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = join(root, '.e2e');
const logDir = join(outputDir, 'logs');

function runVerify(args: string[], logName: string, env: NodeJS.ProcessEnv): Promise<number | null> {
  mkdirSync(logDir, { recursive: true });
  const logPath = join(logDir, logName);
  const descriptor = openSync(logPath, 'w');
  return new Promise<number | null>((resolveExit, reject) => {
    let settled = false;
    const child = spawn(process.execPath, [join(root, 'scripts/verify-live.ts'), ...args], {
      cwd: root,
      env,
      stdio: ['ignore', descriptor, descriptor],
      windowsHide: true,
    });
    const finish = (code: number | null, error?: unknown) => {
      if (settled) return;
      settled = true;
      closeSync(descriptor);
      if (error !== undefined) reject(error);
      else resolveExit(code);
    };
    child.once('error', (error) => finish(null, error));
    child.once('close', (code) => finish(code));
  });
}

async function triggerProbeUrls(covDir: string | undefined): Promise<void> {
  if (covDir === undefined) return;
  const urlsFile = join(covDir, 'probe-urls.txt');
  if (!existsSync(urlsFile)) return;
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
}

export async function flushRemainingCoverage(covDir: string | undefined): Promise<void> {
  await triggerProbeUrls(covDir);
  if (covDir !== undefined) rmSync(join(covDir, 'probe-urls.txt'), { force: true });
}

export function reserveModelPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('failed to reserve mock model port'));
        return;
      }
      server.close((error) => (error === undefined ? resolvePort(address.port) : reject(error)));
    });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function cleanupWithError(stop: () => Promise<void>, error: unknown): Promise<Error> {
  try {
    await stop();
  } catch (cleanupError) {
    return new Error(errorMessage(error) + '\n' + errorMessage(cleanupError));
  }
  return error instanceof Error ? error : new Error(errorMessage(error));
}

export async function startIsolatedHost(options: IsolatedHostOptions): Promise<IsolatedHost> {
  options.signal?.throwIfAborted();
  if (!Number.isInteger(options.modelPort) || options.modelPort < 1 || options.modelPort > 65535)
    throw new Error('Invalid mock model port');
  mkdirSync(logDir, { recursive: true });
  const slot = options.slot ?? 1;
  const legacy = options.packagePath === undefined && options.publicSessionPath === undefined;
  const claim = legacy ? `agent-e2e-${process.pid}` : `agent-e2e-s${slot}-${process.pid}`;
  const home = join(artifactDirOf(claim), 'run', 'home');
  mkdirSync(join(home, '.config'), { recursive: true });
  mkdirSync(join(home, 'Documents'), { recursive: true });
  writeFileSync(join(home, '.config', 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n', 'utf8');
  const sessionPath = join(artifactDirOf(claim), 'session.json');
  const publicSessionPath = options.publicSessionPath ?? join(outputDir, 'dsh-session.json');
  const networkLogPath = options.networkLogPath;
  const baseEnv: NodeJS.ProcessEnv = {
    ...buildEnvironment(),
    ...(networkLogPath === undefined ? {} : { DSH_E2E_NETWORK_LOG: networkLogPath }),
    MOCK_MODEL_PORT: String(options.modelPort),
    E2E_DSH_API_KEY: randomUUID(),
  };
  const childEnv: NodeJS.ProcessEnv = buildHostForwardEnv(baseEnv, options.hostCredentialEnv ?? {}, options.forwardEnvKeys ?? []);
  if (networkLogPath !== undefined) {
    mkdirSync(dirname(networkLogPath), { recursive: true });
    writeFileSync(networkLogPath, '', 'utf8');
  }
  const suffix = legacy && slot === 1 ? '' : `-w${slot}`;
  const startLogPath = join(logDir, `host-start${suffix}-${process.pid}.log`);
  const stopLogPath = join(logDir, `host-teardown${suffix}-${process.pid}.log`);
  const tailOf = (logPath: string): string => {
    try {
      const text = readFileSync(logPath, 'utf8').trim().split(/\r?\n/u);
      return text.slice(-25).join('\n');
    } catch (error) {
      return `(无法读取启动日志：${error instanceof Error ? error.message : String(error)})`;
    }
  };
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    const errors: unknown[] = [];
    try {
      await triggerProbeUrls(childEnv.DSH_E2E_COV_DIR);
    } catch (error) {
      errors.push(new Error('coverage probe cleanup failed: ' + errorMessage(error)));
    }
    try {
      const teardownExit = await runVerify(['--teardown', sessionPath], basename(stopLogPath), childEnv);
      if (teardownExit !== 0) {
        errors.push(new Error(`isolated host cleanup failed (session kept at ${sessionPath}):\n${tailOf(stopLogPath)}`));
      } else {
        try {
          rmSync(publicSessionPath, { force: true });
        } catch (error) {
          errors.push(error);
        }
      }
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 0) throw new Error(errors.map(errorMessage).join('\n'));
  };
  const startExit = await runVerify(
    [
      '--live',
      '--e2e-ui',
      '--claim',
      claim,
      ...(options.port === undefined ? [] : ['--port', String(options.port)]),
      ...(options.packagePath === undefined ? [] : ['--package', options.packagePath]),
      ...(options.modelPatchPath === undefined ? [] : ['--model-patch', options.modelPatchPath]),
    ],
    basename(startLogPath),
    childEnv,
  );
  const sessionPresent = existsSync(sessionPath);
  if (startExit !== 2 || !sessionPresent) {
    const error = new Error(
      `isolated host slot ${slot} (claim ${claim}) did not become ready (exit ${startExit}):\n${tailOf(startLogPath)}`,
    );
    if (!sessionPresent) throw error;
    throw await cleanupWithError(stop, error);
  }
  let rawSession: { origin: string } & Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(sessionPath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || !('origin' in parsed) || typeof parsed.origin !== 'string') {
      throw new Error('isolated DSH session has no origin');
    }
    rawSession = parsed as { origin: string } & Record<string, unknown>;
  } catch (error) {
    throw await cleanupWithError(stop, error);
  }
  try {
    writeFileSync(publicSessionPath, JSON.stringify({ ...rawSession, modelPort: options.modelPort }), { mode: 0o600 });
    options.signal?.throwIfAborted();
  } catch (error) {
    throw await cleanupWithError(stop, error);
  }
  return {
    slot,
    origin: rawSession.origin,
    sessionPath,
    publicSessionPath,
    networkLogPath,
    dumpCoverage: () => triggerProbeUrls(childEnv.DSH_E2E_COV_DIR),
    stop,
  };
}
