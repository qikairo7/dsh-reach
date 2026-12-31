import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { makeFixture, readReport, runNode, writeProbeTest } from './support/e2e-fixture.ts';

const hostBoundary = `
  import { appendFileSync, mkdirSync } from 'node:fs';
  mkdirSync('.e2e', { recursive: true });
  export async function reserveModelPort() { return 19847; }
  export async function flushRemainingCoverage() {}
  export async function startIsolatedHost(options) {
    appendFileSync('.e2e/host-events.jsonl', JSON.stringify({ stage: 'start', slot: options.slot }) + '\\n');
    return {
      slot: options.slot, origin: 'http://127.0.0.1:19847',
      publicSessionPath: options.publicSessionPath, networkLogPath: options.networkLogPath,
      async dumpCoverage() {},
      async stop() {},
    };
  }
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

test.describe('E2E internal reporter output bounds', { platforms: ['node'], tags: ['smoke', 'e2e-cli'] }, () => {
  test('internal shard runs write reports without printing full JSON to stdout', () => {
    const fixture = fixtureForHosts();
    try {
      const plain = runHosts(fixture.root, 2, {});
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stdout).not.toContain('"schemaVersion"');
      expect(plain.stdout).toContain('Merged E2E:');
      const explicit = runHosts(fixture.root, 2, {}, ['--reporter', 'json']);
      expect(explicit.code, explicit.stderr).toBe(0);
      const start = explicit.stdout.indexOf('{\n  "schemaVersion"');
      expect(start).toBeGreaterThanOrEqual(0);
      const document = JSON.parse(explicit.stdout.slice(start)) as { schemaVersion: string };
      expect(document.schemaVersion).toBe('report-1');
      expect(explicit.stdout.slice(start)).toBe(`${JSON.stringify(document, null, 2)}\n`);
      expect(readReport(join(fixture.root, '.e2e/run')).run.summary?.passed).toBe(2);
    } finally {
      fixture.dispose();
    }
  });

  test('parallel shards still execute only selected files and expose merged summary', () => {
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
});
