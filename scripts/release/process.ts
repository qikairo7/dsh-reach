import { spawnSync } from 'node:child_process';

import type { CommandResult, CommandRunner, CommandRunnerOptions } from './types.ts';

export const defaultRunner = (command: string, args: readonly string[], options: CommandRunnerOptions = {}): CommandResult => {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    input: options.input,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 30_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error === undefined ? {} : { error: result.error }),
  };
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errnoCode(error: Error | undefined): string | undefined {
  if (error === undefined || !('code' in error)) return undefined;
  const code: unknown = error.code;
  return typeof code === 'string' ? code : undefined;
}

export function exitStatus(result: Pick<CommandResult, 'status' | 'error'> & { signal?: string | null }): string {
  if (typeof result.status === 'number') return String(result.status);
  if (result.signal) return `signal ${result.signal}`;
  return 'unknown';
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  const ordered = [...new Set(secrets.filter((secret) => secret.trim().length > 0))].sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    output = output.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) output = output.split(encoded).join('[REDACTED]');
  }
  return output
    .replace(/(https?:\/\/[^:/\s]+:)[^@\s/]+(@)/giu, '$1[REDACTED]$2')
    .replace(/\b(?:npm_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,})\b/gu, '[REDACTED]');
}

export function redactForCli(text: string): string {
  return redactSecrets(text, [
    process.env.NODE_AUTH_TOKEN ?? '',
    process.env.NPM_TOKEN ?? '',
    process.env.GH_TOKEN ?? '',
    process.env.GITHUB_TOKEN ?? '',
  ]);
}

export function runSyncOrThrow(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): string {
  const result = defaultRunner(command, args, { cwd, ...(env === undefined ? {} : { env }) });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args[0] ?? ''} 执行失败（退出码 ${exitStatus(result)}）`);
  }
  return result.stdout;
}

export function runSyncWithRunner(
  runner: CommandRunner,
  command: string,
  args: readonly string[],
  options: CommandRunnerOptions,
): CommandResult {
  const result = runner(command, args, options);
  if (result instanceof Promise) throw new Error('upsertRelease 需要同步 CommandRunner');
  return result;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
