import type { ChildProcess } from 'node:child_process';
import { terminateProcess } from './dev-runtime.ts';

export function createRunCancellation() {
  const controller = new AbortController();
  let exitCode = 0;
  const cancel = (signal: NodeJS.Signals) => {
    if (controller.signal.aborted) return;
    exitCode = signal === 'SIGINT' ? 130 : 143;
    controller.abort(new Error(`Verification cancelled by ${signal}`));
  };
  const interrupt = () => cancel('SIGINT');
  const terminate = () => cancel('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  return {
    signal: controller.signal,
    get exitCode() {
      return exitCode;
    },
    dispose() {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    },
  };
}

export function abortChild(child: ChildProcess, signal?: AbortSignal): () => void {
  if (signal === undefined) return () => {};
  const stop = () => {
    try {
      terminateProcess(child, 'SIGKILL', true);
    } catch (error) {
      console.error('进程取消失败：' + (error instanceof Error ? error.message : String(error)));
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return () => signal.removeEventListener('abort', stop);
}
