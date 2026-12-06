import { createHash } from 'node:crypto';
export type Pairs = Array<[string, string | number]>;
const SAFE = /[A-Za-z0-9_.\-~]/u;
export function quotePlus(value: string, safe = ''): string {
  let out = '';
  for (const byte of Buffer.from(String(value), 'utf8')) {
    const char = byte < 0x80 ? String.fromCharCode(byte) : '';
    if (char === ' ') out += '+';
    else if (char !== '' && (SAFE.test(char) || safe.includes(char))) out += char;
    else out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}
export const md5Hex = (data: string): string => createHash('md5').update(data).digest('hex');
export function qvId(): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}
export const MIXIN_KEY_ENC_TAB: readonly number[] =
  '46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52'
    .split(',')
    .map(Number);
export const extractKey = (url: string): string => url.slice(url.lastIndexOf('/') + 1).split('.')[0] ?? '';
export function mixinKey(imgKey: string, subKey: string): string {
  const raw = (imgKey.includes('/') ? extractKey(imgKey) : imgKey) + (subKey.includes('/') ? extractKey(subKey) : subKey);
  return MIXIN_KEY_ENC_TAB.map((index) => raw[index])
    .join('')
    .slice(0, 32);
}
export function encWbi(params: Pairs, key: string, wts: number): Pairs {
  const toSign = [...params.filter(([k]) => k !== 'wts'), ['wts', wts] as [string, number]];
  toSign.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = toSign.map(([k, v]) => `${quotePlus(k)}=${quotePlus(String(v).replace(/[!'()*]/gu, ''))}`).join('&');
  return [...params.filter(([k]) => k !== 'w_rid' && k !== 'wts'), ['w_rid', md5Hex(query + key)], ['wts', wts]];
}
