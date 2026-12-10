export function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./u, '');
}

export function hostMatchesDomain(url: string, domain: string | undefined): boolean {
  if (typeof domain !== 'string') return false;
  try {
    const host = normalizeHostname(new URL(url).hostname);
    const target = normalizeHostname(domain);
    return host === target || host.endsWith(`.${target}`);
  } catch {
    return false;
  }
}
