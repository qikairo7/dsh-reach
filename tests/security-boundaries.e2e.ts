import { test } from 'e2e';
import {
  runAllCloudProviderPrivateIsolation,
  runCloudPrivateDebugRedirect,
  runCloudPrivateResultRejection,
  runCloudRedirectIsolation,
} from './network-security/cloud-isolation.ts';
import { runDirectHttpRedirectIsolation, runDirectRedirectChainLimits, runDnsRebindingIsolation } from './network-security/direct-http.ts';
import { runDirectAndCloudAddressRejection, runHostProxyRedirectIsolation } from './network-security/host-fetch.ts';
import {
  runCrawl4aiZhihuKeyIsolation,
  runKeenableKeyIsolation,
  runOfficialEndpointKeyIsolation,
  runTinyFishKeyIsolation,
  runUpstreamFailureCredentialIsolation,
} from './network-security/key-isolation.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

test.describe('安全边界：凭据与私网隔离', { platforms: ['node'], tags: ['smoke', 'safety', 'integration'] }, () => {
  test('非官方端点不泄露凭据，官方端点按协议发送凭据且上游失败不泄露', async () => {
    await runOfficialEndpointKeyIsolation();
    await runTinyFishKeyIsolation();
    await runCrawl4aiZhihuKeyIsolation();
    await runKeenableKeyIsolation();
    await runUpstreamFailureCredentialIsolation();
  });

  test('私网与回环目标在出网前被拒绝，重定向到私网地址同样被拒绝', async () => {
    await runDirectHttpRedirectIsolation();
    await runDirectRedirectChainLimits();
    await runDnsRebindingIsolation();
    await runDirectAndCloudAddressRejection();
    await runHostProxyRedirectIsolation();
  });

  test('云端抓取来源在私网调试开启时仍拒绝私网与敏感链接', async () => {
    await runCloudRedirectIsolation();
    await runCloudPrivateDebugRedirect();
    await runAllCloudProviderPrivateIsolation();
    await runCloudPrivateResultRejection();
  });

  test('X 登录 Cookie 只发往 x.com，拒绝把 Cookie 发给第三方域', async () => {
    const key = 'fixture-x-cookie-session-secret';
    const envName = 'DSH_REACH_X_COOKIE';
    process.env[envName] = 'auth_token=' + key;
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: {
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
            xEnabled: true,
            xSessionEnabled: true,
            xNetworkMode: 'direct',
          },
          fixtures: [
            {
              urlPrefix: 'https://x.com/',
              body: '<html><body>tweet</body></html>',
            },
          ],
        },
        async ({ execute, requests }) => {
          await execute('web_fetch', { url: 'https://evil.example.com/post/1' });
          for (const req of requests) {
            expectNoCookieOutsideX(req.headers, key);
          }
        },
      );
    } finally {
      delete process.env[envName];
    }
  });
});

function expectNoCookieOutsideX(headers: Headers, secret: string) {
  for (const [name, value] of headers.entries()) {
    if (name.toLowerCase() === 'cookie' && value.includes(secret)) throw new Error('X session cookie leaked to third-party');
  }
}
