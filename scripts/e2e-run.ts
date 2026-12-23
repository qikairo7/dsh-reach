import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startIsolatedHost } from './e2e-host.ts';
import { resolvePnpm } from './verify-live/shared.ts';

const pnpm = await resolvePnpm();
if (pnpm === undefined) throw new Error('pnpm is required to run agent E2E');
if (process.env.CI === 'true' || process.env.DSH_E2E_NETWORK_FIXTURE === '1') {
  process.env.DSH_E2E_NETWORK_FIXTURE = '1';
  process.env.DSH_E2E_HOST_NODE_OPTIONS = `--import ${pathToFileURL(resolve('tests/support/network-fixture.mjs')).href}`;
  mkdirSync('.e2e', { recursive: true });
  process.env.DSH_E2E_NETWORK_LOG = resolve('.e2e/network.jsonl');
  writeFileSync(process.env.DSH_E2E_NETWORK_LOG, '');
}
const host = await startIsolatedHost();
try {
  const child = spawn(pnpm.command, [...pnpm.prefix, 'exec', 'e2e', 'run', ...process.argv.slice(2)], {
    env: { ...process.env, DSH_E2E_ORIGIN: host.origin },
    stdio: 'inherit',
    windowsHide: true,
  });
  const exitCode = await new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('close', resolveExit);
  });
  process.exitCode = exitCode ?? 1;
} finally {
  await host.stop();
}
