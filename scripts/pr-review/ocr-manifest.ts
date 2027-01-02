#!/usr/bin/env node

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  type VerificationReport,
  assertSha,
  computeMergeBase,
  missingReport,
  readJsonFile,
  resolveCommit,
  verifyPayload,
} from './ocr-verify.ts';
import { runReviewProcess } from './review-process.ts';

function writeReport(report: VerificationReport, output?: string): void {
  if (output === undefined) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(resolve(output), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`ocr-manifest: ${report.decision}`);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function powerShellExecutable(): string {
  const builtin =
    process.env.SystemRoot === undefined
      ? undefined
      : join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return builtin !== undefined && existsSync(builtin) ? builtin : 'pwsh.exe';
}

function invocationForPath(path: string): { file: string; prefixArgs: string[] } {
  const full = resolve(path);
  if (!isFile(full)) throw new Error(`OCR CLI 不存在：${full}`);
  const lower = full.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return { file: process.execPath, prefixArgs: [full] };
  if (lower.endsWith('.ps1')) return { file: powerShellExecutable(), prefixArgs: ['-NoProfile', '-NonInteractive', '-File', full] };
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    const ps1 = full.replace(/\.(?:cmd|bat)$/iu, '.ps1');
    if (isFile(ps1)) return invocationForPath(ps1);
    throw new Error('Windows 下仅支持 ocr.exe、ocr.ps1 或 Node JS 入口');
  }
  return { file: full, prefixArgs: [] };
}

function findOnPath(names: readonly string[]): string | undefined {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory === '') continue;
    for (const name of names) {
      const candidate = join(directory, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

function resolveOcrInvocation(explicit?: string): { file: string; prefixArgs: string[] } {
  if (explicit !== undefined) return invocationForPath(explicit);
  if (process.platform !== 'win32') return { file: 'ocr', prefixArgs: [] };
  const found = findOnPath(['ocr.exe', 'ocr.ps1', 'ocr.cmd', 'ocr.bat']);
  if (found === undefined) throw new Error('未在 PATH 找到 ocr 官方 CLI');
  return invocationForPath(found);
}

function timeoutMs(value: string | undefined): number {
  const parsed = Number(value ?? '3600000');
  if (!Number.isSafeInteger(parsed) || parsed < 1000 || parsed > 24 * 60 * 60 * 1000)
    throw new Error('--timeout-ms 必须在 1000 到 86400000 之间');
  return parsed;
}

function usage(): string {
  return [
    '用法：',
    '  node scripts/pr-review/ocr-manifest.ts verify --repo <目录> --base <SHA> --head <SHA> --input <OCR JSON> [--output <报告>]',
    '  node scripts/pr-review/ocr-manifest.ts trigger --repo <目录> --base <SHA> --head <SHA> --output <OCR JSON> [--report-output <报告>] [--analysis] [--force] [--ocr-cli <路径>] [--timeout-ms <毫秒>]',
    '',
    'verify 默认只读，trigger 仅在显式调用时执行本机 ocr 官方 CLI。输出不构成独立 Review、人工授权或合并许可。',
  ].join('\n');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      repo: { type: 'string', default: process.cwd() },
      base: { type: 'string' },
      head: { type: 'string' },
      input: { type: 'string' },
      output: { type: 'string' },
      'report-output': { type: 'string' },
      'ocr-cli': { type: 'string' },
      analysis: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'timeout-ms': { type: 'string', default: '3600000' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(usage());
    return;
  }
  const command = positionals[0];
  if ((command !== 'verify' && command !== 'trigger') || positionals.length !== 1) throw new Error(usage());
  const repo = resolve(values.repo);
  const base = assertSha(values.base ?? '', '--base');
  const head = assertSha(values.head ?? '', '--head');
  await resolveCommit(repo, base, '--base');
  await resolveCommit(repo, head, '--head');
  const mergeBase = await computeMergeBase(repo, base, head);
  if (command === 'verify') {
    if (values.input === undefined) throw new Error('verify 需要 --input');
    let report: VerificationReport;
    try {
      report = await verifyPayload(readJsonFile(values.input), { repo, base, head, mergeBase });
    } catch {
      report = await missingReport({ repo, base, head, mergeBase }, ['ocr_manifest_invalid_json']);
    }
    writeReport(report, values.output);
    process.exitCode = report.decision === 'COMPLETE' || report.decision === 'FINDINGS' ? 0 : 1;
    return;
  }
  if (values.output === undefined) throw new Error('trigger 需要 --output');
  const output = resolve(values.output);
  if (existsSync(output)) {
    if (!values.force) throw new Error('输出文件已存在；如需覆盖请显式传入 --force');
    rmSync(output, { force: true });
  }
  mkdirSync(dirname(output), { recursive: true });
  const invocation = resolveOcrInvocation(values['ocr-cli']);
  const args = [
    ...invocation.prefixArgs,
    '--color',
    'never',
    'review',
    '--repo',
    repo,
    '--from',
    base,
    '--to',
    head,
    '--format',
    'json',
    '--output',
    output,
    '--audience',
    'agent',
    ...(values.analysis ? ['--analysis'] : []),
  ];
  const result = await runReviewProcess(invocation.file, args, timeoutMs(values['timeout-ms']));
  const exitCode = result.status ?? 1;
  if (!existsSync(output)) {
    const problems = ['ocr_cli_no_manifest'];
    if (result.error !== undefined) problems.push('ocr_cli_spawn_failed');
    if (result.timedOut) problems.push('ocr_cli_timeout');
    if (result.overflow) problems.push('ocr_cli_output_overflow');
    writeReport(await missingReport({ repo, base, head, mergeBase, cliExitCode: exitCode }, problems), values['report-output']);
    process.exitCode = 1;
    return;
  }
  let report: VerificationReport;
  try {
    report = await verifyPayload(readJsonFile(output), { repo, base, head, mergeBase, cliExitCode: exitCode });
  } catch {
    report = await missingReport({ repo, base, head, mergeBase, cliExitCode: exitCode }, ['ocr_manifest_invalid_json']);
  }
  writeReport(report, values['report-output']);
  process.exitCode = report.decision === 'COMPLETE' || report.decision === 'FINDINGS' ? 0 : 1;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
