export function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/\.+$/u, '')
    .replace(/^(?:www\.)+/u, '');
}

export function isDomainOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function hostMatchesDomain(url: string, domain: string | undefined): boolean {
  if (typeof domain !== 'string') return false;
  try {
    return isDomainOrSubdomain(normalizeHostname(new URL(url).hostname), normalizeHostname(domain));
  } catch {
    return false;
  }
}
