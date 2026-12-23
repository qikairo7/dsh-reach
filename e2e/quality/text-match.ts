export const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const ASCII_WORD = /[A-Za-z0-9_]/u;

export function matchesTerm(text: string, needle: string): boolean {
  if (needle.length === 0) return false;
  if (CJK.test(needle)) return text.includes(needle);
  let index = text.indexOf(needle);
  while (index >= 0) {
    const before = text.charAt(index - 1);
    const after = text.charAt(index + needle.length);
    const leftOk = !ASCII_WORD.test(needle.charAt(0)) || !ASCII_WORD.test(before);
    const rightOk = !ASCII_WORD.test(needle.charAt(needle.length - 1)) || !ASCII_WORD.test(after);
    if (leftOk && rightOk) return true;
    index = text.indexOf(needle, index + 1);
  }
  return false;
}
