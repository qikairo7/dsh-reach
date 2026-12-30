import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { makeFixture, runNode } from './support/e2e-fixture.ts';

interface HostEvent {
  stage: string;
  claim: string;
  sessionPath: string;
}

interface HostControl {
  startExit: number;
  session: 'malformed' | 'valid';
  teardownExit: number;
  startMessage?: string;
  teardownMessage?: string;
  probeDirectory?: boolean;
}

const syntheticVerifyLive = [
  "import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';",
  "import { tmpdir } from 'node:os';",
  "import { basename, dirname, join, resolve } from 'node:path';",
  '',
  "const control = JSON.parse(readFileSync(resolve('.e2e/synthetic-host-control.json'), 'utf8'));",
  'const args = process.argv.slice(2);',
  "const eventsPath = resolve('.e2e/synthetic-host-events.jsonl');",
  'const record = (event) => appendFileSync(eventsPath, JSON.stringify(event) + String.fromCharCode(10));',
  "if (args[0] === '--teardown') {",
  '  const sessionPath = resolve(args[1]);',
  '  const claim = basename(dirname(sessionPath));',
  "  record({ stage: 'teardown', claim, sessionPath });",
  '  if (control.teardownMessage) console.error(control.teardownMessage);',
  "  const artifactRoot = resolve(tmpdir(), 'dsh-reach-verify');",
  '  const artifact = resolve(dirname(sessionPath));',
  '  if (control.teardownExit === 0 && /^agent-e2e-s1-\\d+$/u.test(claim) && dirname(artifact) === artifactRoot)',
  '    rmSync(artifact, { recursive: true, force: true });',
  '  process.exitCode = control.teardownExit;',
  '} else {',
  "  const claimIndex = args.indexOf('--claim');",
  '  const claim = args[claimIndex + 1];',
  "  if (!/^agent-e2e-s1-\\d+$/u.test(claim)) throw new Error('Refusing unexpected synthetic host claim');",
  "  const artifact = join(tmpdir(), 'dsh-reach-verify', claim);",
  "  const sessionPath = join(artifact, 'session.json');",
  "  record({ stage: 'start', claim, sessionPath });",
  '  mkdirSync(artifact, { recursive: true });',
  '  if (control.startMessage) console.error(control.startMessage);',
  "  if (control.session === 'malformed') writeFileSync(sessionPath, '{\"origin\":', 'utf8');",
  "  if (control.session === 'valid') writeFileSync(sessionPath, JSON.stringify({ origin: 'http://127.0.0.1:29999' }), 'utf8');",
  '  if (control.probeDirectory) {',
  '    const covDir = process.env.DSH_E2E_COV_DIR;',
  "    if (typeof covDir === 'string' && covDir !== '')",
  "      mkdirSync(join(covDir, 'probe-urls.txt'), { recursive: true });",
  '  }',
  '  process.exitCode = control.startExit;',
  '}',
  '',
].join('\n');

function artifactRoot(): string {
  return resolve(tmpdir(), 'dsh-reach-verify');
}

function artifactDir(claim: string): string {
  return resolve(artifactRoot(), claim);
}

function removeOwnClaim(claim: string): void {
  const directory = artifactDir(claim);
  if (dirname(directory) !== artifactRoot() || !/^agent-e2e-s1-\d+$/u.test(claim))
    throw new Error('Refusing to remove claim outside this fixture: ' + claim);
  rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
}

