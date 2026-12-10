import { normalizeHostname } from './domains.ts';
import { newsBoostValue } from './news.ts';
import { isDeprecatedDocUrl } from './officialDocs.ts';

interface ScoredSource {
  readonly url: string;
}

interface RankedCandidate<Source extends ScoredSource> {
  readonly source: Source;
  readonly score?: number;
  readonly rank?: number;
  readonly index?: number;
}

interface AuthorityOptions<Source extends ScoredSource> {
  readonly news?: boolean;
  readonly language?: string;
  readonly providerBoost?: (source: Source) => number | undefined;
}

const OFFICIAL_DOC_HOSTS = new Set([
  'api-docs.deepseek.com',
  'cloud.google.com',
  'developer.android.com',
  'developer.apple.com',
  'developer.chrome.com',
  'developer.hashicorp.com',
  'developer.mozilla.org',
  'developer.nvidia.com',
  'doc.rust-lang.org',
  'docs.ansible.com',
  'docs.aws.amazon.com',
  'docs.docker.com',
  'docs.github.com',
  'docs.microsoft.com',
  'docs.nvidia.com',
  'docs.oracle.com',
  'docs.redhat.com',
  'go.dev',
  'kubernetes.io',
  'learn.microsoft.com',
  'nodejs.org',
  'python.org',
  'react.dev',
  'rust-lang.org',
  'typescriptlang.org',
]);

export function isOfficialDocHost(host: unknown): boolean {
  if (typeof host !== 'string') return false;
  const normalized = normalizeHostname(host);
  if (OFFICIAL_DOC_HOSTS.has(normalized)) return true;
  if (normalized.startsWith('docs.') || normalized.startsWith('developer.')) return true;
  if (normalized.endsWith('.github.io')) return true;
  return false;
}

export function authorityBoost(url: string): number {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 0;
  }
  if (isOfficialDocHost(host)) return 0.2;
  if (host === 'github.com' || host === 'stackoverflow.com') return 0.1;
  if (host.endsWith('.gov') || host.endsWith('.edu')) return 0.15;
  if (host.endsWith('.wikipedia.org')) return 0.05;
  return 0;
}

export function sortByAuthority<Source extends ScoredSource>(
  scored: readonly RankedCandidate<Source>[],
  options: AuthorityOptions<Source> = {},
): RankedCandidate<Source>[] {
  const boost = (source: Source): number => {
    let value = authorityBoost(source.url);
    if (isDeprecatedDocUrl(source.url)) value -= 0.3;
    if (options.news === true) value += newsBoostValue(source.url, options.language);
    if (typeof options.providerBoost === 'function') value += options.providerBoost(source) ?? 0;
    return value;
  };
  return [...scored].sort((left, right) => {
    const leftScore = (left.score ?? 0) + boost(left.source);
    const rightScore = (right.score ?? 0) + boost(right.source);
    if (rightScore !== leftScore) return rightScore - leftScore;
    return (left.rank ?? left.index ?? 0) - (right.rank ?? right.index ?? 0);
  });
}
