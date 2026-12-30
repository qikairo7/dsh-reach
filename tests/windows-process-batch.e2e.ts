import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'e2e';
import {
  alive,
  cleanupProcesses,
  freePort,
  isRecord,
  nextClaim,
  portOpen,
  runCli,
  waitGoneMany,
  windowsOnly,
  writeSession,
} from './support/verify-live-process-cleanup.ts';
import { aliveMany, killTreeNow } from './support/windows-process-query.ts';
import type { TreeIdentity } from './support/verify-live-process-cleanup.ts';

const ABSENT_PID = 2_147_483_647;
const PROBE_SOURCE = [
  "const fs = require('node:fs');",
  "const { spawn } = require('node:child_process');",
  'const [marker, watchDir, portArg] = process.argv.slice(2);',
  'const port = Number(portArg);',
  'const childSource = "const fs = require(\'node:fs\'); const dir = process.argv[1]; setInterval(() => { if (!fs.existsSync(dir)) process.exit(0); }, 100);";',
  "const descendant = spawn(process.execPath, ['-e', childSource, watchDir], { detached: true, stdio: 'ignore', windowsHide: true });",
  'if (descendant.pid === undefined) process.exit(3);',
  'descendant.unref();',
  "const server = require('node:http').createServer((_request, response) => response.end('ok'));",
  "server.listen(port, '127.0.0.1', () => {",
  '  const address = server.address();',
  "  if (address === null || typeof address === 'string') process.exit(4);",
  '  fs.writeFileSync(marker, JSON.stringify({ parent: process.pid, descendant: descendant.pid, port: address.port, created: process.env.DSH_PROCESS_BATCH_IDENTITY }));',
  '});',
  'setInterval(() => { if (!fs.existsSync(watchDir)) process.exit(0); }, 100);',
].join('\n');

interface ProcessProbe {
  child: ReturnType<typeof spawn>;
  root: string;
  marker: string;
  identity: string;
}

function startProbe(identity: string): ProcessProbe {
  const root = mkdtempSync(join(tmpdir(), 'windows-process-batch-'));
  const marker = join(root, 'tree.json');
  const source = join(root, 'probe.cjs');
  writeFileSync(source, PROBE_SOURCE);
  const child = spawn(process.execPath, [source, marker, root, '0'], {
    env: { ...process.env, DSH_PROCESS_BATCH_IDENTITY: identity },
    stdio: 'ignore',
    windowsHide: true,
  });
  child.once('error', () => undefined);
  return { child, root, marker, identity };
}

async function readyProbe(probe: ProcessProbe): Promise<TreeIdentity> {
  await expect.poll(() => readIdentity(probe.marker, probe.identity), { timeout: 10_000 }).not.toBe(undefined);
  const tree = readIdentity(probe.marker, probe.identity);
  if (tree === undefined) throw new Error('probe process did not write its identity');
  return tree;
}

function readIdentity(marker: string, identity: string): TreeIdentity | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'));
    if (
      !isRecord(parsed) ||
      typeof parsed.parent !== 'number' ||
      typeof parsed.descendant !== 'number' ||
      typeof parsed.port !== 'number' ||
      parsed.created !== identity
    ) {
      return undefined;
    }
    return { parent: parsed.parent, descendant: parsed.descendant, port: parsed.port };
  } catch {
    return undefined;
  }
}

async function stopProbe(probe: ProcessProbe, tree: TreeIdentity | undefined): Promise<void> {
  try {
    await rm(probe.root, { recursive: true, force: true });
    if (tree !== undefined) await waitGoneMany([tree.parent, tree.descendant]);
  } finally {
    if (probe.child.exitCode === null && probe.child.signalCode === null) {
      const exited = new Promise<void>((resolvePromise) => {
        if (probe.child.exitCode !== null || probe.child.signalCode !== null) resolvePromise();
        else probe.child.once('exit', () => resolvePromise());
      });
      if (probe.child.pid !== undefined) killTreeNow(probe.child.pid);
      probe.child.kill();
      await exited;
    }
  }
}

async function rejectedTeardown(probe: ProcessProbe, tree: TreeIdentity, mutate: (session: Record<string, unknown>) => void) {
  const port = await freePort();
  const claim = nextClaim('windows-process-batch');
  const session = writeSession(claim, tree.parent, port);
  const raw: unknown = JSON.parse(readFileSync(session.sessionPath, 'utf8'));
  if (!isRecord(raw)) throw new Error('session fixture is not an object');
  mutate(raw);
  writeFileSync(session.sessionPath, JSON.stringify(raw));
  try {
    const result = await runCli(['--teardown', session.sessionPath], {
      ...process.env,
      NODE_DEBUG: 'child_process',
      DSH_PROCESS_BATCH_SENTINEL: 'unrelated-batch-environment-marker',
    });
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout).toContain('NOT VERIFIED');
    expect(result.stderr.includes('envPairs')).toBe(true);
    expect(result.stderr.includes('unrelated-batch-environment-marker')).toBe(false);
    expect(result.stdout.includes('unrelated-batch-environment-marker')).toBe(false);
    expect(existsSync(probe.root)).toBe(true);
    expect(existsSync(session.run)).toBe(true);
    expect(existsSync(session.artifact)).toBe(true);
    const statuses = await aliveMany([tree.parent, tree.descendant]);
    expect(statuses.get(tree.parent)).toBe(true);
    expect(statuses.get(tree.descendant)).toBe(true);
    expect(await portOpen(tree.port)).toBe(true);
  } finally {
    await rm(session.artifact, { recursive: true, force: true });
  }
}

