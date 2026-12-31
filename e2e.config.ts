import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_decide } from 'ai';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { web } from '@e2e-dev/web';
import type { E2EConfig, TestFilter } from 'e2e';
import { ci, decisionModel, hasDecisionSource, jevModel, jevPreview } from './config/jev.ts';
import { desktopAppUrl, localAgents, readLocalE2eEnv } from './config/e2e-agent.ts';
import { isolateLogicWorker } from './tests/support/logic-network.ts';

const networkLog = process.env.DSH_E2E_NETWORK_LOG;
if (process.send && networkLog && basename(networkLog) === 'network-logic.jsonl') isolateLogicWorker(networkLog);

const localFile = new URL('./.env.e2e.local', import.meta.url);
const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const local = readLocalE2eEnv(process.env, localFile);

function isolatedToken() {
  const file = process.env.DSH_E2E_SESSION_FILE ?? new URL('./.e2e/dsh-session.json', import.meta.url);
  if (!existsSync(file)) return undefined;
  try {
    const session: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!session || typeof session !== 'object' || !('loginUrl' in session) || typeof session.loginUrl !== 'string') return undefined;
    return new URL(session.loginUrl).searchParams.get('token') ?? undefined;
  } catch {
    return undefined;
  }
}

const token = isolatedToken();
const replay = process.env.DSH_E2E_AGENT === 'replay';

function decisionFilters(): TestFilter[] {
  if (process.env.DSH_JEV_REPLAY !== '1' || !hasDecisionSource()) return [];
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
        try {
          const model = decisionModel(local.E2E_JEV_MODEL);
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
          const resolvedPreview = model.modelId === jevPreview.modelId && response.modelId === jevModel.modelId;
          if (!resolvedPreview && response.modelId !== model.modelId) return { exclude: {}, note: 'Unexpected model, running all tests' };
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
    url: desktopAppUrl(process.env, process.argv.slice(2), projectRoot),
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
  agents: localAgents(process.env, localFile, process.argv.slice(2), projectRoot),
  secrets: Object.fromEntries(
    Object.entries({ isolatedSession: token, jev: process.env.TYPESAFE_AI_API_KEY, magpie: process.env.MAGPIE_API_KEY }).filter(
      ([, value]) => value && value.length >= 6,
    ),
  ),
  filters: decisionFilters(),
  cache: {
    dir: '.e2e/cache',
    mode: ci || replay ? 'read-only' : 'read-write',
    strict: ci || replay,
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
