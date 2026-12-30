import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
    const start = (seconds: number, offset = 0) => {
      const child = fork(join(import.meta.dirname, 'support/cooldown-worker.ts'), ['search', '429', String(seconds), String(offset)], {
        execArgv: [],
        silent: true,
        timeout: 15000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_REACH_STATE_DIR: dir, FIXTURE_KEY: 'fixture-secret-race' },
      });
      let output = '';
      child.stdout?.on('data', (chunk) => {
        output += chunk;
      });
      const done = new Promise<number | null>((resolve) => child.once('close', resolve));
      const waiting = new Promise<void>((resolve, reject) => {
        child.once('message', (message) => (message === 'waiting' ? resolve() : reject(new Error('Invalid barrier'))));
        child.once('error', reject);
        child.once('exit', () => reject(new Error('Worker exited before response barrier')));
      });
      return {
        child,
        waiting,
        done,
        finish: async () => {
          child.send('release');
          assert.equal(await done, 0);
          assert.equal(output.trim(), 'outbound=1');
        },
      };
    };
    for (const offset of [0, 1000]) {
      const long = start(60, offset),
        short = start(10, -offset);
      try {
        await Promise.all([long.waiting, short.waiting]);
        const writers = offset === 0 ? [long, short] : [short, long];
        for (const worker of writers) await worker.finish();
        assert.equal(await run('race', 200, 0, 10000 - offset), 'outbound=0');
        assert.equal(await run('race', 200, 0, 59999 + offset), 'outbound=0');
        assert.equal(await run('race', 200, 0, 60000 + offset), 'outbound=1');
      } finally {
        for (const worker of [short, long]) if (worker.child.exitCode === null) worker.child.kill();
        await Promise.all([short.done, long.done]);
      }
    }
    assert.equal(await run('a', 429, 60), 'outbound=1');
    const paths = await readdir(dir, { recursive: true });
    const marker = paths.find((path) => path.endsWith('.json'));
    assert.ok(marker);
    assert.ok(!marker.includes('fixture-secret'));
    assert.deepEqual(JSON.parse(await readFile(join(dir, marker), 'utf8')), { until: 1800000060000 });
    const corrupt = marker.replace(/-\d+\.json$/u, '-1800000090000.json');
    assert.notEqual(corrupt, marker);
    await writeFile(join(dir, corrupt), '{"until":', { flag: 'wx' });
    await writeFile(join(dir, dirname(marker), '.pending.tmp'), '{"until":1800000090000}', { flag: 'wx' });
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