function readEvents(root: string): HostEvent[] {
  const path = join(root, '.e2e/synthetic-host-events.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as HostEvent);
}

function writeControl(root: string, control: HostControl): void {
  mkdirSync(join(root, '.e2e'), { recursive: true });
  writeFileSync(join(root, '.e2e/synthetic-host-control.json'), JSON.stringify(control));
}

function fixtureForHostStartup() {
  const fixture = makeFixture();
  writeFileSync(
    join(fixture.root, 'scripts/pack-cache.ts'),
    "export async function packWithCache() { return { tarball: 'unused-fixture-package.tgz' }; }\n",
  );
  writeFileSync(join(fixture.root, 'scripts/verify-live.ts'), syntheticVerifyLive);
  mkdirSync(join(fixture.root, '.e2e'), { recursive: true });
  return fixture;
}

function runHostWrapper(root: string, args: string[]) {
  return runNode(
    join(root, 'scripts/e2e-run.ts'),
    ['--target', 'desktop', '--workers', '1', ...args, '--output', '.e2e/run'],
    root,
    {},
    120_000,
  );
}

function cleanupFixture(fixture: ReturnType<typeof makeFixture>): void {
  try {
    for (const claim of new Set(readEvents(fixture.root).map((event) => event.claim))) removeOwnClaim(claim);
  } finally {
    fixture.dispose();
  }
}

test.describe('E2E host startup cleanup CLI', { platforms: ['node'], tags: ['smoke', 'e2e-cli'] }, () => {
  test('malformed session JSON tears down the host and removes only its own claim', () => {
    const fixture = fixtureForHostStartup();
    try {
      writeControl(fixture.root, { startExit: 2, session: 'malformed', teardownExit: 0 });
      const result = runHostWrapper(fixture.root, ['--fast']);
      expect(result.code, result.stderr).toBe(1);
      expect(result.error).toBeUndefined();
      expect(result.stderr).toContain('Unexpected end of JSON input');
      expect(result.stderr).not.toContain('isolated host cleanup failed');
      const events = readEvents(fixture.root);
      expect(events.map((event) => event.stage)).toEqual(['start', 'teardown']);
      const claim = events[0]?.claim ?? '';
      expect(claim).toMatch(/^agent-e2e-s1-\d+$/u);
      expect(existsSync(artifactDir(claim))).toBe(false);
      expect(existsSync(join(fixture.root, '.e2e/dsh-session.json'))).toBe(false);
    } finally {
      cleanupFixture(fixture);
    }
  });

  test('failed startup with an existing session preserves both startup and teardown errors', () => {
    const fixture = fixtureForHostStartup();
    try {
      writeControl(fixture.root, {
        startExit: 1,
        session: 'valid',
        teardownExit: 1,
        startMessage: 'synthetic startup marker',
        teardownMessage: 'synthetic teardown marker',
      });
      const result = runHostWrapper(fixture.root, ['--fast']);
      expect(result.code, result.stderr).toBe(1);
      expect(result.error).toBeUndefined();
      expect(result.stderr).toContain('did not become ready (exit 1)');
      expect(result.stderr).toContain('synthetic startup marker');
      expect(result.stderr).toContain('isolated host cleanup failed');
      expect(result.stderr).toContain('synthetic teardown marker');
      const events = readEvents(fixture.root);
      expect(events.map((event) => event.stage)).toEqual(['start', 'teardown']);
      const claim = events[0]?.claim ?? '';
      expect(claim).toMatch(/^agent-e2e-s1-\d+$/u);
      expect(existsSync(artifactDir(claim))).toBe(true);
      removeOwnClaim(claim);
      expect(existsSync(artifactDir(claim))).toBe(false);
    } finally {
      cleanupFixture(fixture);
    }
  });

  test('probe URL read failure during stop still runs teardown and combines all cleanup errors', () => {
    const fixture = fixtureForHostStartup();
    try {
      writeControl(fixture.root, {
        startExit: 2,
        session: 'malformed',
        teardownExit: 1,
        teardownMessage: 'synthetic teardown marker',
        probeDirectory: true,
      });
      const result = runHostWrapper(fixture.root, ['--no-coverage-gate']);
      expect(result.code, result.stderr).toBe(1);
      expect(result.error).toBeUndefined();
      expect(result.stderr).toContain('Unexpected end of JSON input');
      expect(result.stderr).toContain('coverage probe cleanup failed');
      expect(result.stderr).toContain('isolated host cleanup failed');
      expect(result.stderr).toContain('synthetic teardown marker');
      const events = readEvents(fixture.root);
      expect(events.map((event) => event.stage)).toEqual(['start', 'teardown']);
      const claim = events[0]?.claim ?? '';
      expect(claim).toMatch(/^agent-e2e-s1-\d+$/u);
      expect(existsSync(artifactDir(claim))).toBe(true);
      removeOwnClaim(claim);
      expect(existsSync(artifactDir(claim))).toBe(false);
    } finally {
      cleanupFixture(fixture);
    }
  });
});
