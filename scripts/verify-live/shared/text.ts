import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { isSecretParam, SECRET_PARAM_SOURCE } from '../../redaction-rules.ts';
import { ARTIFACT_ROOT, TAIL_LINES, VERDICT_CODES, type Verdict } from './types.ts';

const QUOTED_VALUE = String.raw`"(?:[^"\\\r\n]|\\.)*(?:"|$)|'(?:[^'\\\r\n]|\\.)*(?:'|$)`;
const SECRET_TEXT = new RegExp(
  String.raw`(?<query>[?&#](?<queryName>(?:${SECRET_PARAM_SOURCE}|(?=[^=&#?\s"'\x60]*%)[^=&#?\s"'\x60]+))=)(?<queryValue>${QUOTED_VALUE}|(?:[a-z][a-z0-9_-]*[ \t]+)?[^&#?\s"'\x60]*)|(?<authorization>(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?:[a-z][a-z0-9_-]*[ \t]+)?(?:${QUOTED_VALUE}|[^\s"',;]+)|(?<bearer>bearer[ \t]+)[A-Za-z0-9._~+/=-]+|(?<assignment>(?:api[-_]?key|apikey|cookie|secret)[ \t]*[:=][ \t]*)(?:${QUOTED_VALUE}|[^\s"',;]+)`,
  'gimu',
);
const CLAIM_NAME = /^[A-Za-z0-9._-]{1,64}$/u;

export function elapsed(started: bigint): number {
  return Number((process.hrtime.bigint() - started) / 1_000_000n);
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>((settle) => setTimeout(settle, ms));
}

export function tailBuffer(limit: number) {
  let text = '';
  return {
    push(chunk: string) {
      text += chunk;
      if (text.length > limit) text = text.slice(text.length - limit);
    },
    text: () => text,
  };
}

export function tailLines(text: string, count = TAIL_LINES): string {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== '');
  return lines.slice(Math.max(0, lines.length - count)).join('\n');
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

const redactText = (text: string): string =>
  text.replace(SECRET_TEXT, (match: string, ...args: unknown[]) => {
    const groups = args.at(-1);
    if (typeof groups !== 'object' || groups === null) return match;
    const query = 'query' in groups && typeof groups.query === 'string' ? groups.query : undefined;
    const queryName = 'queryName' in groups && typeof groups.queryName === 'string' ? groups.queryName : undefined;
    const queryValue = 'queryValue' in groups && typeof groups.queryValue === 'string' ? groups.queryValue : undefined;
    if (query !== undefined && queryName !== undefined && queryValue !== undefined) {
      if (isSecretParam(queryName)) return `${query}[redacted]`;
      return `${query}${redactText(queryValue)}`;
    }
    const authorization = 'authorization' in groups && typeof groups.authorization === 'string' ? groups.authorization : undefined;
    const bearer = 'bearer' in groups && typeof groups.bearer === 'string' ? groups.bearer : undefined;
    const assignment = 'assignment' in groups && typeof groups.assignment === 'string' ? groups.assignment : undefined;
    const prefix = authorization ?? bearer ?? assignment;
    return prefix === undefined ? match : `${prefix}[redacted]`;
  });

export const redact = redactText;

export function evidenceLine(metric: string, baseline: string, treatment: string, delta: string, threshold: string): string {
  return `${metric}：基线 ${baseline}；处理 ${treatment}；差值 ${delta}；阈值 ${threshold}`;
}

export function claimOf(raw: string | undefined, fallback: string): string {
  const claim = raw === undefined || raw === '' ? fallback : String(raw);
  if (!CLAIM_NAME.test(claim) || claim === '.' || claim === '..' || claim.endsWith('.')) {
    throw new Error(`主张名只能用字母、数字、点、下划线与连字符，且不能是点路径：${claim}`);
  }
  return claim;
}

export function artifactDirOf(claim: string): string {
  return join(ARTIFACT_ROOT, claimOf(claim, ''));
}

export async function assertOwnedArtifactPath(target: string): Promise<string> {
  const root = resolve(ARTIFACT_ROOT);
  const resolved = resolve(target);
  const rel = relative(root, resolved);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`拒绝访问 ${target}：它不在 ${ARTIFACT_ROOT} 的 claim 内`);
  }
  let current = root;
  for (const part of [null, ...rel.split(sep).filter((segment) => segment !== '')]) {
    if (part !== null) current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error(`拒绝访问 ${current}：检测到符号链接或目录联接`);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') break;
      throw error;
    }
  }
  return resolved;
}

export async function resolveClaimSessionPath(sessionPath: string): Promise<{ claim: string; sessionPath: string }> {
  const resolved = await assertOwnedArtifactPath(sessionPath);
  const rel = relative(resolve(ARTIFACT_ROOT), resolved);
  const parts = rel.split(sep);
  if (parts.length !== 2 || parts[1] !== 'session.json') throw new Error('会话文件不是主张目录下的 session.json');
  return { claim: claimOf(parts[0], ''), sessionPath: resolved };
}

export async function removeQuietly(target: string): Promise<void> {
  await rm(await assertOwnedArtifactPath(target), { recursive: true, force: true });
}

export async function pruneArtifactRoot(): Promise<void> {
  const root = resolve(ARTIFACT_ROOT);
  const info = await lstat(root).catch(() => null);
  if (info === null || info.isSymbolicLink()) return;
  const entries = await readdir(root).catch(() => null);
  if (entries?.length === 0) await rmdir(root).catch(() => undefined);
}

export function finish(verdict: Verdict, details?: string[]): void {
  for (const line of details ?? []) console.log(line);
  console.log(verdict);
  process.exitCode = VERDICT_CODES[verdict];
}
