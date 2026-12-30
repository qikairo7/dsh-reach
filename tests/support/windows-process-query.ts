import { spawnSync } from 'node:child_process';

function validatePid(pid: unknown): asserts pid is number {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffff_ffff) throw new Error('没有有效进程号');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

export async function aliveMany(pids: readonly number[]): Promise<Map<number, boolean>> {
  if (!Array.isArray(pids)) throw new Error('进程号列表无效');
  for (const pid of pids) validatePid(pid);
  const statuses = new Map<number, boolean>();
  for (const pid of pids) statuses.set(pid, isAlive(pid));
  return statuses;
}

export function killTreeNow(pid: number): void {
  if (process.platform !== 'win32') return;
  validatePid(pid);
  spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
}
