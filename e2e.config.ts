import { decisionFilter } from '@e2e-dev/decision';
import { typeSafeAi } from '@ai-sdk/typesafe-ai';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { web } from '@e2e-dev/web';
import type { E2EConfig, TestFilter } from 'e2e';

function decisionFilters(): TestFilter[] {
  const apiKey = process.env.TYPESAFE_AI_API_KEY?.trim();
  if (!apiKey) return [];
  const inner = decisionFilter({ model: typeSafeAi.decisionModel('jev-latest') });
  return [
    {
      name: inner.name,
      async filter(tests, context) {
        const candidates = tests.filter((item) => !item.tags.includes('smoke'));
        if (candidates.length === 0) return { exclude: {}, note: 'all selected tests carry smoke tag' };
        const result = await inner.filter(candidates, context);
        return {
          exclude: Object.fromEntries(Object.entries(result.exclude).filter(([id]) => candidates.some((item) => item.id === id))),
          ...(result.relevance
            ? { relevance: Object.fromEntries(Object.entries(result.relevance).filter(([id]) => tests.some((item) => item.id === id))) }
            : {}),
          note: result.note,
        };
      },
    },
  ];
}

const desktopTarget = {
  name: 'desktop',
  platform: 'web',
  engine: web({ viewport: { width: 1710, height: 969 }, locale: 'zh-CN' }),
  app: {
    url: process.env.DSH_E2E_ORIGIN ?? 'http://127.0.0.1:19317',
    identity: 'dsh-reach-isolated-desktop',
  },
};

export default {
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'logic',
      platform: 'node',
    },
    desktopTarget,
  ],
  secrets: { E2E_DSH_API_KEY: 'e2e-placeholder' },
  filters: decisionFilters(),
  cache: {
    dir: '.e2e/cache',
    mode: process.env.CI === 'true' ? 'read-only' : 'read-write',
    strict: process.env.CI === 'true',
  },
  reporters: ['list', htmlReporter()],
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 2,
  retries: 0,
  timeout: 180_000,
  actionTimeout: 30_000,
  assertionTimeout: 10_000,
  output: '.e2e/run',
} satisfies E2EConfig;
