import { spawnSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const SNAPSHOT_SOURCE = [
  'using System;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  'public static class WinTestSnapshot {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  public struct Entry { public uint dwSize; public uint cntUsage; public uint pid; public IntPtr heap; public uint module; public uint threads; public uint ppid; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name; }',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);',
  '  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref Entry entry);',
  '  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref Entry entry);',
  '  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);',
  '  public static string[] Pairs() {',
  '    var list = new List<string>();',
  '    IntPtr snap = CreateToolhelp32Snapshot(2, 0);',
  '    if (snap.ToInt64() == 0 || snap.ToInt64() == -1) throw new Exception("snapshot");',
  '    try {',
  '      Entry e = new Entry(); e.dwSize = (uint)Marshal.SizeOf(typeof(Entry));',
  '      if (Process32FirstW(snap, ref e)) { do { list.Add(e.pid.ToString() + ":" + e.ppid.ToString()); } while (Process32NextW(snap, ref e)); }',
  '    } finally { CloseHandle(snap); }',
  '    return list.ToArray();',
  '  }',
  '}',
].join('\n');

function minimalEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemDrive', 'SystemRoot', 'windir', 'TEMP', 'TMP'] as const) {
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
  if (statuses.size === 0) return statuses;
  const systemRoot = process.env.SystemRoot;
  if (systemRoot === undefined || !isAbsolute(systemRoot)) throw new Error('缺少 Windows 系统目录');
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\n${SNAPSHOT_SOURCE}\n'@\nConvertTo-Json -InputObject @([WinTestSnapshot]::Pairs()) -Compress`;
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: minimalEnv(),
    windowsHide: true,
    timeout: 15_000,
  });
  if (result.error || result.status !== 0) throw new Error('Windows 进程快照查询失败');
  const output = result.stdout.trim();
  const parsed: unknown = output === '' ? [] : JSON.parse(output);
  const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const alivePids = new Set<number>();
  for (const row of rows) {
    if (typeof row !== 'string') continue;
    const pid = Number(row.split(':')[0]);
    if (Number.isSafeInteger(pid) && pid > 0) alivePids.add(pid);
  }
  for (const pid of statuses.keys()) statuses.set(pid, alivePids.has(pid));
  return statuses;
}

export function killTreeNow(pid: number): void {
  if (process.platform !== 'win32') return;
  validatePid(pid);
  spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
}
