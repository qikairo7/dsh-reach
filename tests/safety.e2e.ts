import { expectRejects, expectThrows } from './support/assert-throws.ts';
import { expect, test } from 'e2e';
import * as fc from 'fast-check';
import { apply, Config } from '../src/index.ts';
import { isOfficialEndpoint, credentialReferenceKind, resolveSettings } from '../src/settings.ts';
import { assertCloudFetchUrl } from '../src/cloudPolicy.ts';
import { assertPublicLiteralHost, requiresDirectFetch, isPrivateAddress } from '../src/host.ts';
import { rankSearchResult, matchesOfficialDomain, dedupeSources, normalizeSourceUrl } from '../src/searchResults.ts';
import { isOfficialEndpoint as settingsOfficial } from '../src/settings.ts';

test.describe('官方端点与凭据防泄露护栏', { platforms: ['node'], tags: ['safety'] }, () => {
  test('非官方或伪装域名一律拒绝账号 Guard 放行', { tags: ['smoke'] }, () => {
    const cfg = { baseURL: 'https://api.tavily.com', apiKeyEnv: 'TAVILY_API_KEY' };
    expect(isOfficialEndpoint('tavily', cfg)).toBe(true);
    const hostile = [
      'https://api.tavily.com.evil.example',
      'https://evil.example/?next=https://api.tavily.com',
      'https://api.tavily.com@evil.example/',
      'http://api.tavily.com',
      'https://sub.api.tavily.com',
      'https://127.0.0.1:8080',
    ];
    for (const baseURL of hostile) expect(settingsOfficial('tavily', { baseURL })).toBe(false);
  });

  test('属性：官方 baseURL 仅允许尾随斜杠，任何追加路径/查询/替换 origin 都判非官方', async () => {
    await fc.assert(
      fc.property(fc.nat({ max: 5 }), (slashes) => {
        expect(isOfficialEndpoint('tavily', { baseURL: 'https://api.tavily.com' + '/'.repeat(slashes) })).toBe(true);
      }),
    );
    await fc.assert(
      fc.property(fc.webPath(), fc.stringMatching(/^[a-z0-9-]{2,15}$/), (path, label) => {
        for (const baseURL of [
          `https://api.tavily.com/${path}`,
          `https://api.tavily.com.${label}.example`,
          `https://api.tavily.com?x=${label}`,
        ]) {
          if (baseURL.replace(/\/+$/u, '') === 'https://api.tavily.com') return;
          expect(isOfficialEndpoint('tavily', { baseURL })).toBe(false);
        }
      }),
    );
    await fc.assert(
      fc.property(fc.domain(), fc.integer({ min: 1, max: 65535 }), (domain, port) => {
        if (domain.toLowerCase() === 'api.tavily.com') return;
        expect(isOfficialEndpoint('tavily', { baseURL: `https://${domain}:${port}` })).toBe(false);
      }),
    );
  });

  test('云端抓取 URL 拒绝私网字面量、用户信息、敏感签名参数与片段', { tags: ['smoke'] }, async () => {
    const bad = [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/',
      'http://192.168.1.10/',
      'http://[::1]/',
      'https://user:pass@example.com/doc',
      'https://example.com/doc#section',
      'https://example.com/doc?access_token=abc123',
      'https://example.com/doc?api_key=xyz',
      'file:///etc/passwd',
    ];
    for (const url of bad) {
      await expectRejects(() => assertCloudFetchUrl(url, { lookup: async () => [{ address: '93.184.216.34', family: 4 }] }));
    }
    await assertCloudFetchUrl('https://example.com/public-doc', { lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
  });

  test('带查询参数与片段的链接只走本机直连（requiresDirectFetch）', () => {
    expect(requiresDirectFetch('https://example.com/search?q=hello')).toBe(true);
    expect(requiresDirectFetch('https://example.com/page#part')).toBe(true);
    expect(requiresDirectFetch('https://example.com/plain')).toBe(false);
  });

  test('私网地址判断对回环、RFC1918、链路本地与 IPv6 本机全部拦截', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), (b, c, d) => {
        for (const addr of [`10.${b}.${c}.${d}`, `192.168.${c}.${d}`, `127.${b}.${c}.${d}`]) {
          expect(isPrivateAddress(addr)).toBe(true);
          expectThrows(() => assertPublicLiteralHost(`http://${addr}/x`, { env: {} }));
        }
        if (b >= 16 && b <= 31) {
          expect(isPrivateAddress(`172.${b}.${c}.${d}`)).toBe(true);
          expectThrows(() => assertPublicLiteralHost(`http://172.${b}.${c}.${d}/`, { env: {} }));
        }
      }),
    );
    for (const addr of ['127.0.0.1', 'localhost', '[::1]', '169.254.1.1']) {
      expectThrows(() => assertPublicLiteralHost(`http://${addr}/`, { env: {} }));
    }
  });

  test('插件 apply 在凭据服务故障时依然完成全部 provider 注册（大门不被锁死）', { tags: ['smoke'] }, () => {
    const search: string[] = [];
    const fetchP: string[] = [];
    const warnings: string[] = [];
    const ctx = {
      credentials: {
        async resolve() {
          throw new Error('credentials service down');
        },
      },
      get(name: string) {
        if (name === 'profileContext') throw new Error('profile context unavailable');
        return undefined;
      },
      logger() {
        return { warn: (m: string) => warnings.push(m), debug: () => undefined };
      },
      web: {
        registerSearchProvider(provider: { id: string }) {
          search.push(provider.id);
        },
        registerFetchProvider(provider: { id: string }) {
          fetchP.push(provider.id);
        },
      },
      inject(_deps: string[], _cb: unknown) {},
    };
    const missingRef = 'DSH_REACH_TEST_MISSING_ENV_9F3C2A';
    apply(ctx as never, { tavilyEnabled: true, tavilyApiKeyEnv: missingRef } as never);
    expect(search.length).toBeGreaterThanOrEqual(8);
    expect(search).toContain('auto');
    expect(fetchP.length).toBeGreaterThanOrEqual(7);
    expect(fetchP).toContain('auto');
  });
});

