import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrivateKey, sign } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fetchPullRequest, resolvePullRequestNumber, ghJson } from './collect.ts';
import { dispatchAllowed, gitText, revision, verifyReceipt, type Verdict } from './independent.ts';

const repo = 'qikairo7/dsh-reach';

export function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error('Missing ' + key);
  return value;
}

export function output(name: string, value: string) {
  if (!/^[a-zA-Z0-9_.-]+$/u.test(value) || value.length > 100000) throw new Error('Invalid job output');
  appendFileSync(required('GITHUB_OUTPUT'), name + '=' + value + '\n');
}

function current() {
  if (required('GITHUB_REPOSITORY') !== repo || required('GITHUB_REF') !== 'refs/heads/main') throw new Error('Untrusted workflow');
  const raw = process.env.PR_NUMBER;
  if (raw && !/^[1-9]\d*$/u.test(raw)) throw new Error('Invalid PR');
  const pr = resolvePullRequestNumber(repo, raw, process.env.HEAD_SHA);
  const identity = fetchPullRequest(repo, pr);
  const { baseSha, headSha } = identity;
  if (
    identity.number !== pr ||
    identity.state !== 'open' ||
    identity.draft ||
    identity.headRepo !== repo ||
    identity.baseRef !== 'main' ||
    baseSha !== required('GITHUB_SHA') ||
    baseSha !== gitText('rev-parse', 'HEAD').trim() ||
    (process.env.HEAD_SHA && process.env.HEAD_SHA !== headSha)
  )
    throw new Error('STALE or ineligible PR');
  gitText('fetch', '--no-tags', '--no-write-fetch-head', 'origin', headSha);
  const rev = revision(repo, pr, baseSha, headSha);
  if (rev.mergeBase !== baseSha || rev.paths.some((path) => path.startsWith('.github/workflows/')))
    throw new Error('Requires explicit review or update from main');
  return rev;
}

export function attempt() {
  return required('GITHUB_RUN_ID') + '.' + required('GITHUB_RUN_ATTEMPT');
}

function dispatch() {
  const key = required('REVIEW_SIGNER');
  delete process.env.REVIEW_SIGNER;
  const expected = current();
  const packet = JSON.parse(Buffer.from(required('DECISION'), 'base64url').toString('utf8'));
  const verdict: Verdict = packet.verdict;
  if (packet.attempt !== attempt() || !isDeepStrictEqual(verdict.revision, expected) || verdict.prior !== null)
    throw new Error('STALE run');
  const body = Buffer.from(JSON.stringify(verdict)).toString('base64url');
  const receipt = body + '.' + sign(null, Buffer.from(body), createPrivateKey(key)).toString('base64url');
  if (receipt.length > 60000) throw new Error('Receipt too large');
  verifyReceipt(receipt, required('CLOUD_REVIEW_PUBLIC_KEY'), expected);
  if (!dispatchAllowed(expected)) {
    writeFileSync(join(required('RUNNER_TEMP'), 'review.receipt'), receipt, { mode: 0o600, flag: 'wx' });
    output('manual_review', 'true');
    console.log('Review verified; automatic merge not authorized for PR ' + expected.pr);
    return;
  }
  ghJson('repos/' + repo + '/actions/workflows/green-zone.yml/dispatches', {
    method: 'POST',
    input: { ref: 'main', inputs: { pr_number: String(expected.pr), review_receipt: receipt } },
  });
}

if (import.meta.main) {
  if (process.argv[2] === 'resolve') {
    const rev = current();
    output('pr', String(rev.pr));
    output('head', rev.head);
  } else if (process.argv[2] === 'sign') dispatch();
  else throw new Error('Expected resolve or sign');
}
