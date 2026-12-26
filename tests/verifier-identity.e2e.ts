import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

import {
  DEFAULT_TAG,
  DEFAULT_VERSION,
  FULL_SHA_A,
  FULL_SHA_B,
  createTempGitRepo,
  removeTempDir,
  sha256Hex,
} from './support/release-helpers.ts';

const VERIFY_SCRIPT = resolve(fileURLToPath(new URL('../scripts/verify-published.ts', import.meta.url)));
const RELEASE_HELPERS = fileURLToPath(new URL('./support/release-helpers.ts', import.meta.url));
const REPOSITORY = 'qikairo7/dsh-reach';

interface VerifierCliFixture {
  headSha: string;
  tarball: Buffer;
  run: (options?: { verifierSha?: string; releaseSha?: string; tag?: string; version?: string; actions?: boolean }) => {
    status: number | null;
    stdout: string;
    stderr: string;
    output: string;
  };
  cleanup: () => void;
}

function createVerifierCliFixture(): VerifierCliFixture {
  const repo = createTempGitRepo('verifier-checkout-');
  const cleanup = () => removeTempDir(repo.dir);
  try {
    const tarball = Buffer.from('published release bytes');
    const bootstrapPath = join(repo.dir, 'verifier-preload.mjs');
    writeFileSync(
      bootstrapPath,
      [
        `import { createMockPublishedWorld } from ${JSON.stringify(pathToFileURL(RELEASE_HELPERS).href)};`,
        `const tarball = Buffer.from(${JSON.stringify(tarball.toString('base64'))}, 'base64');`,
        'globalThis.fetch = createMockPublishedWorld(tarball).fetchImpl;',
      ].join('\n'),
    );
    let invocation = 0;
    const run = (options: { verifierSha?: string; releaseSha?: string; tag?: string; version?: string; actions?: boolean } = {}) => {
      invocation += 1;
      const outputPath = join(repo.dir, `output-${invocation}.txt`);
      writeFileSync(outputPath, '');
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          pathToFileURL(bootstrapPath).href,
          VERIFY_SCRIPT,
          REPOSITORY,
          options.tag ?? DEFAULT_TAG,
          options.releaseSha ?? FULL_SHA_A,
          options.version ?? DEFAULT_VERSION,
        ],
        {
          cwd: repo.dir,
          encoding: 'utf8',
          windowsHide: true,
          env: {
            PATH: process.env.PATH ?? '',
            GITHUB_OUTPUT: outputPath,
            ...(options.verifierSha === undefined ? {} : { VERIFIER_SHA: options.verifierSha }),
            ...(options.actions === true ? { GITHUB_ACTIONS: 'true' } : {}),
          },
          timeout: 30_000,
        },
      );
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        output: readFileSync(outputPath, 'utf8'),
      };
    };
    return { headSha: repo.headSha, tarball, run, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

test.describe('发布验证器身份与摘要', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('可信主线验证器可核验历史发布目标并输出真实摘要', async () => {
    const fixture = createVerifierCliFixture();
    try {
      const result = fixture.run({ verifierSha: fixture.headSha, actions: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('published verification ok');
      expect(result.output).toBe(`artifact_digest=${sha256Hex(fixture.tarball)}\n`);
      expect(fixture.headSha).not.toBe(FULL_SHA_A);
    } finally {
      fixture.cleanup();
    }
  });

  test('验证器提交缺失或不匹配时拒绝且不输出摘要', async () => {
    const fixture = createVerifierCliFixture();
    try {
      const missing = fixture.run({ actions: true });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('VERIFIER_SHA is required');
      expect(missing.output).toBe('');

      const mismatch = fixture.run({ verifierSha: FULL_SHA_B, actions: true });
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain('does not match trusted checkout HEAD');
      expect(mismatch.output).toBe('');
    } finally {
      fixture.cleanup();
    }
  });

  test('发布提交或标签不匹配时拒绝且不输出摘要', async () => {
    const fixture = createVerifierCliFixture();
    try {
      const wrongSha = fixture.run({ verifierSha: fixture.headSha, releaseSha: FULL_SHA_B, actions: true });
      expect(wrongSha.status).toBe(1);
      expect(wrongSha.stderr).toContain('GitHub tag does not point at the exact published commit');
      expect(wrongSha.output).toBe('');

      const wrongTag = fixture.run({ verifierSha: fixture.headSha, tag: `invalid-${DEFAULT_TAG}`, actions: true });
      expect(wrongTag.status).toBe(1);
      expect(wrongTag.stderr).toContain('tag must match v<version>');
      expect(wrongTag.output).toBe('');
    } finally {
      fixture.cleanup();
    }
  });
});
