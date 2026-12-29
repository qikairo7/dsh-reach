import { createEvalRuntime } from '../agent-eval/runtime.ts';
import type { EvalRuntime } from '../agent-eval/runtime.ts';
import type { EvalCase, FixtureRule } from '../agent-eval/types.ts';

export interface PublicToolRuntimeOptions {
  readonly pluginConfig?: Record<string, unknown>;
  readonly dshWebConfig?: { readonly searchProvider?: string; readonly fetchProvider?: string };
  readonly fixtures?: readonly FixtureRule[];
}

export interface CapturedFetchRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

export interface PublicToolRuntime {
  readonly runtime: EvalRuntime;
  readonly requests: CapturedFetchRequest[];
  readonly execute: (name: 'web_search' | 'web_fetch', input: Record<string, unknown>) => Promise<string>;
}

interface ExecutableTool {
  readonly execute?: (input: Record<string, unknown>, context: Record<string, unknown>) => Promise<unknown>;
}

export async function openPublicToolRuntime(options: PublicToolRuntimeOptions = {}): Promise<EvalRuntime> {
  const scenario: EvalCase = {
    id: 'dsh-public-plugin-tool',
    title: 'Public DSH plugin tool',
    cluster: 'integration',
    sourceNote: 'Local protocol fixture',
    environment: 'dsh',
    prompt: 'Use the registered web tools to complete the request.',
    profile: 'baseline',
    ...(options.pluginConfig === undefined ? {} : { pluginConfig: options.pluginConfig }),
    ...(options.dshWebConfig === undefined ? {} : { dshWebConfig: options.dshWebConfig }),
    ...(options.fixtures === undefined ? {} : { fixtures: options.fixtures }),
    graders: [],
  };
  return createEvalRuntime(scenario, { id: 'baseline', description: '' });
}

export async function executePublicTool(
  runtime: EvalRuntime,
  name: 'web_search' | 'web_fetch',
  input: Record<string, unknown>,
): Promise<string> {
  const tool = runtime.tools[name] as ExecutableTool | undefined;
  if (typeof tool?.execute !== 'function') throw new Error(name + ' was not registered by DSH WebRuntime');
  const result = await tool.execute(input, { toolCallId: name + '-public', messages: [] });
  if (typeof result !== 'string') throw new Error(name + ' returned a non-text tool result');
  return result;
}

export async function withPublicToolRuntime<T>(
  options: PublicToolRuntimeOptions,
  run: (fixture: PublicToolRuntime) => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  let runtime: EvalRuntime | undefined;
  let fixtureFetch: typeof fetch | undefined;
  try {
    runtime = await openPublicToolRuntime(options);
    const restoreFetch = globalThis.fetch;
    fixtureFetch = restoreFetch;
    const requests: CapturedFetchRequest[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
        headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return restoreFetch(input, init);
    }) as typeof fetch;
    const activeRuntime = runtime;
    return await run({
      runtime: activeRuntime,
      requests,
      execute: (name, input) => executePublicTool(activeRuntime, name, input),
    });
  } finally {
    if (fixtureFetch !== undefined) globalThis.fetch = fixtureFetch;
    if (runtime !== undefined) await runtime.dispose();
    globalThis.fetch = originalFetch;
  }
}
