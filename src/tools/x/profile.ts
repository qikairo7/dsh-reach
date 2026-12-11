import { chromeMajorVersion, secChUaFor } from '../ch-ua.ts';

export const PUBLIC_BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

export const PROFILE = {
  ua: UA,
  secChUa: secChUaFor(chromeMajorVersion(UA)),
  secChUaMobile: '?0',
  secChUaPlatform: '"Windows"',
  acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8,zh-TW;q=0.7,ja;q=0.6',
  clientLanguage: 'zh-CN',
};

export const BROWSER = 'chrome_149';
export const X_HOST = 'https://x.com';

interface GraphqlAuth {
  ct0: string;
  lang: string;
  loggedIn: boolean;
}

interface GraphqlHeaderOptions {
  xctid?: string;
  referer?: string;
}

function secFetchSite(url: string): 'same-origin' | 'same-site' | 'cross-site' {
  const host = (new URL(url).hostname || '').toLowerCase();
  if (host === 'x.com' || host === 'www.x.com') return 'same-origin';
  if (host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) return 'same-site';
  return 'cross-site';
}

export function fetchHeaders(url: string): Array<[string, string]> {
  return [
    ['user-agent', PROFILE.ua],
    ['sec-ch-ua', PROFILE.secChUa],
    ['sec-ch-ua-mobile', PROFILE.secChUaMobile],
    ['sec-ch-ua-platform', PROFILE.secChUaPlatform],
    ['accept', '*/*'],
    ['accept-encoding', 'gzip, deflate, br, zstd'],
    ['accept-language', PROFILE.acceptLanguage],
    ['priority', 'u=1, i'],
    ['sec-fetch-site', secFetchSite(url)],
    ['sec-fetch-mode', 'cors'],
    ['sec-fetch-dest', 'empty'],
  ];
}

export function buildGraphqlHeaders(url: string, auth: GraphqlAuth, options: GraphqlHeaderOptions = {}): Array<[string, string]> {
  const x: Array<[string, string]> = [
    ['content-type', 'application/json'],
    ['authorization', PUBLIC_BEARER],
  ];
  if (auth.loggedIn) x.push(['x-twitter-auth-type', 'OAuth2Session']);
  x.push(['x-csrf-token', auth.ct0], ['x-twitter-client-language', auth.lang], ['x-twitter-active-user', 'yes']);
  if (options.xctid) x.push(['x-client-transaction-id', options.xctid]);
  if (options.referer) x.push(['referer', options.referer]);
  return [...x, ...fetchHeaders(url)];
}
