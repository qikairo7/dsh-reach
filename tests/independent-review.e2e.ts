import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { expectThrows } from './support/assert-throws.ts';

test('独立审查命令绑定双侧路径、版本、角色和证据，拒绝过期或伪造的批准', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-revision-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    const commit = () => {
      git('add', '.');
      git('commit', '-qm', 'snapshot');
      return git('rev-parse', 'HEAD');
    };
    git('init', '--quiet', '--template=');
    writeFileSync(join(cwd, 'quota.ts'), 'export const count=1;\n');
    const base = commit();
    renameSync(join(cwd, 'quota.ts'), join(cwd, 'other.ts'));
    const head = commit();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const cli = (mode: string, input = '', target = head) =>
      execFileSync(
        process.execPath,
        [resolve(import.meta.dirname, '../scripts/pr-review/independent.ts'), mode, 'owner/repo', '42', base, target],
        {
          cwd,
          encoding: 'utf8',
          input,
          timeout: 15000,
          windowsHide: true,
          stdio: 'pipe',
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            REVIEW_PUBLIC_KEY: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
          },
        },
      );
    const revision = JSON.parse(cli('request'));
    expect(revision).toMatchObject({
      policy: 2,
      base,
      head,
      mergeBase: base,
      paths: ['other.ts', 'quota.ts'],
      roles: ['regression', 'acceptance', 'security'],
      e2e: 'full',
    });
    const reports = revision.roles.map((role: string) => ({
      role,
      status: 'PASS',
      evidence: ['quota.ts:1 renamed without changing behavior', 'other.ts:1 preserves count'],
      missing: [],
      findings: [],
      suggestions: [],
      unread: [],
    }));
    const encode = (changes: object = {}, key = privateKey) => {
      const body = Buffer.from(JSON.stringify({ revision, reports, timestamp: Date.now(), prior: null, ...changes })).toString('base64url');
      return body + '.' + sign(null, Buffer.from(body), key).toString('base64url');
    };
    const good = encode();
    expect(JSON.parse(cli('verify', good)).revision).toEqual(revision);
    const withSuggestion = encode({ reports: [...reports.slice(0, 2), { ...reports[2], suggestions: ['minor suggestion'] }] });
    expect(JSON.parse(cli('verify', withSuggestion)).revision).toEqual(revision);
    expectThrows(() => cli('verify', JSON.stringify({ revision, reports })), 'Untrusted reviewer');
    expectThrows(() => cli('verify', encode({}, generateKeyPairSync('ed25519').privateKey)), 'Untrusted reviewer');
    for (const change of [
      { timestamp: 0 },
      { revision: { ...revision, policy: 1 } },
      { revision: { ...revision, pr: 43 } },
      { revision: { ...revision, digest: 'fake' } },
      { revision: { ...revision, paths: ['other.ts'] } },
    ])
      expectThrows(() => cli('verify', encode(change)), 'STALE');
    for (const change of [
      { unread: ['quota.ts'] },
      { status: 'BLOCKED' },
      { status: 'INCOMPLETE' },
      { missing: ['caller'] },
      { evidence: [] },
      { evidence: ['ok'] },
      { evidence: ['quota.ts:1 original', 'other.ts:999999 nonexistent'] },
      { evidence: ['quota.ts:1 old version only'] },
      { findings: ['regression'] },
      { suggestions: ['1', '2', '3', '4'] },
    ]) {
      expectThrows(() => cli('verify', encode({ reports: [...reports.slice(0, 2), { ...reports[2], ...change }] })), 'INCOMPLETE');
    }
    expectThrows(() => cli('verify', encode({ reports: reports.slice(0, 2) })), 'INCOMPLETE');
    writeFileSync(join(cwd, 'other.ts'), 'export const count=2;\n');
    const updated = commit();
    expectThrows(() => cli('verify', good, updated), 'STALE');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
