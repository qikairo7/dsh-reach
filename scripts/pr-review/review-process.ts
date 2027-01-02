import { terminateProcess } from '../dev-runtime.ts';
import { spawnManagedProcess } from '../windows-job-process.ts';

export interface ReviewProcessResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly overflow: boolean;
  readonly error?: Error;
}

export function runReviewProcess(
  command: string,
  args: readonly string[],
  timeout: number,
  maxOutputBytes = 16 * 1024 * 1024,
): Promise<ReviewProcessResult> {
  return new Promise((settle) => {
    let child;
    try {
      child = spawnManagedProcess(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      settle({
        status: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        overflow: false,
        error: error instanceof Error ? error : new Error(String(error)),
      });
      return;
    }
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let timedOut = false;
    let overflow = false;
    let settled = false;
    const stop = (): void => {
      try {
        terminateProcess(child, 'SIGKILL', true);
      } catch (error) {
        finish({ status: null, error: error instanceof Error ? error : new Error(String(error)) });
      }
    };
    const collect = (target: 'stdout' | 'stderr', chunk: Buffer | string): void => {
      const value = String(chunk);
      bytes += Buffer.byteLength(value);
      if (bytes > maxOutputBytes) {
        overflow = true;
        stop();
        return;
      }
      if (target === 'stdout') stdout += value;
      else stderr += value;
    };
    const finish = (result: Partial<ReviewProcessResult> = {}): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle({ status: result.status ?? null, stdout, stderr, timedOut, overflow, ...(result.error ? { error: result.error } : {}) });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout);
    child.stdout?.on('data', (chunk: Buffer | string) => collect('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer | string) => collect('stderr', chunk));
    child.once('error', (error) => finish({ status: null, error }));
    child.once('close', (code) => finish({ status: code ?? 1 }));
  });
}
