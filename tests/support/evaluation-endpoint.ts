import { registerHooks } from 'node:module';
import { createOpenAICompatible as createProvider } from '@ai-sdk/openai-compatible';

const runner = new URL('../agent-eval/runner.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === runner && specifier === '@ai-sdk/openai-compatible') {
      return { url: import.meta.url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

export function createOpenAICompatible(options: Parameters<typeof createProvider>[0]) {
  const baseURL = process.env.DSH_EVALUATION_LOOPBACK;
  if (!baseURL || !/^http:\/\/127\.0\.0\.1:\d+\/v1$/u.test(baseURL)) throw new Error('缺少本地评测端点');
  if (options.baseURL !== 'https://PRIVATE.example:443/v1/') throw new Error('评测命令访问了预期外的端点');
  return createProvider({ ...options, baseURL });
}
