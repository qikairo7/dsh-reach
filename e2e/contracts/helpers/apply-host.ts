import assert from 'node:assert/strict';

import type { Context } from '@deepseek-ai/cordis';
import type {
  WebFetchProvider,
  WebFetchRequest,
  WebFetchResult,
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
} from '@deepseek-ai/dsh-web/types';
import { apply } from '../../../src/index.ts';
import type { RouteRequest, RouteResponse } from '../../../src/trust.ts';

const profileContext = Object.freeze({ startedBundles: ['@deepseek-ai/dsh-tool-web'] });
const silentLogger = Object.freeze({ debug() {}, warn() {} });

export interface RegisteredProvider {
  readonly id: string;
  readonly title?: string;
  readonly description?: WebSearchProvider['description'];
  available(): boolean;
  ready?(llmProvider: string | undefined): Promise<boolean>;
  search?(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
}

export interface HostRoute {
  readonly kind?: string;
  readonly path: string;
  handler(req: RouteRequest, res: RouteResponse): Promise<void>;
}

export interface PluginCredentialFixture {
  resolve(reference: string): Promise<{ value?: string; source?: string } | undefined>;
}

export interface MountPluginOptions {
  config: Record<string, unknown>;
  credentials: PluginCredentialFixture;
}

interface WebContext {
  webServer: {
    register(route: HostRoute): () => boolean;
  };
  get(name: string): { admit: () => { peer: {} } } | undefined;
  plugin(spec: { apply(context: WebContext): unknown }): unknown;
}

export function mountPlugin({ config, credentials }: MountPluginOptions) {
  const search = new Map<string, RegisteredProvider>();
  const fetch = new Map<string, RegisteredProvider>();
  const routes = new Map<string, HostRoute>();
  const tools = new Map<string | undefined, { name?: string } | undefined>();
  const webContext: WebContext = {
    webServer: {
      register(route: HostRoute) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    get(name: string) {
      return name === 'connection' ? { admit: () => ({ peer: {} }) } : undefined;
    },
    plugin(spec: { apply(context: typeof webContext): unknown }) {
      return spec.apply(webContext);
    },
  };
  const ctx = {
    web: {
      registerSearchProvider(provider: WebSearchProvider) {
        search.set(provider.id, provider);
      },
      registerFetchProvider(provider: WebFetchProvider) {
        fetch.set(provider.id, provider);
      },
    },
    credentials,
    tools: {
      register(definition?: { name?: string }) {
        tools.set(definition?.name, definition);
      },
    },
    get(name: string) {
      return name === 'profileContext' ? profileContext : webContext.get(name);
    },
    logger: () => silentLogger,
    inject(names: string[], callback: (context: typeof webContext) => void) {
      assert.deepEqual(names, ['webServer']);
      callback(webContext);
    },
  };
  apply(ctx as unknown as Context, config as Parameters<typeof apply>[1]);
  return { search, fetch, routes, tools };
}