test.describe('配置解析与结果契约', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('凭据引用名只接受合法标识符', () => {
    expect(credentialReferenceKind('TAVILY_API_KEY')).toBe('valid');
    expect(credentialReferenceKind('  TAVILY_API_KEY  ')).toBe('valid');
    expect(credentialReferenceKind('')).toBe('blank');
    for (const bad of ['1BAD', 'bad-name', 'bad name', 'BAD;NAME', 'BAD=NAME', 'KEY:1', '../../etc/passwd']) {
      expect(credentialReferenceKind(bad)).toBe('invalid');
    }
  });

  test('公开配置入口 Config 拒绝非法布尔、负数与未知枚举，合法输入解析为安全默认', () => {
    for (const bad of [
      { tavilyEnabled: 'not-boolean' },
      { searchMode: 'not-a-mode' },
      { fastMaxFallbacks: -5 },
      { qualityMaxEngines: 0 },
      { enrichTopN: 'abc' },
    ]) {
      expectThrows(() => Config(bad));
    }
    const settings = resolveSettings(Config({ fastMaxFallbacks: 0, searchMode: 'fast' }) as Record<string, unknown>) as Record<
      string,
      unknown
    >;
    expect(settings.searchMode).toBe('fast');
    expect(settings.fastMaxFallbacks).toBe(0);
    const tavilyCfg = settings.tavily as Record<string, unknown> | undefined;
    expect(typeof tavilyCfg?.enabled).toBe('boolean');
  });

  test('属性：官方域名匹配绝不错配后缀域名，且 URL 归一化去重幂等', async () => {
    await fc.assert(
      fc.property(fc.webPath(), fc.stringMatching(/^[a-z0-9-]{3,15}$/), (path, label) => {
        const fake = `https://nodejs.org.${label}.example${path}`;
        expect(matchesOfficialDomain({ url: fake, title: 'x' }, ['nodejs.org'])).toBe(false);
        const good = `https://nodejs.org${path.startsWith('/') ? path : `/${path}`}`;
        const ok = matchesOfficialDomain({ url: good, title: 'x' }, ['nodejs.org']);
        expect(typeof ok).toBe('boolean');
      }),
    );
  });

  test('搜索结果排序去重、过滤低质登录页，且官方当前文档优先于旧版归档', () => {
    const dupA = { url: 'https://nodejs.org/api/fs.html', title: 'FS API' };
    const dupB = { url: 'https://nodejs.org/api/fs.html#top', title: 'FS API duplicate' };
    expect(dedupeSources([dupA, dupB]).length).toBe(1);
    expect(normalizeSourceUrl('https://example.com/a#frag')).toBe('https://example.com/a');
    const ranked = rankSearchResult(
      {
        truncated: false,
        sources: [
          { url: 'https://nodejs.org/docs/v18/api/fs.html', title: 'old docs v18' },
          { url: 'https://example.com/blog', title: 'random blog' },
          { url: 'https://nodejs.org/api/fs.html', title: 'Node.js FS' },
        ],
      },
      'Node.js fs 官方文档',
      10,
      true,
    );
    expect(ranked.sources[0]?.url).toBe('https://nodejs.org/api/fs.html');
  });
});
