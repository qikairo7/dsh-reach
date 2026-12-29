import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { defaultRunner, redactSecrets } from './process.ts';
import type { CommandRunner, NpmIdentityOptions } from './types.ts';

export const NPM_REGISTRY = 'https://registry.npmjs.org';

function resolveNpmInvocation(): { command: string; argsPrefix: string[] } {
  const execPath = process.env.npm_execpath;
  if (execPath !== undefined && execPath.endsWith('.js') && existsSync(execPath)) {
    return { command: process.execPath, argsPrefix: [execPath] };
  }
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(bundled)) return { command: process.execPath, argsPrefix: [bundled] };
  if (process.platform === 'win32') return { command: 'npm.cmd', argsPrefix: [] };
  return { command: 'npm', argsPrefix: [] };
}

export function buildNpmRunnerArgs(args: readonly string[]): { command: string; args: string[] } {
  const invocation = resolveNpmInvocation();
  return { command: invocation.command, args: [...invocation.argsPrefix, ...args] };
}

export function tokenValues(env: NodeJS.ProcessEnv): string[] {
  return [env.NODE_AUTH_TOKEN ?? '', env.NPM_TOKEN ?? ''].filter((token) => token.length > 0);
}

export function npmEnvForAuth(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const token = env.NODE_AUTH_TOKEN || env.NPM_TOKEN || '';
  if (token !== '') {
    next.NODE_AUTH_TOKEN = token;
    next.NPM_TOKEN = token;
  }
  return next;
}

export async function verifyNpmIdentity(optionsOrRunner: NpmIdentityOptions | CommandRunner = {}): Promise<{ username: string }> {
  const options: NpmIdentityOptions = typeof optionsOrRunner === 'function' ? { runner: optionsOrRunner } : optionsOrRunner;
  const env = options.env ?? process.env;
  const runner = options.runner ?? defaultRunner;
  const secrets = tokenValues(env);
  const invocation = buildNpmRunnerArgs(['whoami', `--registry=${NPM_REGISTRY}`]);
  const result = await runner(invocation.command, invocation.args, {
    cwd: options.cwd ?? process.cwd(),
    env: npmEnvForAuth(env),
    timeoutMs: 30_000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  const rawClean = redactSecrets(output, secrets);
  const statusCodeMatch = /\b(?:E401|E403|401|403)\b/u.exec(output);
  if (result.error !== undefined || result.status !== 0 || statusCodeMatch !== null) {
    const statusText = result.status === null ? 'unknown' : String(result.status);
    const reason = statusCodeMatch !== null ? `凭据无效或无发布权限（${statusCodeMatch[0]}）` : 'npm whoami 失败';
    const detail = rawClean.replace(/\s+/gu, ' ').trim().slice(0, 300);
    throw new Error(`npm 凭据预检未通过：${reason}（退出码 ${statusText}）${detail === '' ? '' : `：${detail}`}`);
  }
  const username = result.stdout.trim();
  if (username === '' || /\s/u.test(username)) throw new Error('npm whoami 返回了空用户名或异常输出，按失败关闭处理');
  return { username: redactSecrets(username, secrets) };
}
