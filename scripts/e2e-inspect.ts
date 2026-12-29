import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { reserveModelPort, startIsolatedHost } from './e2e-host.ts';

if (existsSync('.e2e/dsh-session.json')) throw new Error('An isolated session is already present');
const port = Number(process.env.DSH_E2E_INSPECT_PORT ?? 19317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid DSH_E2E_INSPECT_PORT');
const controller = new AbortController();
const close = () => controller.abort();
const input = createInterface({ input: process.stdin });
input.once('line', close);
input.once('close', close);
input.once('SIGINT', close);
process.once('SIGTERM', close);
process.once('SIGINT', close);
const timer = setTimeout(close, 600_000);
try {
  process.env.DSH_E2E_HOST_NODE_OPTIONS = '--import ' + pathToFileURL(resolve('tests/support/network-fixture.mjs')).href;
  process.env.DSH_E2E_NETWORK_FIXTURE = '1';
  const host = await startIsolatedHost({ port, modelPort: await reserveModelPort(), networkLogPath: resolve('.e2e/network.jsonl') });
  try {
    console.log('MCP ready. Press Enter to stop. Automatic shutdown after 10 minutes.');
    if (!controller.signal.aborted)
      await new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    await host.stop();
    console.log('Isolated host closed.');
  }
} finally {
  clearTimeout(timer);
  input.close();
}
