import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { experimental_decide } from 'ai';
import { jevModel, jevPreview } from './config/jev.ts';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { web } from '@e2e-dev/web';
import type { E2EConfig, TestFilter } from 'e2e';

const localFile = new URL('./.env.e2e.local', import.meta.url);
const local: NodeJS.ProcessEnv = process.env.CI !== 'true' && existsSync(localFile) ? parseEnv(readFileSync(localFile, 'utf8')) : {};

function localAgents() {
  const apiKey = process.env.MAGPIE_API_KEY?.trim();
  const model = local.E2E_MAGPIE_MODEL;
  if (!model || !apiKey) return {};
  const port = Number(local.E2E_MAGPIE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid E2E_MAGPIE_PORT');
  const magpie = createOpenAICompatible({ name: 'magpie', baseURL: `http://127.0.0.1:${port}/v1`, apiKey });
  return { default: { model: magpie.chatModel(model) } };
}

function decisionFilters(): TestFilter[] {
  const apiKey = process.env.TYPESAFE_AI_API_KEY?.trim();
  if (!apiKey) return [];
  return [
    {
      name: 'decision',
      async filter(tests, context) {
        const { files } = context.changes;
        if (
          !files.length ||
          files.some((file) =>
            /^(?:config\/|scripts\/|\.github\/)|(?:^|\/)(?:e2e\.config\.[^/]+|package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json)$/u.test(
              file,
            ),
          )
        )
          return { exclude: {}, note: 'Shared configuration or unknown change, running all tests' };
        const touched = (name: string) => files.some((path) => path === name || path.startsWith(name + '-snapshots/'));
        const candidates = tests.filter((t) => !t.tags.includes('smoke') && !touched(t.file) && !t.setupFile);
        if (!candidates.length) return { exclude: {} };
        const groups = Object.groupBy(candidates, (t) => (/desktop|settings|client|ui[.-]/iu.test(t.file) ? 'interface' : 'logic'));
        const state = {
          changed: files.length,
          runtime: files.filter((file) => file.startsWith('src/')).length,
          interface: files.filter((file) => file.startsWith('src/client/')).length,
          tests: files.filter((file) => file.startsWith('tests/')).length,
          documentation: files.filter((file) => file.endsWith('.md')).length,
        };
        const protectedGroups = new Set<string>();
        if (state.runtime > 0) protectedGroups.add('logic');
        if (state.interface > 0) protectedGroups.add('interface');
        const model = local.E2E_JEV_MODEL === jevPreview.modelId ? jevPreview : jevModel;
        try {
          const questions = Object.fromEntries(
            Object.keys(groups).map((key) => [
              key,
              {
                type: 'boolean' as const,
                instructions:
                  'Could this change affect any ' +
                  key +
                  ' behavior outside directly edited tests? Only aggregate counts are available. Treat unknown dependencies and missing evidence as likely affected.',
              },
            ]),
          );
          const { answers, response } = await experimental_decide({
            model,
            state,
            questions,
            maxRetries: 0,
            abortSignal: AbortSignal.any([context.signal, AbortSignal.timeout(20000)]),
          });
          if (response.modelId !== model.modelId) return { exclude: {}, note: 'Unexpected model, running all tests' };
          const exclude: Record<string, string> = {};
          for (const [group, members] of Object.entries(groups)) {
            if (protectedGroups.has(group)) continue;
            const p = answers[group]?.probability;
            if (p >= 0 && p < 0.2) for (const test of members) exclude[test.id] = 'Estimated group impact ' + Math.round(p * 100) + '%';
          }
          return {
            exclude,
            note: 'Aggregate change impact, ' + (candidates.length - Object.keys(exclude).length) + ' candidates retained',
          };
        } catch {
          context.signal.throwIfAborted();
          return { exclude: {}, note: 'Impact estimate unavailable, running all tests' };
        }
      },
    },
  ];
}

const desktopTarget = {
  name: 'desktop',
  platform: 'web',
  engine: web({ viewport: { width: 1710, height: 969 }, locale: 'zh-CN' }),
  app: {
    url: 'http://127.0.0.1:19317',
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
  agents: localAgents(),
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
  cleanupTimeout: 90_000,
  actionTimeout: 30_000,
  assertionTimeout: 10_000,
  output: '.e2e/run',
} satisfies E2EConfig;
