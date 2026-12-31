import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { web } from '@e2e-dev/web';
import { defineEngine } from 'e2e/engine';
import type { E2EConfig } from 'e2e';
import { desktopAppUrl, isolatedSessionToken, localAgents } from './config/e2e-agent.ts';
import { isolateLogicWorker } from './tests/support/logic-network.ts';

const networkLog = process.env.DSH_E2E_NETWORK_LOG;
if (process.send && networkLog && basename(networkLog) === 'network-logic.jsonl') isolateLogicWorker(networkLog);

const localFile = new URL('./.env.e2e.local', import.meta.url);
const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const ci = process.env.CI === 'true';
const token = isolatedSessionToken(process.env, projectRoot);

const logicEngine = defineEngine({
  name: 'logic',
  version: '1.0.0',
  platform: 'node',
  appIdentity: () => 'logic',
});

const desktopTarget = {
  name: 'desktop',
  appIdentity: 'dsh-reach-isolated-desktop',
  engine: web({
    app: { url: desktopAppUrl(process.env, process.argv.slice(2), projectRoot) },
    viewport: { width: 1710, height: 969 },
    locale: 'zh-CN',
  }),
};

export default {
  tests: 'tests/**/*.e2e.ts',
  targets: [{ name: 'logic', engine: logicEngine }, desktopTarget],
  telemetry: false,
  agents: localAgents(process.env, localFile, process.argv.slice(2), projectRoot),
  secrets: Object.fromEntries(
    Object.entries({ isolatedSession: token, magpie: process.env.MAGPIE_API_KEY }).filter(([, value]) => value && value.length >= 6),
  ),
  cache: { dir: '.e2e/cache', mode: 'read-only', strict: false },
  reporters: ['list', htmlReporter()],
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 2,
  retries: 0,
  timeout: 180_000,
  cleanupTimeout: 90_000,
  actionTimeout: 30_000,
  expect: { timeout: 10_000 },
  output: '.e2e/run',
} satisfies E2EConfig;
