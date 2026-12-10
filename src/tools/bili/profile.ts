import { chromeMajorVersion, secChUaFor } from '../ch-ua.ts';

export const PROFILE = {
  ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
  webglVersion: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
  webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti (0x00002D04) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  webglVendor: 'Google Inc. (NVIDIA)',
};
export const BROWSER = 'chrome_146';
export const API = 'https://api.bilibili.com';
export const MAIN = 'https://www.bilibili.com';
export const SEARCH_ORIGIN = 'https://search.bilibili.com';
export function buildHeaders(
  options: { origin?: string; accept?: string; sameOrigin?: boolean; referer?: string } = {},
): Array<[string, string]> {
  const origin = options.origin ?? SEARCH_ORIGIN;
  const rows: Array<[string, string]> = [
    ['sec-ch-ua', secChUaFor(chromeMajorVersion(PROFILE.ua))],
    ['sec-ch-ua-mobile', '?0'],
    ['sec-ch-ua-platform', '"Windows"'],
    ['user-agent', PROFILE.ua],
    ['accept', options.accept ?? 'application/json, text/plain, */*'],
  ];
  if (options.sameOrigin !== true) rows.push(['origin', origin]);
  rows.push(
    ['sec-fetch-site', options.sameOrigin === true ? 'same-origin' : 'same-site'],
    ['sec-fetch-mode', 'cors'],
    ['sec-fetch-dest', 'empty'],
    ['referer', options.referer ?? `${origin}/`],
    ['accept-encoding', 'gzip, deflate, br, zstd'],
    ['accept-language', 'zh-CN,zh;q=0.9,en;q=0.8,zh-TW;q=0.7,ja;q=0.6'],
    ['priority', 'u=1, i'],
  );
  return rows;
}
