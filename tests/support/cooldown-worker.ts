import assert from 'node:assert/strict';
import { withPublicToolRuntime } from './plugin-tool-runtime.ts';

const [task, status, seconds, offset] = process.argv.slice(2);
const clock = 1800000000000 + Number(offset);
Date.now = () => clock;
const fetch = task === 'fetch';
const url = 'https://example.com/reference';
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
        url: 'https://api.tavily.com/' + (fetch ? 'extract' : 'search'),
        method: 'POST',
        status: Number(status),
        beforeResponse: process.send
          ? async () => {
              const ready = new Promise<void>((resolve) => process.once('message', () => resolve()));
              process.send?.('waiting');
              await ready;
            }
          : undefined,
        headers: seconds === '0' ? {} : { 'retry-after': seconds },
        body:
          status === '200'
            ? {
                results: [
                  {
                    url,
                    title: 'Example',
                    content: 'Sample reference',
                    raw_content: 'Sample reference with reproducible details about the requested topic. '.repeat(12),
                  },
                ],
              }
            : { error: 'limited' },
      },
    ],
  },
  async ({ execute, runtime }) => {
    const result = fetch ? await execute('web_fetch', { url }) : await execute('web_search', { queries: ['example reference'] });
    assert.ok(!result.includes('fixture-secret'));
    assert.ok(runtime.outbound.every((entry) => entry.matched));
    if (runtime.outbound.length && status === '200') assert.match(result, /Sample reference/u);
    console.log('outbound=' + runtime.outbound.length);
  },
);
