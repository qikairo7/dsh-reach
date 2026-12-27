import { expect, test } from 'e2e';
import { CloudFetchGuard } from '../src/cloudPolicy.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { AutoFetchProvider } from '../src/providers/router.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

async function fetchFailure(path: string, respond: (url: string) => Response) {
  const calls: string[] = [];
  const settings = () => ({ ...DEFAULT_SETTINGS, fetchOrder: ['http', 'firecrawl'] });
  const lookup = async () => [{ address: '203.0.113.42', family: 4 }];
  const http = new HttpFetchProvider({
    settings,
    lookup,
    fetch: async (url) => {
      calls.push('http');
      return respond(url);
    },
  });
  const firecrawl = {
    id: 'firecrawl',
    available: () => true,
    ready: async () => true,
    fetch: async () => {
      calls.push('cloud');
      throw new Error('Unexpected cloud request');
    },
  };
  const cloud = new ProviderRunner<{ url: string }, never>({
    settings,
    providers: { firecrawl },
    clock: Date.now,
    guards: [new CloudFetchGuard({ settings, lookup })],
  });
  const provider = new AutoFetchProvider({
    settings,
    providers: { http, firecrawl: { ...firecrawl, fetch: (request) => cloud.attempt('firecrawl', 'fetch', request) } },
  });
  try {
    await provider.fetch({ url: 'https://fixture.example.test/hidden-path' + path });
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;
    expect(calls).toEqual(['http']);
    expect(error.cause === undefined).toEqual(true);
    expect(/fixture[.]example|hidden-path|query-marker|secret-marker|header-marker/iu.test(error.message)).toEqual(false);
    expect(error.code).toEqual('WEB_BLOCKED_URL');
    expect(/cloud fallback.*(?:safety|policy)/iu.test(error.message)).toEqual(true);
    return error.message;
  }
  throw new Error('Expected a failed direct fetch');
}

test.describe('直连失败且安全策略限制云端回退', { platforms: ['node'], tags: ['smoke', 'cloud-policy'] }, () => {
  test('普通查询串保留目标站点的 HTTP 状态', async () => {
    const message = await fetchFailure('?q=query-marker', () => new Response(null, { status: 503 }));
    expect(/HTTP 503/u.test(message)).toEqual(true);
  });

  test('签名链接保留超时原因，不暴露网络异常中的 URL 和请求头', async () => {
    const message = await fetchFailure('?signature=secret-marker', (url) => {
      const failure = new Error(url + ' Bearer header-marker');
      failure.name = 'TimeoutError';
      throw failure;
    });
    expect(/HTTP.*timed out/iu.test(message)).toEqual(true);
  });

  test('普通传输错误不转发原始异常文本或嵌套原因', async () => {
    const message = await fetchFailure('/token/secret-marker', (url) => {
      throw new Error(url + ' Bearer header-marker');
    });
    expect(/HTTP.*failed/iu.test(message)).toEqual(true);
  });

  test('查询页缺少可读正文时说明直连内容问题', async () => {
    const message = await fetchFailure('?page=2', () => new Response('   '));
    expect(/no readable/iu.test(message)).toEqual(true);
  });
});
