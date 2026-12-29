import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { apply, Config, inject, name } from '../../src/index.ts';
import type { FixtureRule } from '../agent-eval/types.ts';
import { startNetworkFixtureServer, type NetworkFixtureServer } from '../agent-eval/network.ts';

export interface CapturedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

interface HostToolResult {
  readonly isError?: boolean;
  readonly error?: {
    readonly message?: string;
    readonly info?: { readonly code?: string };
  };
}

interface StructuredSearchHost {
  readonly result: HostToolResult;
  readonly requests: CapturedCall[];
  readonly outbound: NetworkFixtureServer['records'];
}

export const disabledProviders = {
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  searchMode: 'fast',
  fetchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

export async function withKey<T>(name: string, value: string | undefined, run: () => Promise<T>): Promise<T> {
  const names = [name, ...Array.from({ length: 7 }, (_, index) => `${name}_${index + 2}`)];
  const previous = names.map((slotName) => process.env[slotName]);
  for (const [index, slotName] of names.entries()) {
    const key = index === 0 ? value : undefined;
    if (key === undefined) delete process.env[slotName];
    else process.env[slotName] = key;
  }
  try {
    return await run();
  } finally {
    for (const [index, slotName] of names.entries()) {
      const key = previous[index];
      if (key === undefined) delete process.env[slotName];
      else process.env[slotName] = key;
    }
  }
}

export function withoutKey(calls: readonly CapturedCall[], key: string): boolean {
  return calls.every((call) => !JSON.stringify(Array.from(call.headers)).includes(key) && !call.body.includes(key));
}

export async function withStructuredSearchHost(
  pluginConfig: Record<string, unknown>,
  fixtures: readonly FixtureRule[],
): Promise<StructuredSearchHost> {
  const originalFetch = globalThis.fetch;
  const root = new Context();
  let fixture: NetworkFixtureServer | undefined;
  let fixtureFetch = originalFetch;
  const requests: CapturedCall[] = [];
  try {
    fixture = await startNetworkFixtureServer(fixtures);
    fixtureFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
        headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return fixtureFetch(input, init);
    }) as typeof fetch;
    const agent = {
      id: 'provider-error-agent',
      model: { current: () => ({ provider: 'e2e' }) },
      session: { requestContext: () => ({ provider: 'e2e' }) },
    };
    await root.plugin(
      {
        name: 'provider-error-host-fixture',
        apply(ctx: unknown) {
          const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
          provide('systemPrompt', {
            tools: () => undefined,
            section: () => () => undefined,
            getSectionOrder: () => 100,
          });
          provide('credentials', { resolve: async () => undefined });
          provide('agents', {
            list: () => [agent],
            get: (id: string) => (id === agent.id ? agent : undefined),
          });
        },
      } as never,
      {} as never,
    );
    await root.plugin(ToolsService);
    root.tools.setRoot(new NativeToolRegistry());
    await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await root.plugin({ name, Config, inject, apply } as never, pluginConfig as never);
    applyWebSearchTool(root, 10, 10, 4000, 30000, () => false);
    await root.serial('agent/created' as never, { agent } as never);
    const outcome = await root.tools.execute({
      calls: [
        {
          type: 'tool-call',
          id: 'provider-error-call' as never,
          name: 'web_search',
          arguments: JSON.stringify({ queries: ['test'] }),
        },
      ],
      signal: new AbortController().signal,
      agent: agent as never,
    });
    const [firstResult] = outcome.results;
    const result = firstResult?.result as HostToolResult | undefined;
    if (result === undefined) throw new Error('web_search did not return a host tool result');
    return { result, requests, outbound: fixture.records };
  } finally {
    try {
      await root.fiber.dispose();
    } finally {
      globalThis.fetch = fixtureFetch;
      try {
        await fixture?.close();
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  }
}
