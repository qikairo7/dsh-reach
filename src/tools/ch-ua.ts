const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
const GREASE_VERSIONS = ['8', '99', '24'];
const BRAND_ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

export function chromeMajorVersion(ua: string): number {
  return Number(/Chrome\/(\d+)/u.exec(ua)?.[1] ?? 0);
}

function greasedBrand(seed: number): string {
  const at = seed % GREASE_CHARS.length;
  return `Not${GREASE_CHARS[at]}A${GREASE_CHARS[(at + 1) % GREASE_CHARS.length]}Brand`;
}

export function secChUaFor(majorVersion: number): string {
  const brands: Array<[string, string]> = [
    [greasedBrand(majorVersion), GREASE_VERSIONS[majorVersion % GREASE_VERSIONS.length]],
    ['Chromium', String(majorVersion)],
    ['Google Chrome', String(majorVersion)],
  ];
  const ordered: Array<[string, string]> = brands.map((): [string, string] => ['', '']);
  BRAND_ORDERS[majorVersion % BRAND_ORDERS.length].forEach((slot, index) => {
    ordered[slot] = brands[index];
  });
  return ordered.map(([brand, version]) => `"${brand}";v="${version}"`).join(', ');
}
