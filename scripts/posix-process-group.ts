import type { ChildProcess } from 'node:child_process';

export function processGroupAlive(child: ChildProcess): boolean {
  const pid = child.pid;
  if (pid === undefined || process.platform === 'win32') return child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function watchPosixProcessGroup(child: ChildProcess, onIdle: () => void, intervalMs = 25): { stop: () => void; tick: () => void } {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    if (process.platform === 'win32') return;
    if (child.exitCode !== null || child.signalCode !== null) if (!processGroupAlive(child)) onIdle();
  };
  if (process.platform !== 'win32') {
    timer = setInterval(tick, intervalMs);
  }
  return {
    tick,
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}
