#!/usr/bin/env node

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ok, runChecks } from '../../scripts/gates-lib.ts';
import { runGate } from '../../scripts/helpers/run-gates.ts';

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error !== null && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
    return code !== 'ESRCH';
  }
}

function forceKill(pid: number): void {
  if (!processAlive(pid)) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!processAlive(pid)) return true;
    if (Date.now() > deadline) return false;
    await new Promise<void>((settle) => setTimeout(settle, 50));
  }
}

const GRANDCHILD_SCRIPT = `
setInterval(() => {}, 1000);
`;

const HANGING_SCRIPT = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const grandchild = spawn(process.execPath, [process.env.GATE_FIXTURE_GRANDCHILD], { stdio: ['ignore', 'pipe', 'pipe'] });
writeFileSync(process.env.GATE_FIXTURE_PID, String(grandchild.pid), 'utf8');
setInterval(() => {}, 1000);
`;

async function timeoutFixture(): Promise<{ dir: string; fixture: string; grandchild: string; pidFile: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'gate-timeout-'));
  const grandchild = join(dir, 'grandchild.mjs');
  const fixture = join(dir, 'hang.mjs');
  const pidFile = join(dir, 'grandchild.pid');
  await writeFile(grandchild, GRANDCHILD_SCRIPT, 'utf8');
  await writeFile(fixture, HANGING_SCRIPT, 'utf8');
  return { dir, fixture, grandchild, pidFile };
}

function timeoutEnv(grandchild: string, pidFile: string, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GATE_FIXTURE_GRANDCHILD: grandchild,
    GATE_FIXTURE_PID: pidFile,
    ...extra,
  };
}

async function readPid(pidFile: string): Promise<number> {
  const raw = await readFile(pidFile, 'utf8');
  const pid = Number(raw.trim());
  ok(Number.isSafeInteger(pid) && pid > 0, `grandchild pid must be a positive integer, got ${raw}`);
  return pid;
}

async function measureMaxConcurrency(env: NodeJS.ProcessEnv): Promise<number> {
  const repositoryRoot = dirname(dirname(dirname(new URL(import.meta.url).pathname)));
  const repositoryPath = decodeURIComponent(repositoryRoot).replace(/^\/([A-Za-z]:)/u, '$1');
  const dir = await mkdtemp(join(tmpdir(), 'gate-jobs-probe-'));
  const recordsDir = await mkdtemp(join(tmpdir(), 'gate-jobs-records-'));
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
    await symlink(join(repositoryPath, 'node_modules'), join(dir, 'node_modules'), 'junction');
    for (const sub of ['scripts/helpers', 'e2e/lib', 'e2e/contracts']) {
      await mkdir(join(dir, sub), { recursive: true });
    }
    for (const rel of ['scripts/helpers/run-gates.ts', 'e2e/lib/offline-guard.ts', 'e2e/lib/network-guard.ts']) {
      const text = await readFile(join(repositoryPath, rel), 'utf8');
      await writeFile(join(dir, rel), text, 'utf8');
    }
    const script = [
      `import { writeFile } from 'node:fs/promises';`,
      `const start = Date.now();`,
      `await new Promise((settle) => setTimeout(settle, 500));`,
      `const end = Date.now();`,
      `await writeFile(process.env.GATE_JOBS_RECORD, JSON.stringify({ start, end }));`,
      `console.log('passed 1 / failed 0 / skipped 0');`,
    ].join('\n');
    for (const name of ['check-a.ts', 'check-b.ts', 'check-c.ts', 'check-d.ts']) {
      await writeFile(join(dir, 'scripts', name), script, 'utf8');
    }
    for (const name of ['check-e.ts', 'check-f.ts', 'check-g.ts', 'check-h.ts']) {
      await writeFile(join(dir, 'e2e/contracts', name), script, 'utf8');
    }
    for (const file of ['check-a', 'check-b', 'check-c', 'check-d']) {
      await writeFile(
        join(dir, 'scripts', `${file}.ts`),
        script.replace(`process.env.GATE_JOBS_RECORD`, JSON.stringify(join(recordsDir, `scripts-${file}.json`))),
        'utf8',
      );
    }
    for (const file of ['check-e', 'check-f', 'check-g', 'check-h']) {
      await writeFile(
        join(dir, 'e2e/contracts', `${file}.ts`),
        script.replace(`process.env.GATE_JOBS_RECORD`, JSON.stringify(join(recordsDir, `contracts-${file}.json`))),
        'utf8',
      );
    }
    const { runGates } = (await import(pathToFileURL(join(dir, 'scripts/helpers/run-gates.ts')).href)) as {
      runGates: (env: NodeJS.ProcessEnv) => Promise<{ count: number; failures: string[] }>;
    };
    const summary = await runGates({ ...process.env, ...env });
    ok(
      summary.count === 8 && summary.failures.length === 0,
      `8 fixture gates must pass, got count=${summary.count}, failures=${summary.failures.join(', ')}`,
    );
    const intervals: Array<{ start: number; end: number }> = [];
    for (const prefix of ['scripts', 'contracts']) {
      const names = prefix === 'scripts' ? ['check-a', 'check-b', 'check-c', 'check-d'] : ['check-e', 'check-f', 'check-g', 'check-h'];
      for (const file of names) {
        intervals.push(JSON.parse(await readFile(join(recordsDir, `${prefix}-${file}.json`), 'utf8')) as { start: number; end: number });
      }
    }
    let maxActive = 0;
    for (const point of intervals) {
      const active = intervals.filter((entry) => entry.start <= point.start && point.start < entry.end).length;
      if (active > maxActive) maxActive = active;
    }
    return maxActive;
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(recordsDir, { recursive: true, force: true });
  }
}

async function runHangingCase(
  env: NodeJS.ProcessEnv,
  override: number | undefined,
  expectedMs: number,
  expectedNote: string,
): Promise<string> {
  const { dir, fixture, grandchild, pidFile } = await timeoutFixture();
  let grandchildPid: number | undefined;
  try {
    const result = await runGate(fixture, timeoutEnv(grandchild, pidFile, env), override);
    ok(result.code !== 0, `hanging gate must exit non-zero, got ${String(result.code)} (stderr: ${result.stderr})`);
    ok(result.stderr.includes(expectedNote), `stderr must include ${JSON.stringify(expectedNote)}, got ${JSON.stringify(result.stderr)}`);
    ok(result.ms >= expectedMs - 100, `hanging gate must wait for the timeout (${expectedMs}ms), elapsed ${result.ms}ms`);
    ok(result.ms < 10_000, `hanging gate must settle promptly after timeout, elapsed ${result.ms}ms`);
    grandchildPid = await readPid(pidFile);
    ok(await waitForExit(grandchildPid, 5_000), `grandchild pid ${grandchildPid} must be terminated by the gate timeout`);
    ok(!processAlive(grandchildPid), `grandchild pid ${grandchildPid} must not remain alive`);
    return `exit=${String(result.code)}, elapsed=${result.ms}ms, ${expectedNote}, grandchild ${grandchildPid} terminated`;
  } finally {
    if (grandchildPid !== undefined) forceKill(grandchildPid);
    await rm(dir, { recursive: true, force: true });
  }
}

await runChecks(
  [
    [
      'gate-normal',
      async () => {
        const dir = await mkdtemp(join(tmpdir(), 'gate-normal-'));
        try {
          const fixture = join(dir, 'pass.mjs');
          await writeFile(fixture, "console.log('passed 1 / failed 0 / skipped 0');\n", 'utf8');
          const result = await runGate(fixture, { ...process.env, GATE_TIMEOUT_MS: '5000' });
          ok(result.code === 0, `normal gate must exit 0, got ${String(result.code)} (stderr: ${result.stderr})`);
          ok(result.stdout.includes('passed 1 / failed 0 / skipped 0'), `normal gate tally missing: ${result.stdout}`);
          ok(result.stderr === '', `normal gate stderr must stay empty, got ${JSON.stringify(result.stderr)}`);
          return `exit=0, elapsed=${result.ms}ms, tally preserved`;
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    ],
    ['gate-timeout-env', async () => runHangingCase({ GATE_TIMEOUT_MS: '1500' }, undefined, 1500, 'gate timed out after 1500ms')],
    ['gate-timeout-argument', async () => runHangingCase({ GATE_TIMEOUT_MS: '60000' }, 1200, 1200, 'gate timed out after 1200ms')],
    [
      'gate-jobs-limit',
      async () => {
        ok((await measureMaxConcurrency({ GATE_JOBS: '1' })) === 1, 'GATE_JOBS=1 must serialize fixture gates');
        const parallel = await measureMaxConcurrency({ GATE_JOBS: '2' });
        ok(parallel === 2, `GATE_JOBS=2 must run two fixture gates concurrently, observed ${parallel}`);
        return 'GATE_JOBS=1 serializes gates and GATE_JOBS=2 caps concurrency at two';
      },
    ],
  ],
  { note: 'colon' },
);
