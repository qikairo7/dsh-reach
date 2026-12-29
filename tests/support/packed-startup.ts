import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const installed = pathToFileURL(join(process.cwd(), 'consumer.mjs')).href;
const touched = new Set<string>();
let attempts = 0;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@qikairo7/dsh-reach' && context.parentURL === import.meta.url)
      return nextResolve(specifier, { ...context, parentURL: installed });
    if (specifier === './exa.js' && context.parentURL?.endsWith('/dist/providers/registry.js')) {
      attempts++;
      if (attempts === 1) throw new Error('Optional adapter unavailable');
    }
    if (specifier === '../../src/index.ts' && context.parentURL?.endsWith('/agent-eval/runtime.ts'))
      return nextResolve('@qikairo7/dsh-reach', { ...context, parentURL: installed });
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.includes('/dist/providers/')) touched.add(url.slice(url.lastIndexOf('/') + 1));

    return nextLoad(url, context);
  },
});
try {
  const { withPublicToolRuntime } = await import('./plugin-tool-runtime.ts');
  assert.ok(touched.has('registry.js'), 'The packed registry was not loaded');
  for (const file of ['anysearch', 'keenable', 'exa', 'firecrawl', 'tavily', 'tinyfish', 'crawl4ai', 'zhihu'])
    assert.ok(!touched.has(file + '.js'), 'Eager provider import: ' + file);
  await withPublicToolRuntime(
    {
      pluginConfig: {
        tavilyEnabled: true,
        tavilyNetworkMode: 'host',
        tavilyApiKeyEnv: 'FIXTURE_KEY',
        httpEnabled: false,
        searchMode: 'fast',
        fastPrimaryProvider: 'tavily',
        enrichEnabled: false,
      },
      fixtures: [
        {
          url: 'https://api.tavily.com/search',
          method: 'POST',
          status: 200,
          body: {
            results: [
              { url: 'https://example.com/reference', title: 'Startup acceptance', content: 'Isolated package verification. '.repeat(12) },
            ],
          },
        },
      ],
    },
    async ({ execute, runtime }) => {
      const result = await execute('web_search', { queries: ['isolated package verification'] });
      assert.match(result, /Startup acceptance/u);
      assert.ok(touched.has('tavily.js'));
      assert.ok(!touched.has('exa.js'));
      assert.equal(runtime.outbound.length, 1);
      assert.ok(runtime.outbound[0]?.matched);
      assert.ok(!result.includes('fixture-secret'));
    },
  );
  assert.equal(attempts, 0);
  const moduleName = '@qikairo7/dsh-reach';
  const plugin = await import(moduleName);
  const providers = plugin.createProviders({
    settings: () => ({ exa: { enabled: true, baseURL: 'https://api.exa.ai' } }),
    resolveKey: async () => undefined,
  });
  await assert.rejects(providers.exa.ready(), /Optional adapter unavailable/u);
  assert.equal(await providers.exa.ready(), false);
  assert.equal(attempts, 2);
  assert.ok(touched.has('exa.js'));
} finally {
  hooks.deregister();
}
