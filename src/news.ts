import { normalizeHostname } from './domains.ts';
import { hasHan } from './text.ts';

interface LanguageSource {
  readonly url: string;
  readonly title?: string;
}

interface DatedSource {
  readonly publishedAt?: string;
}

const ZH_NEWS_HOSTS = new Set([
  '163.com',
  '36kr.com',
  'caixin.com',
  'chinanews.com.cn',
  'cnbeta.com',
  'geekpark.net',
  'huanqiu.com',
  'ifeng.com',
  'ithome.com',
  'jiemian.com',
  'people.com.cn',
  'qq.com',
  'sina.com.cn',
  'sohu.com',
  'thepaper.cn',
  'xinhuanet.com',
  'yicai.com',
]);

const ZH_MAINSTREAM_HOSTS = new Set(['163.com', 'chinanews.com.cn', 'sohu.com', 'thepaper.cn']);

const EN_NEWS_HOSTS = new Set([
  'apnews.com',
  'arstechnica.com',
  'bbc.com',
  'bloomberg.com',
  'cnn.com',
  'ft.com',
  'nytimes.com',
  'reuters.com',
  'techcrunch.com',
  'techrepublic.com',
  'theinformation.com',
  'theverge.com',
  'venturebeat.com',
  'wired.com',
]);

function hostInDomainSet(hosts: ReadonlySet<string>, host: string): boolean {
  for (const domain of hosts) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export function newsDomainLanguage(url: string): 'zh' | 'en' | undefined {
  try {
    const host = normalizeHostname(new URL(url).hostname);
    if (hostInDomainSet(ZH_NEWS_HOSTS, host)) return 'zh';
    if (hostInDomainSet(EN_NEWS_HOSTS, host)) return 'en';
    return undefined;
  } catch {
    return undefined;
  }
}

export function newsBoostValue(url: string, language: string | undefined): number {
  const domainLanguage = newsDomainLanguage(url);
  if (domainLanguage === undefined || domainLanguage !== language) return 0;
  try {
    const host = normalizeHostname(new URL(url).hostname);
    if (domainLanguage === 'zh' && hostInDomainSet(ZH_MAINSTREAM_HOSTS, host)) return 0.5;
  } catch {
    return 0;
  }
  return 0.12;
}

export const NEWS_FRESHNESS_WINDOW_DAYS: number = 7;
export const NEWS_FRESHNESS_MIN_DATED: number = 3;

export function countFreshSources(sources: readonly DatedSource[], now: number, days: number = NEWS_FRESHNESS_WINDOW_DAYS): number {
  const cutoff = now - days * 86_400_000;
  return sources.filter((source) => {
    const timestamp = Date.parse(source.publishedAt ?? '');
    return Number.isFinite(timestamp) && timestamp >= cutoff;
  }).length;
}

export function filterNewsLanguage<Source extends LanguageSource>(sources: readonly Source[], language: string | undefined): Source[] {
  return sources.filter((source) => {
    const domainLanguage = newsDomainLanguage(source.url);
    if (domainLanguage !== undefined) return language === undefined || domainLanguage === language;
    const title = typeof source.title === 'string' ? source.title.trim() : '';
    if (title.length === 0) return true;
    return language === undefined || (language === 'zh' ? hasHan(title) : !hasHan(title));
  });
}
