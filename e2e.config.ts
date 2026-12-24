import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';

const baseURL = process.env.E2E_MODEL_BASE_URL;
const modelName = process.env.E2E_MODEL;
const configured =
  baseURL !== undefined && modelName !== undefined
    ? createOpenAICompatible({
        name: 'configured-endpoint',
        baseURL,
        apiKey: process.env.E2E_MODEL_API_KEY,
      }).chatModel(modelName)
    : createOpenAICompatible({
        name: 'replay-only',
        baseURL: 'http://127.0.0.1:1/v1',
      }).chatModel('replay-only');
const model = {
  specificationVersion: configured.specificationVersion,
  provider: 'configured-endpoint',
  modelId: 'configured-model',
  get supportedUrls() {
    return configured.supportedUrls;
  },
  doGenerate: (options: Parameters<typeof configured.doGenerate>[0]) => configured.doGenerate(options),
  doStream: (options: Parameters<typeof configured.doStream>[0]) => configured.doStream(options),
};

export default {
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'desktop',
      engine: web({ viewport: { width: 1710, height: 969 }, locale: 'zh-CN' }),
      app: {
        url: process.env.DSH_E2E_ORIGIN ?? 'http://127.0.0.1:19317',
        identity: 'dsh-reach-isolated-desktop',
      },
    },
  ],
  agents: { default: { model } },
  secrets: { E2E_DSH_API_KEY: 'e2e-placeholder' },
  cache: {
    dir: '.e2e/cache',
    mode: process.env.CI === 'true' ? 'read-only' : 'read-write',
    strict: process.env.CI === 'true',
  },
  reporters: ['list', htmlReporter()],
  workers: 1,
  retries: 0,
  timeout: 180_000,
  actionTimeout: 30_000,
  assertionTimeout: 10_000,
  output: '.e2e/run',
} satisfies E2EConfig;
