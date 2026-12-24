import { expect, test } from 'e2e';
import { hostMatchesDomain, isDomainOrSubdomain, normalizeHostname } from '../src/domains.ts';
import { filterOfficialDocs, officialDomainsForQuery } from '../src/officialDocs.ts';
import { dedupeSources, mergeSearchResults, normalizeSourceUrl } from '../src/searchResults.ts';

test.describe('域名与来源归一化外部行为', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('域名匹配拒绝后缀欺骗域名并接受合法子域名', () => {
    expect(normalizeHostname('WWW.TypeScriptLang.org')).toBe('typescriptlang.org');
    expect(isDomainOrSubdomain('docs.typescriptlang.org', 'typescriptlang.org')).toBe(true);
    expect(isDomainOrSubdomain('typescriptlang.org.evil.example', 'typescriptlang.org')).toBe(false);
    expect(hostMatchesDomain('https://www.typescriptlang.org/docs/handbook', 'typescriptlang.org')).toBe(true);
    expect(hostMatchesDomain('https://typescriptlang.org.evil.example/docs', 'typescriptlang.org')).toBe(false);
    expect(hostMatchesDomain('not-a-url', 'typescriptlang.org')).toBe(false);
    expect(hostMatchesDomain('https://typescriptlang.org', undefined)).toBe(false);
  });

  test('来源 URL 去除跟踪参数并跨来源去重合并', () => {
    expect(normalizeSourceUrl('https://WWW.example.com/guide/?utm_source=x&b=2&a=1#top')).toBe('https://example.com/guide?a=1&b=2');
    const merged = mergeSearchResults([
      {
        sources: [
          { url: 'https://example.com/a?utm_campaign=1', title: 'First', snippet: 'alpha' },
          { url: 'https://example.com/shared', title: 'Shared A', snippet: 'shared' },
        ],
        truncated: false,
      },
      {
        sources: [
          { url: 'https://www.example.com/shared#section', title: 'Shared B', snippet: 'shared duplicate' },
          { url: 'https://example.com/b', title: 'Second', snippet: 'beta' },
        ],
        truncated: true,
      },
    ]);
    expect(merged.sources.map((item) => normalizeSourceUrl(item.url))).toEqual([
      'https://example.com/a',
      'https://example.com/shared',
      'https://example.com/b',
    ]);
    expect(merged.truncated).toBe(true);
    expect(merged.content).toBeUndefined();
    expect(dedupeSources(merged.sources)).toHaveLength(3);
  });

  test('官方文档域名识别与过时文档过滤', () => {
    const typescriptDomains = officialDomainsForQuery('TypeScript official documentation');
    expect(typescriptDomains).toContain('typescriptlang.org');
    const kept = filterOfficialDocs([
      { url: 'https://nodejs.org/api/fs.html' },
      { url: 'https://nodejs.org/docs/v18/api/fs.html' },
      { url: 'https://nodejs.org/en/blog/release/v20.0.0/' },
    ]);
    expect(kept).toEqual([{ url: 'https://nodejs.org/api/fs.html' }]);
  });
});
