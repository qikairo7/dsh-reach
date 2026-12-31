import { describe, test } from 'e2e';
import {
  runAllCloudProviderPrivateIsolation,
  runCloudPrivateDebugRedirect,
  runCloudPrivateResultRejection,
  runCloudRedirectIsolation,
} from './network-security/cloud-isolation.ts';
import { runDirectHttpRedirectIsolation, runDirectRedirectChainLimits, runDnsRebindingIsolation } from './network-security/direct-http.ts';
import {
  runCrawl4aiZhihuKeyIsolation,
  runKeenableKeyIsolation,
  runOfficialEndpointKeyIsolation,
  runTinyFishKeyIsolation,
  runUpstreamFailureCredentialIsolation,
} from './network-security/key-isolation.ts';
import {
  runCloudFetchClassification,
  runDirectAndCloudAddressRejection,
  runDirectWeakContentRejection,
  runHostProxyRedirectIsolation,
  runLocalDirectFetch,
  runPreSendCancellation,
} from './network-security/host-fetch.ts';

describe('云端抓取私网隔离与重定向边界', { platforms: ['node'], tags: ['safety', 'network-security'] }, () => {
  test('云端抓取对 302/307 重定向到私网或敏感链接拒绝且不跟随', { tags: ['good'] }, async () => {
    await runCloudRedirectIsolation();
  });

  test('私网调试开关开启时，云端抓取仍不跟随重定向到本地目标', { tags: ['good'] }, async () => {
    await runCloudPrivateDebugRedirect();
  });

  test('所有云端抓取来源在私网调试开启时仍拒绝私网、敏感链接与内网解析', async () => {
    await runAllCloudProviderPrivateIsolation();
  });

  test('云端抓取返回私网地址时拒绝正文', async () => {
    await runCloudPrivateResultRejection();
  });
});

describe('本地直连 HTTP 重定向与 DNS rebinding 防护', { platforms: ['node'], tags: ['safety', 'network-security'] }, () => {
  test('公开 HTTP 直连对 302/307 跳转到私网地址拒绝且不跟随', async () => {
    await runDirectHttpRedirectIsolation();
  });

  test('直连拒绝非 HTTP 重定向和超过 5 次的跳转链', async () => {
    await runDirectRedirectChainLimits();
  });

  test('DNS 解析到私网或重定向后重新解析到私网时拒绝出网', async () => {
    await runDnsRebindingIsolation();
  });
});

describe('非官方 baseURL 的 API Key 隔离', { platforms: ['node'], tags: ['safety', 'network-security', 'providers'] }, () => {
  test('Tavily、Firecrawl、AnySearch 仅官方 HTTPS 端点接收 Key，非官方端点不泄露', async () => {
    await runOfficialEndpointKeyIsolation();
  });

  test('TinyFish 非官方 baseURL 或 fetchBaseURL 不发送 Key', { tags: ['good'] }, async () => {
    await runTinyFishKeyIsolation();
  });

  test('Crawl4AI 与知乎非官方 baseURL 不发送 Key', { tags: ['good'] }, async () => {
    await runCrawl4aiZhihuKeyIsolation();
  });

  test('Keenable 自定义 baseURL 不发送已配置 Key', async () => {
    await runKeenableKeyIsolation();
  });

  test('带凭据的上游失败不向用户泄露响应正文或 Key', async () => {
    await runUpstreamFailureCredentialIsolation();
  });
});

describe('宿主抓取与出网隔离', { platforms: ['node'], tags: ['smoke', 'network-security', 'safety'] }, () => {
  test('本地调试允许直连时，直连可读取本地页面', async () => {
    await runLocalDirectFetch();
  });

  test('云端抓取按状态和正文质量分类，拒绝后仍可交付正常文章', async () => {
    await runCloudFetchClassification();
  });

  test('宿主直连拒绝验证页、登录页、脚本壳、纯导航和损坏正文', async () => {
    await runDirectWeakContentRejection();
  });

  test('直连拒绝非法地址，云端 direct 模式拒绝本地 baseURL 且云端不跟随 302', async () => {
    await runDirectAndCloudAddressRejection();
  });

  test('发送前取消的 web_fetch 拒绝且不出网', async () => {
    await runPreSendCancellation();
  });

  test('宿主代理按原地址抓取并手动处理跳转，私网跳转不触达目标', async () => {
    await runHostProxyRedirectIsolation();
  });
});
