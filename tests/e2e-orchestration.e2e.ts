import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { makeFixture, readReport, readVerification, runNode, runWrapper, writeProbeTest } from './support/e2e-fixture.ts';

const hostBoundary = `
  import { appendFileSync, mkdirSync } from 'node:fs';
  mkdirSync('.e2e', { recursive: true });
  function record(stage, slot) {
    appendFileSync('.e2e/host-events.jsonl', JSON.stringify({ stage, slot }) + '\\n');
  }
  export async function reserveModelPort() { return 19847; }
  export async function flushRemainingCoverage() {}
  export async function startIsolatedHost(options) {
    record('start', options.slot);
    if (process.env.FAIL_START === String(options.slot)) throw new Error('fixture host start failed');
    return {
      slot: options.slot, origin: 'http://127.0.0.1:19847',
      publicSessionPath: options.publicSessionPath, networkLogPath: options.networkLogPath,
      async dumpCoverage() {
        record('dump', options.slot);
        if (process.env.FAIL_DUMP === String(options.slot)) throw new Error('fixture coverage dump failed');
      },
      async stop() {
        record('stop', options.slot);
        if (process.env.FAIL_STOP === String(options.slot)) throw new Error('fixture host cleanup failed');
      },
    };
  }
`;

const mergeBoundary = `
  import cp from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  const spawn = cp.spawn;
  cp.spawn = (command, args, options) => {
    if (command !== process.execPath || args[1] !== 'merge-reports') return spawn(command, args, options);
    const script = "const { spawnSync } = require('node:child_process');" +
      "const { writeFileSync } = require('node:fs');" +
      "const result = spawnSync(process.execPath, JSON.parse(process.env.MERGE_ARGS), { stdio: 'inherit' });" +
      "writeFileSync('.e2e/merge-finished', String(result.status));" +
      "process.exitCode = result.status === 0 ? 1 : (result.status ?? 2);";
    return spawn(command, ['-e', script], { ...options, env: { ...options.env, MERGE_ARGS: JSON.stringify(args) } });
  };
  syncBuiltinESMExports();
`;

function fixtureForHosts() {
  const fixture = makeFixture();
  writeFileSync(join(fixture.root, 'scripts/e2e-host.ts'), hostBoundary);
  writeFileSync(
    join(fixture.root, 'scripts/pack-cache.ts'),
    "export async function packWithCache() { return { tarball: 'unused-fixture-package.tgz' }; }\n",
  );
  writeFileSync(
    join(fixture.root, 'e2e.config.ts'),
    "const engine = (name) => ({ name, version: '1.0.0', platform: 'node', appIdentity: () => name });\nexport default { tests: 'tests/**/*.e2e.ts', targets: [{ name: 'desktop', engine: engine('desktop') }], workers: 1, retries: 0 };\n",
  );
  writeProbeTest(fixture.root, 'first-host-case', 'expect(1).toBe(1);');
  writeProbeTest(fixture.root, 'second-host-case', 'expect(2).toBe(2);');
  return fixture;
}

function runHosts(root: string, workers: number, env: NodeJS.ProcessEnv, selection: string[] = []) {
  return runNode(
    join(root, 'scripts/e2e-run.ts'),
    ['--target', 'desktop', '--workers', String(workers), '--fast', '--output', '.e2e/run', ...selection],
    root,
    env,
    120_000,
  );
}

