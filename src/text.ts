const HAN_CHARACTER = /\p{Script=Han}/u;

export function hasHan(value: unknown): boolean {
  return typeof value === 'string' && HAN_CHARACTER.test(value);
}

export function detectLanguage(text: unknown): 'zh' | 'en' {
  return hasHan(text) ? 'zh' : 'en';
}
