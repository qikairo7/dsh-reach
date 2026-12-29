import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { classifyPullPaths } from '../green-zone.ts';
import { assertRepo, assertSha } from './transport.ts';

export function gitText(...args: string[]) {
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
}

function pathsBetween(base: string, head: string) {
  const paths = gitText('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base, head)
    .split('\0')
    .filter(Boolean);
  if (!paths.length || paths.some((path) => Array.from(path).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 92 || c === '�')))
    throw new Error('Invalid review paths');
  return paths.sort();
}

export function diffText(base: string, head: string) {
  return gitText(
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--no-color',
    '--full-index',
    '--binary',
    '--diff-algorithm=myers',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    base,
    head,
  );
}

export function revision(repo: string, pr: number, base: string, head: string) {
  assertRepo(repo);
  assertSha(base, 'main');
  assertSha(head, 'head');
  if (!Number.isSafeInteger(pr) || pr < 1) throw new Error('Invalid PR number');
  const mergeBase = assertSha(gitText('merge-base', '--all', base, head).trim(), 'merge base');
  const paths = pathsBetween(mergeBase, head);
  const plan = classifyPullPaths(paths, base, head);
  const roles = ['regression'];
  if (plan.e2e !== 'logic') roles.push('acceptance');
  if (plan.redLinePaths.length) roles.push('security');
  const digest = createHash('sha256').update(diffText(mergeBase, head)).digest('hex');
  return { policy: 1, repo, pr, base, mergeBase, head, paths, digest, roles, e2e: plan.e2e };
}

export type Revision = ReturnType<typeof revision>;
export interface Assessment {
  role: string;
  status: 'PASS' | 'INCOMPLETE' | 'BLOCKED' | 'STALE';
  evidence: string[];
  missing: string[];
  findings: string[];
  unread: string[];
}
export interface Verdict {
  revision: Revision;
  reports: Assessment[];
  prior: string | null;
  timestamp: number;
}

export function callerEvidence(current: Revision, from: string) {
  const imports = current.paths
    .filter((path) => path.startsWith('src/') && path.endsWith('.ts'))
    .map((path) => '/' + path.split('/').at(-1));
  if (!imports.length) return [];
  return [from, current.head].map((sha) => {
    const args = imports.flatMap((target) => ['-e', target]);
    let lines: string;
    try {
      lines = gitText('grep', '--no-textconv', '-I', '-n', '-F', '-C', '4', ...args, sha, '--', 'src', 'tests');
    } catch (error) {
      if (typeof error !== 'object' || !error || !('status' in error) || error.status !== 1) throw error;
      lines = '';
    }
    return { sha, readOnlyScope: ['src', 'tests'], references: lines };
  });
}

export function locations(expected: Revision) {
  return expected.paths.map((path) => {
    const patch = gitText('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', expected.mergeBase, expected.head, '--', path);
    const spans = Array.from(patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gmu), ([, a, b, c, d]) => {
      const size = Number(d ?? 1);
      return size ? [Number(c), size] : [Number(a), Number(b ?? 1)];
    });
    return { path, spans };
  });
}

function complete(report: Assessment, role: string, paths: ReturnType<typeof locations>) {
  return (
    report?.role === role &&
    report.status === 'PASS' &&
    [report.missing, report.findings, report.unread].every((a) => Array.isArray(a) && a.length === 0) &&
    Array.isArray(report.evidence) &&
    report.evidence.length > 0 &&
    report.evidence.every((item) => typeof item === 'string' && item.trim().length > 0) &&
    paths.every(({ path, spans }) =>
      report.evidence.some((item) => {
        if (!item.startsWith(path + ':')) return false;
        const match = /^([1-9][0-9]*)\s+\S/u.exec(item.slice(path.length + 1));
        const line = Number(match?.[1]);
        return spans.some(([start, size]) => line >= start && line < start + size);
      }),
    )
  );
}

export function verifyReceipt(encoded: string, publicKey: string, expected: Revision): Verdict {
  const key = createPublicKey(publicKey);
  const [body, signature, ...rest] = encoded.split('.');
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    !body ||
    !signature ||
    rest.length ||
    !verify(null, Buffer.from(body), key, Buffer.from(signature, 'base64url'))
  )
    throw new Error('Untrusted reviewer');
  const result: Verdict = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (
    !isDeepStrictEqual(result.revision, expected) ||
    (result.prior !== null && !delta(revision(expected.repo, expected.pr, expected.base, assertSha(result.prior, 'prior')), expected)) ||
    !Number.isSafeInteger(result.timestamp) ||
    result.timestamp > Date.now() + 60000 ||
    Date.now() - result.timestamp > 86400000
  )
    throw new Error('STALE review');
  const paths = locations(expected);
  if (
    !Array.isArray(result.reports) ||
    result.reports.length !== expected.roles.length ||
    !expected.roles.every((role, i) => complete(result.reports[i], role, paths))
  )
    throw new Error('INCOMPLETE or BLOCKED review');
  return result;
}

export function delta(previous: Revision, next: Revision) {
  if (
    previous.repo !== next.repo ||
    previous.pr !== next.pr ||
    previous.base !== next.base ||
    previous.mergeBase !== next.mergeBase ||
    previous.policy !== next.policy ||
    previous.head === next.head ||
    !isDeepStrictEqual(previous.roles, next.roles) ||
    !isDeepStrictEqual(previous.paths, next.paths) ||
    gitText('merge-base', previous.head, next.head).trim() !== previous.head
  )
    return null;
  const changed = pathsBetween(previous.head, next.head);
  return changed.every((file) => previous.paths.includes(file)) ? changed : null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, repo, pr, base, head] = process.argv.slice(2);
  const expected = revision(repo, Number(pr), base, head);
  if (mode === 'request') console.log(JSON.stringify(expected));
  else if (mode === 'verify') {
    const verdict = verifyReceipt(readFileSync(0, 'utf8').trim(), process.env.REVIEW_PUBLIC_KEY ?? '', expected);
    console.log(JSON.stringify(verdict));
  } else throw new Error('Expected request or verify');
}
