import { spawnSync } from 'node:child_process';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SNAPSHOT_SOURCE = [
  'using System;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  'public static class WinSnapshot {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  public struct Entry { public uint dwSize; public uint cntUsage; public uint pid; public IntPtr heap; public uint module; public uint threads; public uint ppid; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name; }',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);',
  '  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref Entry entry);',
  '  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref Entry entry);',
  '  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint exitCode);',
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
  '  public static void KillTree(uint root, bool rootAlive) {',
  '    var list = new List<uint>();',
  '    var pids = Pairs();',
  '    var edges = new List<uint[]>();',
  "    foreach (var row in pids) { var parts = row.Split(':'); edges.Add(new uint[] { uint.Parse(parts[0]), uint.Parse(parts[1]) }); }",
  '    var seen = new HashSet<uint>(); seen.Add(root);',
  '    var queue = new Queue<uint>(); queue.Enqueue(root);',
  '    while (queue.Count > 0) { uint cur = queue.Dequeue(); foreach (var e in edges) { if (e[1] == cur && seen.Add(e[0])) { list.Add(e[0]); queue.Enqueue(e[0]); } } }',
  '    for (int i = list.Count - 1; i >= 0; i--) Terminate(list[i]);',
  '    if (rootAlive) Terminate(root);',
  '  }',
  '  private static void Terminate(uint pid) {',
  '    IntPtr handle = OpenProcess(1, false, pid);',
  '    if (handle == IntPtr.Zero) return;',
  '    try { TerminateProcess(handle, 1); } finally { CloseHandle(handle); }',
  '  }',
  '}',
].join('\n');

function minimalPowerShellEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemDrive', 'SystemRoot', 'windir', 'TEMP', 'TMP'] as const) {
    const value = process.env[key];
    if (value !== undefined && value !== '') env[key] = value;
  }
  return env;
}

function runSnapshot(extraScript: string, timeoutMs: number): string {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw new Error('缺少 Windows 系统目录');
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${SNAPSHOT_SOURCE}\n'@\n${extraScript}`;
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: minimalPowerShellEnv(),
    windowsHide: true,
    timeout: timeoutMs,
  });
  if (result.error || result.status !== 0) throw new Error(result.stderr.trim() || result.error?.message || 'Windows 进程快照失败');
  return result.stdout.trim();
}

export function windowsAliveMany(pids: readonly number[]): Map<number, boolean> {
  const statuses = new Map<number, boolean>();
  for (const pid of pids) statuses.set(pid, false);
  if (statuses.size === 0) return statuses;
  const stdout = runSnapshot('ConvertTo-Json -InputObject @([WinSnapshot]::Pairs()) -Compress', 15_000);
  const parsed: unknown = stdout === '' ? [] : JSON.parse(stdout);
  const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const alivePids = new Set<number>();
  for (const row of rows) {
    if (typeof row !== 'string') continue;
    const pid = Number(row.split(':')[0]);
    if (Number.isSafeInteger(pid) && pid > 0) alivePids.add(pid);
  }
  for (const pid of statuses.keys()) if (alivePids.has(pid)) statuses.set(pid, true);
  return statuses;
}

export function windowsKillProcessTree(pid: number, rootAlive: boolean): void {
  const aliveFlag = rootAlive ? '$true' : '$false';
  runSnapshot(`[WinSnapshot]::KillTree(${pid}, $${aliveFlag})`, 20_000);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, value] = process.argv.slice(2);
  const pid = Number(value);
  if (command !== 'alive' || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('Usage: windows-process-tree.ts alive <pid>');
  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 0);
      process.exitCode = 0;
    } catch {
      process.exitCode = 1;
    }
  } else {
    process.exitCode = windowsAliveMany([pid]).get(pid) === true ? 0 : 1;
  }
}
