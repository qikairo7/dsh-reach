import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const POWERSHELL_ENV_KEYS = ['SystemDrive', 'SystemRoot', 'windir', 'TEMP', 'TMP'] as const;

function powershellEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of POWERSHELL_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined && value !== '') env[key] = value;
  }
  return env;
}

function validatePid(pid: unknown): asserts pid is number {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffff_ffff) throw new Error('没有有效进程号');
}

export async function aliveMany(pids: readonly number[]): Promise<Map<number, boolean>> {
  if (!Array.isArray(pids)) throw new Error('进程号列表无效');
  for (const pid of pids) validatePid(pid);
  const statuses = new Map<number, boolean>();
  for (const pid of pids) statuses.set(pid, false);
  const uniquePids = [...statuses.keys()];
  if (uniquePids.length === 0) return statuses;
  const systemRoot = process.env.SystemRoot;
  if (systemRoot === undefined || !isAbsolute(systemRoot)) throw new Error('缺少 Windows 系统目录');
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const filter = `ProcessId=${uniquePids.join(' OR ProcessId=')}`;
  const { stdout, stderr } = await execFileAsync(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter '${filter}' -ErrorAction Stop | ForEach-Object { $_.ProcessId }) | ConvertTo-Json -Compress`,
    ],
    { encoding: 'utf8', env: powershellEnvironment(), windowsHide: true, timeout: 15_000 },
  );
  const output = stdout.trim();
  if (output === '') {
    if (stderr.trim() !== '') throw new Error('Windows CIM 批量进程查询返回无效结果');
    return statuses;
  }
  const parsed: unknown = JSON.parse(output);
  const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const requested = new Set(uniquePids);
  const seen = new Set<number>();
  for (const row of rows) {
    validatePid(row);
    if (!requested.has(row)) throw new Error('Windows CIM 批量进程查询返回未请求的进程号');
    if (seen.has(row)) throw new Error('Windows CIM 批量进程查询返回重复进程号');
    seen.add(row);
    statuses.set(row, true);
  }
  return statuses;
}
