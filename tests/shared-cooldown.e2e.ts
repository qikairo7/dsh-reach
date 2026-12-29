import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'e2e';

test('多进程按来源、方法和实际 Key 共享明确的 429 期限', { platforms: ['node'], tags: ['smoke'] }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cooldown-'));
  async function run(key: string, status = 200, seconds = 0, offset = 0, task = 'search') {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(import.meta.dirname, 'support/cooldown-worker.ts'), task, String(status), String(seconds), String(offset)],
      {
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_REACH_STATE_DIR: dir, FIXTURE_KEY: 'fixture-secret-' + key },
        timeout: 15000,
        windowsHide: true,
      },
    );
    return stdout.trim();
  }
  try {
    assert.equal(await run('a', 429, 60), 'outbound=1');
    const paths = await readdir(dir, { recursive: true });
    const marker = paths.find((path) => path.endsWith('.json'));
    assert.ok(marker);
    assert.ok(!marker.includes('fixture-secret'));
    assert.deepEqual(JSON.parse(await readFile(join(dir, marker), 'utf8')), { until: 1800000060000 });
    assert.equal(await run('a'), 'outbound=0');
    assert.equal(await run('b'), 'outbound=1');
    assert.equal(await run('a', 200, 0, 0, 'fetch'), 'outbound=1');
    assert.equal(await run('c', 429), 'outbound=1');
    assert.equal(await run('c'), 'outbound=1');
    assert.equal(await run('a', 200, 0, 60000), 'outbound=1');
    assert.ok(!(await readdir(dir, { recursive: true })).includes(marker));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
