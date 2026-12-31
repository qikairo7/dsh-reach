import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

export function windowsAliveMany(pids: readonly number[]): Map<number, boolean> {
  const statuses = new Map<number, boolean>();
  for (const pid of pids) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('没有有效进程号');
    statuses.set(pid, isAlive(pid));
  }
  return statuses;
}

export function windowsKillProcessTree(pid: number, rootAlive: boolean): void {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('没有有效进程号');
  if (rootAlive && isAlive(pid)) {
    const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 15_000,
    });
    if (result.error !== undefined && isAlive(pid)) throw result.error;
    if (isAlive(pid)) throw new Error('Windows 进程树终止失败');
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, value] = process.argv.slice(2);
  const pid = Number(value);
  if (command !== 'alive' || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('Usage: windows-process-tree.ts alive <pid>');
  process.exitCode = isAlive(pid) ? 0 : 1;
}
