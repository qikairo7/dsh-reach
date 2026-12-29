import assert from 'node:assert/strict';
import { test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const target = 'https://x.com/example/status/426';
const endpoint = 'https://api.tavily.com/extract';
const reference = 'DSH_REACH_TEST_SITE_KEY';
const options = {
  pluginConfig: {
    tavilyEnabled: true,
    tavilyNetworkMode: 'host',
    tavilyApiKeyEnv: reference,
    httpEnabled: false,
    fxEmbedEnabled: true,
    xSessionEnabled: true,
  },
  dshWebConfig: { fetchProvider: 'tavily' },
};
const original = 'The original release notes contain the date, version and a reproducible example of the change.';

test('显式云端来源拒绝有凭据或签名的站点链接，不触发 X 会话或其他请求', { platforms: ['node'], tags: ['smoke'] }, async () => {
  process.env[reference] = 'fixture-only';
  try {
    await withPublicToolRuntime(
      { ...options, fixtures: [{ url: endpoint, method: 'POST', body: { results: [{ url: target, raw_content: original }] } }] },
      async ({ execute, runtime }) => {
        for (const suffix of [
          '?signature=sample',
          '?q=Bearer%20sample',
          '?q=Basic%20sample',
          '?q=%2573k_test_example',
          '?q=%252573k_test_example',
          '?q=sk_test_example',
          '#private',
          '?q=' + 'a'.repeat(8200),
          '?q=bad' + String.fromCharCode(127),
          '?q=bad\\path',
        ]) {
          const result = await execute('web_fetch', { url: target + suffix });
          assert.match(result, /Error:|blocked|invalid/iu);
          assert.ok(!result.includes(original));
          assert.deepEqual(runtime.outbound, []);
        }
        const result = await execute('web_fetch', { url: target });
        assert.ok(result.includes(original), result);
        assert.deepEqual(runtime.outbound, [{ target: endpoint, matched: true }]);
      },
    );
  } finally {
    delete process.env[reference];
  }
});

test('显式云端来源不能把访问限制、损坏内容或脚本提示交付为正文', { platforms: ['node'], tags: ['smoke'] }, async () => {
  process.env[reference] = 'fixture-only';
  try {
    const bodies = [
      'Sign in to continue',
      'Just a moment... Checking your browser before accessing the website.',
      'Access denied',
      'Short preview',
      '\uFFFD'.repeat(64),
      'Please enable JavaScript to continue using this application.',
      original,
    ];
    const fixtures = bodies.map((raw_content, index) => ({
      url: endpoint,
      method: 'POST',
      maxUses: 1,
      body: { results: [{ url: target + index, raw_content }] },
    }));
    await withPublicToolRuntime({ ...options, fixtures }, async ({ execute, runtime }) => {
      for (const [index, body] of bodies.entries()) {
        const result = await execute('web_fetch', { url: target + index });
        if (body === original) assert.ok(result.includes(original), result);
        else {
          assert.match(result, /Error:|blocked|rejected/iu);
          assert.ok(!result.includes(body), result);
        }
      }
      assert.deepEqual(
        runtime.outbound,
        bodies.map(() => ({ target: endpoint, matched: true })),
      );
    });
  } finally {
    delete process.env[reference];
  }
});
