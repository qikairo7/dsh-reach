import { expect, test } from 'e2e';
import { hostMatchesDomain, isDomainOrSubdomain, normalizeHostname } from '../src/domains.ts';
import { filterOfficialDocs, officialDomainsForQuery } from '../src/officialDocs.ts';
import { mergeSearchResults } from '../src/searchResults.ts';

test.describe('域名与来源归一化外部行为', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('域名匹配拒绝后缀欺骗与非法 URL，识别官方域名并过滤过时文档', () => {
    expect(normalizeHostname('WWW.TypeScriptLang.org')).toBe('typescriptlang.org');
    expect(isDomainOrSubdomain('docs.typescriptlang.org', 'typescriptlang.org')).toBe(true);
    expect(isDomainOrSubdomain('typescriptlang.org.evil.example', 'typescriptlang.org')).toBe(false);
    expect(hostMatchesDomain('https://www.typescriptlang.org/docs/handbook', 'typescriptlang.org')).toBe(true);
    expect(hostMatchesDomain('https://typescriptlang.org.evil.example/docs', 'typescriptlang.org')).toBe(false);
    expect(hostMatchesDomain('not-a-url', 'typescriptlang.org')).toBe(false);
    expect(hostMatchesDomain('https://typescriptlang.org', undefined)).toBe(false);
    const typescriptDomains = officialDomainsForQuery('TypeScript official documentation');
    expect(typescriptDomains).toContain('typescriptlang.org');
    const kept = filterOfficialDocs([
      { url: 'https://nodejs.org/api/fs.html' },
      { url: 'https://nodejs.org/docs/v18/api/fs.html' },
      { url: 'https://nodejs.org/en/blog/release/v20.0.0/' },
      { url: 'https://nodejs.org/download/release/v20.0.0/' },
    ]);
    expect(kept).toEqual([{ url: 'https://nodejs.org/api/fs.html' }]);
  });

  test('mergeSearchResults 交错合并多路结果去重，合并 truncated 并取首个非空 content', () => {
    const merged = mergeSearchResults([
      {
        sources: [
          { url: 'https://example.com/a', title: 'A1' },
          { url: 'https://www.example.com/shared#top', title: 'Shared from first' },
        ],
        truncated: false,
      },
      { sources: [], truncated: true, content: '   ' },
      {
        sources: [
          { url: 'https://example.com/shared', title: 'Shared from third' },
          { url: 'https://example.com/b', title: 'B2' },
        ],
        truncated: false,
        content: 'first non-empty content',
      },
      { sources: [{ url: 'https://example.com/c', title: 'C3' }], truncated: false, content: 'later content' },
    ]);
    expect(merged.sources.map((item) => item.url)).toEqual([
      'https://example.com/a',
      'https://example.com/shared',
      'https://example.com/c',
      'https://example.com/b',
    ]);
    expect(merged.sources[1]?.title).toBe('Shared from third');
    expect(merged.truncated).toBe(true);
    expect(merged.content).toBe('first non-empty content');
  });
});