test.describe(
  'Windows process batch queries',
  {
    platforms: ['node'],
    tags: ['smoke', 'release'],
    ...(windowsOnly ? {} : { skip: 'Windows process-tree semantics' }),
  },
  () => {
    test('batch process query reports live and absent PIDs without changing a real process tree', { timeout: 45_000 }, async () => {
      const probe = startProbe(nextClaim('windows-process-batch'));
      let tree: TreeIdentity | undefined;
      try {
        tree = await readyProbe(probe);
        expect(await portOpen(tree.port)).toBe(true);
        const statuses = await aliveMany([tree.parent, ABSENT_PID, tree.descendant]);
        expect(statuses.size).toBe(3);
        expect(statuses.get(tree.parent)).toBe(true);
        expect(statuses.get(ABSENT_PID)).toBe(false);
        expect(statuses.get(tree.descendant)).toBe(true);
        expect(existsSync(probe.root)).toBe(true);
      } finally {
        await stopProbe(probe, tree);
      }
    });

    test('batch cleanup stops both real process trees after a stale identity is rejected', { timeout: 60_000 }, async () => {
      const claim = nextClaim('windows-process-batch');
      const first = startProbe(nextClaim('windows-process-batch'));
      let second: ProcessProbe | undefined;
      let firstTree: TreeIdentity | undefined;
      let secondTree: TreeIdentity | undefined;
      const artifact = join(tmpdir(), 'dsh-reach-verify', claim);
      try {
        second = startProbe(nextClaim('windows-process-batch'));
        [firstTree, secondTree] = await Promise.all([readyProbe(first), readyProbe(second)]);
        expect(await portOpen(firstTree.port)).toBe(true);
        expect(await portOpen(secondTree.port)).toBe(true);
        const statuses = await aliveMany([firstTree.parent, firstTree.descendant, secondTree.parent, secondTree.descendant]);
        for (const value of statuses.values()) expect(value).toBe(true);
        await rejectedTeardown(first, firstTree, (session) => {
          session.pidStartedAt = '0';
        });
        const firstPort = firstTree.port;
        const secondPort = secondTree.port;
        await cleanupProcesses([firstTree, secondTree], [first.root, second.root], artifact);
        firstTree = undefined;
        secondTree = undefined;
        expect(existsSync(first.root)).toBe(false);
        expect(existsSync(second.root)).toBe(false);
        expect(existsSync(artifact)).toBe(false);
        await expect.poll(async () => (await portOpen(firstPort)) || (await portOpen(secondPort)), { timeout: 15_000 }).toBe(false);
      } finally {
        await stopProbe(first, firstTree);
        try {
          if (second !== undefined) await stopProbe(second, secondTree);
        } finally {
          await rm(artifact, { recursive: true, force: true });
          if (second !== undefined) await rm(second.root, { recursive: true, force: true });
        }
      }
    });

    test('invalid batch input is rejected before any process or artifact changes', async () => {
      const probe = startProbe(nextClaim('windows-process-batch'));
      let tree: TreeIdentity | undefined;
      const claim = nextClaim('windows-process-batch');
      let session: ReturnType<typeof writeSession> | undefined;
      try {
        session = writeSession(claim, ABSENT_PID, await freePort());
        const marker = join(session.run, 'marker');
        writeFileSync(marker, 'unchanged');
        tree = await readyProbe(probe);
        const raw: unknown = JSON.parse(readFileSync(session.sessionPath, 'utf8'));
        if (!isRecord(raw)) throw new Error('session fixture is not an object');
        for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER, '1', null]) {
          raw.pid = invalid;
          writeFileSync(session.sessionPath, JSON.stringify(raw));
          const result = await runCli(['--teardown', session.sessionPath], process.env);
          expect(result.status, result.stdout + result.stderr).toBe(1);
          expect(result.stdout).toContain('NOT VERIFIED');
        }
        expect(await alive(tree.parent)).toBe(true);
        expect(existsSync(marker)).toBe(true);
        expect(readFileSync(marker, 'utf8')).toBe('unchanged');
        expect(existsSync(session.run)).toBe(true);
        expect(existsSync(session.artifact)).toBe(true);
        expect(await portOpen(tree.port)).toBe(true);
      } finally {
        await stopProbe(probe, tree);
        if (session !== undefined) await rm(session.artifact, { recursive: true, force: true });
      }
    });
  },
);
