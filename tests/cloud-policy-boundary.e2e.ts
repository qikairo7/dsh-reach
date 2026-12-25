import { expect, test } from 'e2e';
import { assertCloudFetchUrl, CloudFetchGuard } from '../src/cloudPolicy.ts';

const lookup = async () => [{ address: '93.184.216.34', family: 4 }] as const;

test.describe('云端抓取安全边界', { platforms: ['node'], tags: ['safety', 'cloud-policy'] }, () => {
  test('非法 URL、控制字符、凭据与编码凭据在发起请求前被拒绝', async () => {
    const cases = [
      'not a url',
      'file:///tmp/page',
      'https://user:pass@example.com/page',
      'https://example.com/page#section',
      'https://example.com/page?token=abc',
      'https://example.com/page?q=Bearer%20abc',
      'https://example.com/%74oken/abc',
      'https://example.com/page?q=%E0%A4%A',
      'https://example.com\\page',
      'https://example.com/\npage',
      `https://example.com/${'a'.repeat(8_192)}`,
    ];
    for (const url of cases) {
      let caught: unknown;
      try {
        await assertCloudFetchUrl(url, { lookup });
      } catch (error) {
        caught = error;
      }
      expect(caught, url).toBeDefined();
    }
    expect(await assertCloudFetchUrl('https://example.com/page', { lookup })).toBeUndefined();
    expect(await assertCloudFetchUrl('https://example.com/guide', { lookup, env: {} })).toBeUndefined();
  });

  test('非云端、禁用来源与缺失 URL 的请求跳过或不放行', async () => {
    const guard = new CloudFetchGuard<{ url?: string }, unknown>({
      settings: () => ({ tavily: { enabled: true, fetchEnabled: false }, keenable: { enabled: true, fetchEnabled: true } }),
      lookup,
      env: {},
    });
    const base = { provider: 'tavily', capability: 'fetch' as const, request: { url: 'https://example.com/page' }, settings: {} };
    expect(await guard.begin({ ...base, capability: 'search' })).toMatchObject({ permit: { state: { cloud: false } } });
    expect(await guard.begin({ ...base, provider: 'http' })).toMatchObject({ permit: { state: { cloud: false } } });
    expect(await guard.begin(base)).toMatchObject({ skip: 'fetch is disabled for this service' });
    const missing = await guard.begin({ ...base, provider: 'keenable', request: {} });
    expect(missing).toMatchObject({ skip: 'cloud fetch request has no URL', failure: { code: 'WEB_INVALID_URL' } });
  });

  test('非云端许可或非抓取结果原样返回且不触发正文检查', async () => {
    const guard = new CloudFetchGuard<{ url: string }, unknown>({
      settings: () => ({ keenable: { enabled: true, fetchEnabled: true } }),
      lookup,
    });
    const context = { provider: 'keenable', capability: 'fetch' as const, request: { url: 'https://example.com/page' }, settings: {} };
    const result = { url: 'https://example.com/page', statusCode: 200, body: { kind: 'text', content: '' } };
    expect(await guard.commit({ source: 'cloud-policy', state: { cloud: false } }, result, context)).toBe(result);
    expect(await guard.commit({ source: 'cloud-policy' }, result, context)).toBe(result);
    expect(await guard.commit({ source: 'cloud-policy', state: {} }, result, context)).toBe(result);
    expect(await guard.commit({ source: 'cloud-policy', state: { cloud: true } }, result, { ...context, capability: 'search' })).toBe(
      result,
    );
    expect(await guard.commit({ source: 'cloud-policy', state: { cloud: true } }, null, context)).toBeNull();
  });
});
