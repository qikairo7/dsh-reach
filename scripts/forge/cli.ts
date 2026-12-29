import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { collect, ghRunner } from './collect.ts';
import { KINDS, rec } from './core.ts';
import { assertAbsent, writeNewFile } from './io.ts';
import { normalize, pack, unpack } from './model.ts';
import { restore } from './restore.ts';

export async function runCli(args: readonly string[]) {
  const mode = args[0] ?? '';
  if (mode === '--help' || mode === '-h' || mode === 'help') {
    process.stdout.write(
      '用法：node scripts/forge-archive.ts <命令> [选项]\n  capture --out <新JSON文件> [--gh <gh路径或.mjs>] [--from <预载JSON>]\n  verify --in <archive.json>\n  restore --in <archive.json> --out <新目录>\n',
    );
    return;
  }
  if (!['capture', 'verify', 'restore'].includes(mode)) throw new Error('未知子命令: ' + (mode || '(空)'));
  const opts: Record<string, string> = {};
  for (let i = 1; i < args.length; i += 2) {
    const flag = args[i] ?? '',
      val = args[i + 1];
    if (!/^--(in|out|from|gh)$/.test(flag) || val === undefined || val.startsWith('--')) throw new Error('无效选项或缺少值: ' + flag);
    if (opts[flag] !== undefined) throw new Error('选项重复: ' + flag);
    opts[flag] = val;
  }
  if (mode === 'verify') {
    if (!opts['--in'] || Object.keys(opts).length !== 1) throw new Error('verify 只接受 --in');
    const { b } = unpack(opts['--in']);
    process.stdout.write(JSON.stringify({ ok: true, counts: Object.fromEntries(KINDS.map((k) => [k, b[k].length])) }) + '\n');
    return;
  }
  if (mode === 'restore') {
    if (!opts['--in'] || !opts['--out'] || Object.keys(opts).length !== 2) throw new Error('restore 需要 --in 与 --out');
    assertAbsent(opts['--out'], '恢复目录');
    const { b, meta: m } = unpack(opts['--in']);
    await restore(b, m, opts['--out']);
    process.stdout.write(JSON.stringify({ ok: true, out: resolve(opts['--out']) }) + '\n');
    return;
  }
  if (!opts['--out'] || opts['--in']) throw new Error('capture 需要 --out 且不能指定 --in');
  assertAbsent(opts['--out'], '目标文件');
  if (opts['--from'] && opts['--gh']) throw new Error('--from 与 --gh 不能同时指定');
  const live = opts['--from']
    ? normalize(rec(JSON.parse(readFileSync(opts['--from'], 'utf8')), 'input'))
    : collect(ghRunner(opts['--gh'] || process.env.FORGE_ARCHIVE_GH || 'gh'));
  writeNewFile(opts['--out'], pack(live, opts['--from'] ? 'offline-file' : 'gh-cli'));
  process.stdout.write(JSON.stringify({ ok: true, out: resolve(opts['--out']) }) + '\n');
}
