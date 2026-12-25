import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'e2e';

import { buildAndPack } from '../scripts/verify-live.ts';
import { envFor, removeQuietly } from '../scripts/verify-live/shared.ts';

const VERIFY_SCRIPT = fileURLToPath(new URL('../scripts/verify-live.ts', import.meta.url));

function runVerify(args: string[], env: NodeJS.ProcessEnv): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [VERIFY_SCRIPT, ...args], { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
}

test.describe('release script audit regressions', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('isolated host preserves network fixture and repository environment', () => {
    const env = envFor(join(tmpdir(), 'audit-home'), 'web');
    expect(env.DSH_E2E_NETWORK_FIXTURE).toBe(process.env.DSH_E2E_NETWORK_FIXTURE);
    expect(env.DSH_E2E_REPO_ROOT).toBe(process.env.DSH_E2E_REPO_ROOT);
    expect(env.DSH_E2E_NETWORK_LOG).toBe(process.env.DSH_E2E_NETWORK_LOG);
  });

  test('live packaging replaces stale tarballs before selecting the newly produced package', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verify-live-pack-'));
    const claim = `w5-pack-${process.pid}`;
    const artifact = resolve(tmpdir(), 'dsh-reach-verify', claim);
    const packDir = join(artifact, 'run', 'pack');
    try {
      mkdirSync(join(root, 'logs'), { recursive: true });
      mkdirSync(packDir, { recursive: true });
      writeFileSync(join(packDir, 'stale.tgz'), 'stale');
      writeFileSync(
        join(root, 'pnpm.mjs'),
        `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const destination = process.argv[process.argv.indexOf('--pack-destination') + 1];
writeFileSync(join(destination, 'fresh.tgz'), 'fresh');
`,
      );
      const packed = await buildAndPack(
        { command: process.execPath, prefix: [join(root, 'pnpm.mjs')], source: 'fixture' },
        join(root, 'logs'),
        packDir,
      );
      expect(packed.failure).toBeUndefined();
      if (packed.failure !== undefined) throw new Error(packed.failure);
      expect(packed.tarball).toBe(join(packDir, 'fresh.tgz'));
      expect(readFileSync(packed.tarball, 'utf8')).toBe('fresh');
    } finally {
      await removeQuietly(artifact);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('verdict evidence is truncated by UTF-8 bytes without splitting a character', async () => {
    test.setTimeout(60_000);
    const root = mkdtempSync(join(tmpdir(), 'verify-live-evidence-'));
    const claim = `w5-evidence-${process.pid}`;
    const artifact = resolve(tmpdir(), 'dsh-reach-verify', claim);
    try {
      const evidencePath = join(root, 'evidence.txt');
      writeFileSync(evidencePath, '界'.repeat(20_000));
      const result = runVerify(['--verdict', 'VERIFIED', '--claim', claim, '--evidence', evidencePath], process.env);
      expect(result.status).toBe(0);
      const verdict = readFileSync(join(artifact, 'verdict.md'), 'utf8');
      const evidence = verdict.split('## 证据\n\n')[1]?.trimEnd() ?? '';
      expect(Buffer.byteLength(evidence, 'utf8')).toBeLessThanOrEqual(32 * 1024);
      expect(evidence).toBe('界'.repeat(10_922));
    } finally {
      await removeQuietly(artifact);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
