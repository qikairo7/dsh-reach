import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'e2e';
import { aliveMany } from './support/windows-process-query.ts';
import {
  LIVE_TIMEOUT_MS,
  alive,
  cleanupProcesses,
  fakeHostEnv,
  freePort,
  isRecord,
  liveArgs,
  liveEnv,
  nextClaim,
  portOpen,
  prepareLiveFixture,
  prepareVersionFixture,
  readProcessPair,
  readTreeIdentity,
  removeArtifact,
  runCli,
  waitGoneMany,
  windowsOnly,
  writeSession,
} from './support/verify-live-process-cleanup.ts';
import type { ProcessPair, TreeIdentity } from './support/verify-live-process-cleanup.ts';

test.describe(
  'Windows verify-live process cleanup',
  {
    platforms: ['node'],
    tags: ['smoke', 'release'],
    ...(windowsOnly ? {} : { skip: 'Windows process-tree semantics' }),
  },
  () => {
    test('verify-live teardown stops the process tree, releases the port, and removes its directories', async () => {
      const fixture = prepareLiveFixture(true);
      let tree: TreeIdentity | undefined;
      try {
        const live = await runCli(liveArgs(fixture, 15_000), liveEnv());
        expect(live.status, live.stdout + live.stderr).toBe(2);
        expect(live.stdout).toContain('INCONCLUSIVE');
        tree = readTreeIdentity(fixture.marker);
        if (tree === undefined) throw new Error('fake web process did not write its identity');
        const port = tree.port;
        expect(await portOpen(port)).toBe(true);
        const sessionPath = join(fixture.artifact, 'session.json');
        expect(existsSync(sessionPath)).toBe(true);
        const teardown = await runCli(['--teardown', sessionPath], liveEnv());
        expect(teardown.status, teardown.stdout + teardown.stderr).toBe(0);
        expect(teardown.stdout).toContain('VERIFIED');
        await waitGoneMany([tree.parent, tree.descendant]);
        expect(existsSync(fixture.run)).toBe(false);
        expect(existsSync(fixture.artifact)).toBe(false);
        await expect.poll(() => portOpen(port), { timeout: 15_000 }).toBe(false);
      } finally {
        await cleanupProcesses([tree], fixture.root, fixture.artifact);
      }
    });

    test('verify-live teardown refuses a PID whose recorded identity does not match', async () => {
      const fixture = prepareLiveFixture(true);
      let tree: TreeIdentity | undefined;
      try {
        const live = await runCli(liveArgs(fixture, 15_000), liveEnv());
        expect(live.status, live.stdout + live.stderr).toBe(2);
        tree = readTreeIdentity(fixture.marker);
        if (tree === undefined) throw new Error('fake web process did not write its identity');
        expect(await portOpen(tree.port)).toBe(true);
        const sessionPath = join(fixture.artifact, 'session.json');
        const raw: unknown = JSON.parse(readFileSync(sessionPath, 'utf8'));
        if (!isRecord(raw)) throw new Error('verify-live session is not an object');
        writeFileSync(sessionPath, JSON.stringify({ ...raw, pidStartedAt: '0' }));
        const result = await runCli(['--teardown', sessionPath], liveEnv());
        expect(result.status, result.stdout + result.stderr).toBe(1);
        expect(result.stdout).toContain('NOT VERIFIED');
        const statuses = await aliveMany([tree.parent, tree.descendant]);
        expect(statuses.get(tree.parent)).toBe(true);
        expect(statuses.get(tree.descendant)).toBe(true);
        expect(await portOpen(tree.port)).toBe(true);
        expect(existsSync(fixture.run)).toBe(true);
        expect(existsSync(fixture.artifact)).toBe(true);
      } finally {
        await cleanupProcesses([tree], fixture.root, fixture.artifact);
      }
    });

    test('verify-live readiness timeout terminates the child process tree', async () => {
      const fixture = prepareLiveFixture(false);
      let tree: TreeIdentity | undefined;
      try {
        const cli = runCli(liveArgs(fixture, LIVE_TIMEOUT_MS), liveEnv(), 20_000);
        await expect.poll(() => readTreeIdentity(fixture.marker) !== undefined, { timeout: 10_000 }).toBe(true);
        tree = readTreeIdentity(fixture.marker);
        if (tree === undefined) throw new Error('fake web process did not write its identity');
        const port = tree.port;
        const statuses = await aliveMany([tree.parent, tree.descendant]);
        expect(statuses.get(tree.parent)).toBe(true);
        expect(statuses.get(tree.descendant)).toBe(true);
        expect(await portOpen(port)).toBe(true);
        const result = await cli;
        expect(result.status, result.stdout + result.stderr).toBe(2);
        expect(result.stdout).toContain('INCONCLUSIVE');
        expect(result.stdout).toContain(`实例 ${LIVE_TIMEOUT_MS} ms 内没有打印地址`);
        await waitGoneMany([tree.parent, tree.descendant]);
        expect(existsSync(fixture.run)).toBe(false);
        expect(existsSync(fixture.artifact)).toBe(false);
        await expect.poll(() => portOpen(port), { timeout: 15_000 }).toBe(false);
      } finally {
        await cleanupProcesses([tree], fixture.root, fixture.artifact);
      }
    });

    test('verify-live version probe timeout kills the probe process tree', { timeout: 90_000 }, async () => {
      const fixture = prepareVersionFixture(true);
      let webTree: TreeIdentity | undefined;
      let probeTree: ProcessPair | undefined;
      try {
        const cli = runCli(liveArgs(fixture, 15_000), fakeHostEnv(fixture), 60_000);
        await expect.poll(() => readTreeIdentity(fixture.marker) !== undefined, { timeout: 10_000 }).toBe(true);
        webTree = readTreeIdentity(fixture.marker);
        if (webTree === undefined) throw new Error('fake host web process did not write its identity');
        await expect.poll(() => readProcessPair(fixture.versionMarker) !== undefined, { timeout: 15_000 }).toBe(true);
        probeTree = readProcessPair(fixture.versionMarker);
        if (probeTree === undefined) throw new Error('fake host version probe did not write its identity');
        const statuses = await aliveMany([probeTree.parent, probeTree.descendant]);
        expect(statuses.get(probeTree.parent)).toBe(true);
        expect(statuses.get(probeTree.descendant)).toBe(true);
        const result = await cli;
        expect(result.status, result.stdout + result.stderr).toBe(1);
        expect(result.stderr).toContain('dsh --version 失败');
        expect(result.stderr).toContain('超时');
        await waitGoneMany([probeTree.parent, probeTree.descendant, webTree.parent, webTree.descendant]);
      } finally {
        await cleanupProcesses([webTree, probeTree], fixture.root, fixture.artifact);
      }
    });

    test('verify-live PowerShell identity query only receives minimal environment variables', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-env-'));
      const claim = nextClaim('verify-live-env');
      const port = await freePort();
      const probe = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      probe.once('error', () => undefined);
      const pid = probe.pid;
      let artifact = '';
      try {
        if (pid === undefined) throw new Error('probe process did not start');
        const session = writeSession(claim, pid, port);
        artifact = session.artifact;
        expect(await portOpen(port)).toBe(false);
        const result = await runCli(['--teardown', session.sessionPath], {
          ...process.env,
          NODE_DEBUG: 'child_process',
          DSH_REACH_SENTINEL: 'unrelated-environment-marker',
        });
        expect(result.status, result.stdout + result.stderr).toBe(1);
        expect(result.stdout).toContain('NOT VERIFIED');
        expect(result.stderr.includes('envPairs')).toBe(true);
        expect(result.stderr.includes('SystemRoot=')).toBe(true);
        expect(result.stderr.includes('unrelated-environment-marker')).toBe(false);
        expect(result.stdout.includes('unrelated-environment-marker')).toBe(false);
        expect(await alive(pid)).toBe(true);
      } finally {
        if (probe.exitCode === null && probe.signalCode === null) {
          const exited = new Promise<void>((resolvePromise) => {
            if (probe.exitCode !== null || probe.signalCode !== null) resolvePromise();
            else probe.once('exit', () => resolvePromise());
          });
          probe.kill();
          await exited;
        }
        await rm(root, { recursive: true, force: true });
        if (artifact !== '') removeArtifact(artifact);
      }
    });
  },
);
