import { normalizeHostname } from './domains.ts';

const SITE_PATTERN = /(?:^|\s)site:([^\s]+)/iu;
const SITE_CHARSET = /^[a-z0-9.-]+$/iu;
const LANG_PATTERN = /(?:^|\s)lang:([^\s]+)/iu;
const AFTER_PATTERN = /(?:^|\s)after:(\d{4}(?:-\d{2}-\d{2})?)(?![\d-])/iu;
const BEFORE_PATTERN = /(?:^|\s)before:(\d{4}(?:-\d{2}-\d{2})?)(?![\d-])/iu;

export interface QuerySyntax {
  readonly site: string | undefined;
  readonly lang: string | undefined;
  readonly after: string | undefined;
  readonly before: string | undefined;
}

function isCalendarDate(value: string): boolean {
  if (/^\d{4}$/u.test(value)) return true;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function readDateOperator(text: string, pattern: RegExp): string | undefined {
  const value = text.match(pattern)?.[1];
  return value !== undefined && isCalendarDate(value) ? value : undefined;
}

export function parseQuerySyntax(query: unknown): QuerySyntax {
  const text = typeof query === 'string' ? query : '';
  const site = text.match(SITE_PATTERN)?.[1];
  return {
    site: site !== undefined && SITE_CHARSET.test(site) ? site : undefined,
    lang: text.match(LANG_PATTERN)?.[1],
    after: readDateOperator(text, AFTER_PATTERN),
    before: readDateOperator(text, BEFORE_PATTERN),
  };
}

type SiteBackendId = 'x' | 'bilibili' | 'xhs';

interface SiteBackend {
  readonly id: SiteBackendId;
  readonly settingsKey: 'xTools' | 'bilibiliTools' | 'xhsTools';
  readonly wants: (query: unknown) => boolean;
}

function makeSiteWants(domain: string): (query: unknown) => boolean {
  return (query) => {
    const site = parseQuerySyntax(query).site;
    if (site === undefined) return false;
    const host = normalizeHostname(site.replace(/\.+$/u, ''));
    return host === domain || host.endsWith(`.${domain}`);
  };
}

export const wantsX = makeSiteWants('x.com');
export const wantsBilibili = makeSiteWants('bilibili.com');
export const wantsXhs = makeSiteWants('xiaohongshu.com');

export const SITE_BACKENDS: readonly SiteBackend[] = Object.freeze([
  { id: 'x', settingsKey: 'xTools', wants: wantsX },
  { id: 'bilibili', settingsKey: 'bilibiliTools', wants: wantsBilibili },
  { id: 'xhs', settingsKey: 'xhsTools', wants: wantsXhs },
]);
