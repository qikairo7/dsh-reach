import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'e2e';

const VERIFY_SCRIPT = fileURLToPath(new URL('../scripts/verify-live.ts', import.meta.url));

function runVerify(args: string[], env: NodeJS.ProcessEnv): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [VERIFY_SCRIPT, ...args], { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
}

test.describe('release script audit regressions', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('verdict evidence is truncated by UTF-8 bytes without splitting a character', { tags: ['good'] }, async () => {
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
      rmSync(artifact, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