function stages(root: string, stage: string): number[] {
  return readFileSync(join(root, '.e2e/host-events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { stage: string; slot: number })
    .filter((row) => row.stage === stage)
    .map((row) => row.slot)
    .sort();
}

test.describe('E2E orchestration CLI failures', { platforms: ['node'], tags: ['smoke', 'e2e-cli'] }, () => {
  test('parallel shards execute only the selected file when another file has the same title', () => {
    const fixture = fixtureForHosts();
    try {
      writeProbeTest(fixture.root, 'same-title-a', 'expect(1).toBe(1);');
      copyFileSync(join(fixture.root, 'tests/same-title-a.e2e.ts'), join(fixture.root, 'tests/same-title-b.e2e.ts'));
      const result = runHosts(fixture.root, 2, {}, ['tests/same-title-a.e2e.ts']);
      expect(result.code, result.stderr).toBe(0);
      const rows = readReport(join(fixture.root, '.e2e/run')).run.results ?? [];
      expect(rows.filter((row) => row.kind === 'test' && row.selected).map((row) => row.file)).toEqual(['tests/same-title-a.e2e.ts']);
      expect(readReport(join(fixture.root, '.e2e/run')).run.summary).toMatchObject({ selected: 1, passed: 1, failed: 0 });
    } finally {
      fixture.dispose();
    }
  });

  test('an owned lock release error rejects the process and its metadata without hiding the retained lock', () => {
    const fixture = makeFixture();
    try {
      writeProbeTest(fixture.root, 'lock-release', 'expect(true).toBe(true);');
      writeFileSync(
        join(fixture.root, 'lock-boundary.mjs'),
        "import fs from 'node:fs';\n" +
          "import { syncBuiltinESMExports } from 'node:module';\n" +
          'const remove = fs.rmSync;\n' +
          'fs.rmSync = (path, options) => {\n' +
          "  if (String(path).endsWith('runner.lock')) throw new Error('fixture lock release denied');\n" +
          '  return remove(path, options);\n' +
          '};\n' +
          'syncBuiltinESMExports();\n',
      );
      const output = join(fixture.root, '.e2e/run');
      const result = runWrapper(fixture.root, output, ['--fast'], { NODE_OPTIONS: '--import ./lock-boundary.mjs' });
      expect(result.error).toBeUndefined();
      expect(result.code, result.stderr).toBe(1);
      expect(result.stderr).toContain('Unable to release the E2E runner lock');
      expect(readVerification(output)).toMatchObject({ unchanged: true, exitCode: 1 });
      const lock = JSON.parse(readFileSync(join(fixture.root, '.e2e/runner.lock'), 'utf8'));
      expect(lock.token).toBe(readVerification(output).id);
      expect(readReport(output).run.summary?.passed).toBe(1);
    } finally {
      fixture.dispose();
    }
  });

  test('coverage failures and cleanup failures reject success after attempting every host teardown', () => {
    test.setTimeout(180_000);
    for (const workers of [1, 2]) {
      for (const failure of ['FAIL_DUMP', 'FAIL_STOP']) {
        const fixture = fixtureForHosts();
        try {
          const result = runHosts(fixture.root, workers, { [failure]: '1' });
          expect(result.code, result.stderr).toBe(1);
          expect(result.error).toBeUndefined();
          const slots = workers === 1 ? [1] : [1, 2];
          expect(stages(fixture.root, 'start')).toEqual(slots);
          expect(stages(fixture.root, 'dump')).toEqual(slots);
          expect(stages(fixture.root, 'stop')).toEqual(slots);
          expect(readVerification(join(fixture.root, '.e2e/run'))).toMatchObject({ exitCode: 1, unchanged: true });
          expect(readReport(join(fixture.root, '.e2e/run')).run.summary?.passed).toBe(2);
        } finally {
          fixture.dispose();
        }
      }
    }
  });

  test('a failed startup preserves the cleanup error and attempts teardown for every ready host', () => {
    const fixture = fixtureForHosts();
    try {
      const result = runHosts(fixture.root, 2, { FAIL_START: '2', FAIL_STOP: '1' });
      expect(result.code, result.stderr).toBe(1);
      expect(result.stderr).toContain('fixture host start failed');
      expect(result.stderr).toContain('cleanup: fixture host cleanup failed');
      expect(stages(fixture.root, 'start')).toEqual([1, 2]);
      expect(stages(fixture.root, 'stop')).toEqual([1]);
      expect(readVerification(join(fixture.root, '.e2e/run')).exitCode).toBe(1);
    } finally {
      fixture.dispose();
    }
  });

  test('merge exit 1 cannot become success even when a complete passing native report exists', () => {
    const fixture = fixtureForHosts();
    try {
      writeFileSync(join(fixture.root, 'merge-boundary.mjs'), mergeBoundary);
      const result = runHosts(fixture.root, 2, { NODE_OPTIONS: '--import ./merge-boundary.mjs' });
      expect(result.error).toBeUndefined();
      expect(result.code, result.stderr).toBe(1);
      expect(readFileSync(join(fixture.root, '.e2e/merge-finished'), 'utf8')).toBe('0');
      expect(readReport(join(fixture.root, '.e2e/run')).run.summary?.passed).toBe(2);
      expect(readVerification(join(fixture.root, '.e2e/run'))).toMatchObject({ exitCode: 1, unchanged: true });
      expect(stages(fixture.root, 'stop')).toEqual([1, 2]);
    } finally {
      fixture.dispose();
    }
  });
});
