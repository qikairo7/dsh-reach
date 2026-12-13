import { isDomainOrSubdomain, normalizeHostname } from './domains.ts';
import { OFFICIAL_DOC_DOMAINS } from './officialDocs.ts';

export function isOfficialDocHost(host: unknown): boolean {
  if (typeof host !== 'string') return false;
  const normalized = normalizeHostname(host);
  if (normalized === 'cloud.google.com' || normalized === 'python.org') return true;
  if (normalized.startsWith('docs.') || normalized.startsWith('developer.')) return true;
  return normalized.endsWith('.github.io') || OFFICIAL_DOC_DOMAINS.some((domain) => isDomainOrSubdomain(normalized, domain));
}
