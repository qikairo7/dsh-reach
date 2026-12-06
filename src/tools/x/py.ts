const ALWAYS_SAFE = /[A-Za-z0-9_.\-~]/;

export function quote(s: string, safe = '/'): string {
  let out = '';
  for (const byte of Buffer.from(String(s), 'utf8')) {
    const ch = String.fromCharCode(byte);
    out += byte < 0x80 && (ALWAYS_SAFE.test(ch) || safe.includes(ch)) ? ch : '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function compactJson(value: unknown): string {
  return JSON.stringify(value);
}
