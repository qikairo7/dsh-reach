import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import type { WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { isPublicFetchRequest, isPublicSearchRequest } from './cacheKey.ts';
import { endsTurn } from './turnPolicy.ts';
import { requiresDirectFetch } from './host.ts';

type PublicDocument = { at: number; ttl: number } & (
  { html: string } | { html: string; etag: string } | { content: string; ranges: ReadonlyMap<string, { start: number; end: number }> }
);

class Turn {
  readonly stats = {
    searches: 0,
    fetches: 0,
    fetchRequests: { zero: 0, one: 0, multiple: 0, extra: 0 },
    extraRequests: { redirects: 0, toCloud: 0, toDirect: 0, switchedSource: 0, sameSource: 0 },
    queries: 0,
    repeatedQueries: 0,
    searchesWithoutNewLinks: 0,
    pages: 0,
    sourceRequests: 0,
    directRequests: 0,
    conditionalRequests: 0,
    notModified: 0,
    directBodyBytes: 0,
    deliveredChars: 0,
    deliveredCharsByKind: { page: 0, section: 0, overview: 0, preview: 0 },
    truncatedByKind: { page: 0, section: 0, overview: 0, preview: 0 },
    repeatedDeliveryUrls: 0,
    distinctSections: 0,
    additionalSections: 0,
    repeatedSections: 0,
    repeatedBodyChars: 0,
    distinctBodies: 0,
    repeatedUrls: 0,
    sameUrlBodyRepeats: 0,
    otherUrlBodyRepeats: 0,
    sectionReads: 0,
    sectionReuses: 0,
    cacheHits: 0,
    joinedRequests: 0,
    missingHits: 0,
  };
  readonly sources = new Map<string, number>();
  readonly outcomes = new Map<string, { nonempty: number; empty: number; failed: number }>();
  readonly searchSourceLinks = new Map<string, { returned: number; links: Set<string> }>();
  readonly queries = new Set<string>();
  readonly urls = new Set<string>();
  readonly links = new Set<string>();
  readonly retrieved = new Set<string>();
  readonly deliveredUrls = new Set<string>();
  readonly sections = new Map<string, Set<string>>();
  readonly bodySources = new Map<string, Set<string>>();
  readonly excludedBodies = new WeakSet<WebFetchResult>();
  readonly deliveries = { page: 0, section: 0, overview: 0, preview: 0, failed: 0 };
  readonly missing = new Map<string, { status: number; at: number }>();
  readonly usage = new Map<string, number>();
  readonly number: number;
  readonly documents = new Map<string, PublicDocument & { bytes: number }>();
  readonly reading = new Map<string, Promise<void>>();
  active = true;

  trackRequest(provider: string | undefined, redirected: boolean) {
    this.stats[provider === undefined ? 'directRequests' : 'sourceRequests']++;
    const call = scope.getStore();
    if (!call?.fetch || call.turn !== this) return;
    const counts = this.stats.fetchRequests;
    if (call.fetch !== 'zero') {
      counts.extra++;
      const extra = this.stats.extraRequests;
      if (redirected) extra.redirects++;
      else if (call.previous === provider) extra.sameSource++;
      else if (call.previous === undefined) extra.toCloud++;
      else if (provider === undefined) extra.toDirect++;
      else extra.switchedSource++;
    }
    call.previous = provider;
    if (call.fetch === 'multiple') return;
    counts[call.fetch]--;
    call.fetch = call.fetch === 'zero' ? 'one' : 'multiple';
    counts[call.fetch]++;
  }

  remember(key: string, doc: PublicDocument, maxEntries: number, maxBytes: number) {
    const bytes = Buffer.byteLength('html' in doc ? doc.html : doc.content);
    if (!this.active || bytes > maxBytes || maxEntries < 1) return;
    this.documents.delete(key);
    let total = bytes;
    for (const [other, entry] of this.documents) {
      if (Date.now() - entry.at >= entry.ttl) this.documents.delete(other);
      else total += entry.bytes;
    }
    for (const [oldest, entry] of this.documents) {
      if (this.documents.size < Math.min(3, maxEntries) && total <= maxBytes) break;
      this.documents.delete(oldest);
      total -= entry.bytes;
    }
    this.documents.set(key, { ...doc, bytes });
  }

  constructor(number: number) {
    this.number = number;
  }
}

const scope = new AsyncLocalStorage<{ turn: Turn; fetch?: 'zero' | 'one' | 'multiple'; previous?: string | undefined } | undefined>();

export function currentTurn() {
  const turn = scope.getStore()?.turn;
  return turn?.active ? turn : undefined;
}

export function currentFetchTurn() {
  return scope.getStore()?.fetch ? currentTurn() : undefined;
}

export function fingerprint(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function trackQuery(request: WebSearchRequest, domains: readonly string[] = []) {
  const turn = currentTurn();
  if (!turn) return;
  turn.stats.queries++;
  if (!isPublicSearchRequest(request)) return;
  const key = fingerprint(JSON.stringify([request.query.trim(), domains]));
  if (turn.queries.has(key)) turn.stats.repeatedQueries++;
  turn.queries.add(key);
}

export function trackOutcome(provider: string, capability: 'search' | 'fetch', result?: WebSearchResult | WebFetchResult) {
  const turn = currentTurn();
  if (!turn) return;
  const key = `${capability}:${provider}`;
  const counts = turn.outcomes.get(key) ?? { nonempty: 0, empty: 0, failed: 0 };
  if (!result) counts.failed++;
  else if ('sources' in result ? result.sources.length > 0 : result.body?.content?.trim()) counts.nonempty++;
  else counts.empty++;
  turn.outcomes.set(key, counts);
  if (capability !== 'search') return;
  const links = turn.searchSourceLinks.get(provider) ?? { returned: 0, links: new Set<string>() };
  turn.searchSourceLinks.set(provider, links);
  if (!result || !('sources' in result)) return;
  for (const { url } of result.sources) {
    const link = sourceLinkKey(url);
    if (link === undefined) continue;
    links.returned++;
    links.links.add(link);
  }
}

export function documentTarget(url: string) {
  if (url.includes('?') || url.includes('\\') || url.length > 8192 || /[\r\n\t]/u.test(url)) return undefined;
  const parsed = URL.parse(url);
  if (!parsed) return undefined;
  if (!url.includes('#')) {
    if (!isPublicFetchRequest({ url }) || requiresDirectFetch(parsed.href)) return undefined;
    return { id: undefined, key: fingerprint(parsed.href) };
  }
  let id: string;
  try {
    id = decodeURIComponent(parsed.hash.slice(1));
  } catch {
    return undefined;
  }
  if (!/^[\p{L}\p{N}_.:~-]{1,128}$/u.test(id)) return undefined;
  parsed.hash = '';
  if (requiresDirectFetch(parsed.href) || !isPublicFetchRequest({ url: parsed.href })) return undefined;
  parsed.searchParams.set('fragment', id);
  if (!isPublicFetchRequest({ url: parsed.href })) return undefined;
  parsed.search = '';
  return { id, key: fingerprint(parsed.href) };
}

function publicPage(url: string) {
  return isPublicFetchRequest({ url }) || documentTarget(url) !== undefined;
}

function publicHost(hostname: string) {
  const host = hostname.replace(/\.$/u, '');
  return !/(?:^|\.)(?:localhost|local|internal)$/u.test(host) && (host.includes('.') || host.includes(':'));
}

function sourceLinkKey(url: string) {
  if (!publicPage(url)) return undefined;
  const parsed = new URL(url);
  if (!publicHost(parsed.hostname)) return undefined;
  if (requiresDirectFetch(parsed.href.split(/[?#]/u, 1)[0] ?? parsed.href)) return undefined;
  return fingerprint(parsed.href);
}

function summarizeSourceLinks(turn: Turn) {
  const sourceCounts = new Map<string, number>();
  for (const { links } of turn.searchSourceLinks.values()) {
    for (const link of links) sourceCounts.set(link, (sourceCounts.get(link) ?? 0) + 1);
  }
  const rows = [...turn.searchSourceLinks].sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));
  return Object.fromEntries(
    rows.map(([provider, { returned, links }]) => {
      let exclusivePublicLinks = 0;
      let deliveredPublicLinks = 0;
      let exclusiveDeliveredPublicLinks = 0;
      let fetchedPublicLinks = 0;
      for (const link of links) {
        const exclusive = sourceCounts.get(link) === 1;
        if (exclusive) exclusivePublicLinks++;
        if (!turn.links.has(link)) continue;
        deliveredPublicLinks++;
        if (exclusive) exclusiveDeliveredPublicLinks++;
        if (turn.retrieved.has(link)) fetchedPublicLinks++;
      }
      return [
        provider,
        {
          returnedPublicLinks: returned,
          distinctPublicLinks: links.size,
          repeatedPublicLinks: returned - links.size,
          exclusivePublicLinks,
          sharedPublicLinks: links.size - exclusivePublicLinks,
          deliveredPublicLinks,
          exclusiveDeliveredPublicLinks,
          fetchedPublicLinks,
        },
      ];
    }),
  );
}

export function trackPage(url: string) {
  const turn = currentTurn();
  if (!turn) return;
  turn.stats.pages++;
  if (!publicPage(url)) return;
  const key = fingerprint(new URL(url).href);
  if (turn.urls.has(key)) turn.stats.repeatedUrls++;
  turn.urls.add(key);
}

export function trackLinks(sources: readonly { url: string }[]) {
  const turn = currentTurn();
  if (!turn) return;
  const previous = turn.links.size;
  for (const { url } of sources) {
    if (publicPage(url)) turn.links.add(fingerprint(new URL(url).href));
  }
  if (turn.links.size === previous) turn.stats.searchesWithoutNewLinks++;
}

function deliveryKind(result: WebFetchResult) {
  if ('unresolvedSection' in result && result.unresolvedSection === true) return 'preview';
  if ('sectionKind' in result && result.sectionKind === 'overview') return 'overview';
  if ('sectionKind' in result && result.sectionKind === 'section') return 'section';
  return 'page';
}

function trackSection(turn: Turn, document: string, id: string) {
  const sections = turn.sections.get(document) ?? new Set<string>();
  const key = fingerprint(id);
  if (sections.has(key)) {
    turn.stats.repeatedSections++;
    return;
  }
  if (sections.size) turn.stats.additionalSections++;
  else turn.sections.set(document, sections);
  sections.add(key);
  turn.stats.distinctSections++;
}

export function trackDelivery(result: WebFetchResult | undefined, requestedUrl: string) {
  const turn = currentFetchTurn();
  if (!turn) return;
  if (!result || result.statusCode < 200 || result.statusCode >= 300 || !result.body.content.trim()) {
    turn.deliveries.failed++;
    return;
  }
  turn.stats.deliveredChars += result.body.content.length;
  const kind = deliveryKind(result);
  turn.deliveries[kind]++;
  turn.stats.deliveredCharsByKind[kind] += result.body.content.length;
  if (result.truncated) turn.stats.truncatedByKind[kind]++;
  if (!publicPage(result.url)) return;
  const parsed = new URL(result.url);
  const source = fingerprint(parsed.href);
  const bodyDelivered = kind === 'page' || kind === 'section';
  if (bodyDelivered) turn.retrieved.add(source);
  if (result.url !== requestedUrl || turn.excludedBodies.has(result)) return;
  const target = documentTarget(result.url);
  if (!target) return;
  if (publicHost(parsed.hostname)) {
    if (turn.deliveredUrls.has(source)) turn.stats.repeatedDeliveryUrls++;
    turn.deliveredUrls.add(source);
    if (kind === 'section' && target.id) trackSection(turn, target.key, target.id);
  }
  if (!bodyDelivered || result.truncated) return;
  const body = fingerprint(result.body.content);
  const previous = turn.bodySources.get(body);
  if (!previous) {
    turn.bodySources.set(body, new Set([source]));
    turn.stats.distinctBodies++;
    return;
  }
  turn.stats.repeatedBodyChars += result.body.content.length;
  if (previous.has(source)) turn.stats.sameUrlBodyRepeats++;
  else {
    previous.add(source);
    turn.stats.otherUrlBodyRepeats++;
  }
}

export function trackSource(provider: string, redirected: boolean) {
  const turn = currentTurn();
  if (!turn) return;
  turn.trackRequest(provider, redirected);
  turn.sources.set(provider, (turn.sources.get(provider) ?? 0) + 1);
}

export function trackUsage(provider: string, data: unknown) {
  const turn = currentTurn();
  if (!turn || !data || typeof data !== 'object') return;
  function record(unit: string, amount: unknown) {
    if (turn && typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) {
      turn.usage.set(unit, (turn.usage.get(unit) ?? 0) + amount);
    }
  }
  if (provider === 'Exa' && 'costDollars' in data) {
    const cost = data.costDollars;
    if (cost && typeof cost === 'object' && 'total' in cost) record('exaUsd', cost.total);
  }
  if (provider === 'Firecrawl' && 'data' in data && data.data && typeof data.data === 'object' && 'metadata' in data.data) {
    const meta = data.data.metadata;
    if (meta && typeof meta === 'object' && 'creditsUsed' in meta) record('firecrawlCredits', meta.creditsUsed);
  }
}

export function registerTurns(ctx: Context, debug?: (message: string, fields: unknown) => void) {
  if (typeof ctx.on !== 'function') return;
  const turns = new WeakMap<object, Turn>();
  const finish = (session: object) => {
    const turn = turns.get(session);
    if (!turn) return;
    turns.delete(session);
    turn.active = false;
    turn.documents.clear();
    turn.reading.clear();
    turn.bodySources.clear();
    turn.deliveredUrls.clear();
    turn.sections.clear();
    const sourceLinks = debug === undefined ? undefined : summarizeSourceLinks(turn);
    turn.searchSourceLinks.clear();
    if (turn.stats.fetches + turn.stats.searches === 0) return;
    debug?.('web turn', {
      ...turn.stats,
      publicLinks: turn.links.size,
      fetchedLinks: [...turn.links].filter((key) => turn.retrieved.has(key)).length,
      deliveries: turn.deliveries,
      sources: Object.fromEntries(turn.sources),
      outcomes: Object.fromEntries(turn.outcomes),
      sourceLinks,
      reportedUsage: Object.fromEntries(turn.usage),
    });
  };
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      finish(session);
      turns.set(session, new Turn(event.data.turn));
    } else if (event.type === 'turn/end') {
      const turn = turns.get(session);
      if (turn && endsTurn(turn.number, event.data.turn)) finish(session);
    }
  });
  ctx.on('session/disposed', finish);
  ctx.on('tools/execute', (exec, next) => {
    const session = exec.agent?.session;
    const turn = session && turns.get(session);
    if (!turn || (exec.name !== 'web_search' && exec.name !== 'web_fetch')) return scope.run(undefined, next);
    if (exec.name === 'web_search') {
      turn.stats.searches++;
      return scope.run({ turn }, next);
    }
    turn.stats.fetches++;
    turn.stats.fetchRequests.zero++;
    return scope.run({ turn, fetch: 'zero' }, next);
  });
}
