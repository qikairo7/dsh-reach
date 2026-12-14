import assert from 'node:assert/strict';

import { apply } from '../../../src/index.ts';

const profileContext = Object.freeze({ startedBundles: ['@deepseek-ai/dsh-tool-web'] });
const silentLogger = Object.freeze({ debug() {}, warn() {} });

export function mountPlugin({ config, credentials }) {
  const search = new Map();
  const fetch = new Map();
  const routes = new Map();
  const tools = new Map();
  const webContext = {
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    get(name) {
      return name === 'connection' ? { admit: () => ({ peer: {} }) } : undefined;
    },
    plugin(spec) {
      return spec.apply(webContext);
    },
  };
  const ctx = {
    web: {
      registerSearchProvider(provider) {
        search.set(provider.id, provider);
      },
      registerFetchProvider(provider) {
        fetch.set(provider.id, provider);
      },
    },
    credentials,
    tools: {
      register(definition) {
        tools.set(definition?.name, definition);
      },
    },
    get(name) {
      return name === 'profileContext' ? profileContext : webContext.get(name);
    },
    logger: () => silentLogger,
    inject(names, callback) {
      assert.deepEqual(names, ['webServer']);
      callback(webContext);
    },
  };
  apply(ctx, config);
  return { search, fetch, routes, tools };
}
