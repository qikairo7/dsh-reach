interface DomainRule {
  readonly pattern: RegExp;
  readonly domains: readonly string[];
}

const RULES: readonly DomainRule[] = [
  {
    pattern: /deepseek\s*harness|\bdsh\b/iu,
    domains: ['deepseek-harness.github.io', 'api-docs.deepseek.com'],
  },
  { pattern: /\bnode(?:\.js)?\b/iu, domains: ['nodejs.org'] },
  { pattern: /\b(?:mdn|web api|javascript)\b/iu, domains: ['developer.mozilla.org'] },
  { pattern: /\breact\b/iu, domains: ['react.dev'] },
  { pattern: /\bvue/iu, domains: ['vuejs.org'] },
  { pattern: /\bgit\b/iu, domains: ['git-scm.com'] },
  { pattern: /\bpython\b/iu, domains: ['docs.python.org', 'peps.python.org'] },
  { pattern: /\bpostgres(?:ql)?\b/iu, domains: ['postgresql.org'] },
  { pattern: /\bmysql\b/iu, domains: ['dev.mysql.com'] },
  { pattern: /\b(?:jdk|openjdk|jep)\b/iu, domains: ['openjdk.org', 'docs.oracle.com'] },
  { pattern: /\brfc\s?\d{3,5}\b/iu, domains: ['rfc-editor.org', 'datatracker.ietf.org'] },
  { pattern: /\b(?:promise\.|array\.|abortcontroller|ecmascript|css|html)\b/iu, domains: ['developer.mozilla.org'] },
  { pattern: /\bgolang\b|\bgo\s+(?:programming|language|modules?|toolchain)\b/iu, domains: ['go.dev'] },
  { pattern: /\brust\b/iu, domains: ['doc.rust-lang.org', 'rust-lang.org'] },
  { pattern: /\bdocker\b/iu, domains: ['docs.docker.com'] },
  { pattern: /\b(?:kubernetes|k8s)\b/iu, domains: ['kubernetes.io'] },
  { pattern: /\b(?:aws|amazon web services)\b/iu, domains: ['docs.aws.amazon.com'] },
  { pattern: /\b(?:azure|microsoft)\b/iu, domains: ['learn.microsoft.com'] },
  { pattern: /\bgithub\b/iu, domains: ['docs.github.com'] },
  { pattern: /\btypescript\b/iu, domains: ['typescriptlang.org'] },
  { pattern: /\bjava\b/iu, domains: ['docs.oracle.com'] },
  { pattern: /\b(?:dotnet|csharp)\b|\bc#/iu, domains: ['learn.microsoft.com'] },
  { pattern: /\bnvidia\b/iu, domains: ['docs.nvidia.com'] },
];

export const OFFICIAL_DOC_DOMAINS = Object.freeze([...new Set(RULES.flatMap((rule) => rule.domains))]);

export function officialDomainsForQuery(query: string): string[] {
  const matches = RULES.filter((rule) => rule.pattern.test(query));
  const primary = matches.map(({ domains }) => domains[0]);
  const additional = matches.flatMap(({ domains }) => domains.slice(1));
  return [...new Set([...primary, ...additional])].slice(0, 4);
}

export function isDeprecatedDocUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (normalizeHostname(parsed.hostname) !== 'nodejs.org') return false;
    return (
      /^\/download\/release\//u.test(parsed.pathname) ||
      /^\/(?:en\/)?blog\/release\/v\d+/iu.test(parsed.pathname) ||
      /^\/docs\/v\d+/iu.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function filterOfficialDocs<Source extends { readonly url: string }>(sources: readonly Source[]): Source[] {
  return sources.filter((source) => !isDeprecatedDocUrl(source.url));
}
import { normalizeHostname } from './domains.ts';
