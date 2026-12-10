import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { joinURL, isHTTPURL } from '../http.ts';
import { webError } from '../errors.ts';
import { nextUsageObservation, recordProviderUsage } from '../quotaStore.ts';
import { decodeHtmlEntities } from '../clean.ts';
import { looksLikeErrorText, parseRepoSlug } from '../technical.ts';
import { githubFetchTarget } from '../host.ts';
import type { GithubFetchTarget } from '../host.ts';
import { clampCount, isProviderAvailable, providerOperation, textResult, USER_AGENT } from './shared.ts';

export const GITHUB_PROVIDER_ID = 'github';

export interface GithubRouterSettings {
  github: { enabled?: boolean; apiKeyEnv?: string; baseURL: string };
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
  breakerCooldownMs?: number;
}

export type GithubKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

export interface GithubDiscussionsQuery {
  readonly owner: string;
  readonly repo: string;
  readonly q: string;
}

const API_HEADERS = { 'x-github-api-version': '2022-11-28' };

const GITHUB_WEB_ORIGIN = 'https://github.com';

const DISCUSSIONS_SITE = /(?:^|\s)site:github\.com\/([a-z0-9-]+)\/([a-z0-9._-]+)(\/discussions)?(?=\s|$)/iu;

const DISCUSSION_MARKER = /\bdiscussions?\b/iu;

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

const TYPE_OPERATOR = /\btype:(commits|users|topics)\b/iu;

const TYPE_OPERATOR_ALL = /\btype:(?:commits|users|topics)\b/giu;

const SEARCH_PATHS: Record<string, string> = {
  issues: '/search/issues',
  repositories: '/search/repositories',
  commits: '/search/commits',
  users: '/search/users',
  topics: '/search/topics',
};

const RELEASE_LIST_LIMIT = 10;

const DISCUSSION_SEARCH_QUERY = `query DiscussionSearch($q: String!, $first: Int!) {
  search(query: $q, type: DISCUSSION, first: $first) {
    nodes {
      __typename
      ... on Discussion {
        title
        url
        updatedAt
        isAnswered
        category { name }
        comments { totalCount }
      }
    }
  }
}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function errorField(error: unknown, key: 'status' | 'retryAfterMs'): unknown {
  if (!isRecord(error)) return undefined;
  const direct = error[key];
  if (direct !== undefined && direct !== null) return direct;
  const cause = error.cause;
  return isRecord(cause) ? cause[key] : undefined;
}

function buildGithubQuery(query: string): { endpoint: string; q: string; wantsPullRequests: boolean } {
  const raw = String(query ?? '');
  const wantsPullRequests = /\b(?:is|type):pr\b/iu.test(raw);
  let endpoint = looksLikeErrorText(raw) || wantsPullRequests || /\bis:issue\b/iu.test(raw) ? 'issues' : 'repositories';
  const typeOperator = TYPE_OPERATOR.exec(raw);
  if (typeOperator !== null) endpoint = typeOperator[1].toLowerCase();
  const q = raw
    .replace(/\bsite:github\.com(\/[^\s]*)?/giu, (_match, path) => (path ? ` repo:${path.replace(/^\/+|\/+$/gu, '')} ` : ' '))
    .replace(/\bafter:(\d{4}(?:-\d{2}-\d{2})?)/giu, 'created:>=$1')
    .replace(/\bbefore:(\d{4}(?:-\d{2}-\d{2})?)/giu, 'created:<=$1')
    .replace(/\blang:\S*/giu, ' ')
    .replace(TYPE_OPERATOR_ALL, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (q.length === 0) throw webError('GitHub search query has no text after operator cleanup', 'WEB_PROVIDER_ERROR');
  return { endpoint, q, wantsPullRequests };
}

export function parseGithubDiscussionsQuery(query: string): GithubDiscussionsQuery | undefined {
  const text = String(query ?? '');
  const match = DISCUSSIONS_SITE.exec(text);
  if (match === null) return undefined;
  if (match[3] === undefined && !DISCUSSION_MARKER.test(text)) return undefined;
  const q = text
    .replace(match[0], ' ')
    .replace(/(?:^|\s)discussions?(?=\s|$)/giu, ' ')
    .replace(/\bafter:(\d{4}(?:-\d{2}-\d{2})?)/giu, 'created:>=$1')
    .replace(/\bbefore:(\d{4}(?:-\d{2}-\d{2})?)/giu, 'created:<=$1')
    .replace(/\blang:\S*/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return { owner: match[1], repo: match[2], q };
}

function htmlText(fragment: unknown): string {
  if (fragment === undefined) return '';
  return decodeHtmlEntities(String(fragment).replace(/<[^>]+>/gu, ' '))
    .replace(/\s+/gu, ' ')
    .trim();
}

function discussionRows(html: string): string[] {
  const listStart = html.search(/<ul\b[^>]*aria-labelledby\s*=\s*["']discussions-list["']/iu);
  if (listStart < 0) throw webError('GitHub discussions page has no discussion list', 'WEB_INVALID_RESPONSE');
  const listEnd = html.indexOf('</ul>', listStart);
  const list = listEnd < 0 ? html.slice(listStart) : html.slice(listStart, listEnd);
  const starts = [...list.matchAll(/<li\b/giu)].map((match) => match.index);
  return starts.map((start, index) => list.slice(start, starts[index + 1] ?? list.length));
}

function discussionRowSource(row: string, maxSnippetChars: number): WebSearchSource | undefined {
  const href = row.match(/href="(\/[^"\s]*\/discussions\/(\d+))"/u)?.[1];
  if (href === undefined) return undefined;
  const hrefAt = row.indexOf(`href="${href}"`);
  const anchorEnd = row.indexOf('</a>', hrefAt);
  if (anchorEnd < 0) return undefined;
  const title = htmlText(row.slice(row.indexOf('>', hrefAt) + 1, anchorEnd));
  const url = `${GITHUB_WEB_ORIGIN}${href}`;
  const comments = Number(row.match(/aria-label="(\d+)\s+comments?:/u)?.[1] ?? 0);
  const category = htmlText(row.match(/aria-label="([^"]+)\s+\(category\)"/u)?.[1]);
  const answered = /·\s*Answered\s*</u.test(row);
  const asked = row.match(/<relative-time[^>]*\bdatetime="([^"]+)"/u)?.[1];
  const publishedAt = asked !== undefined && ISO_TIMESTAMP.test(asked) ? asked : undefined;
  const parts = [`${comments} 条评论`];
  if (category.length > 0) parts.push(category);
  if (answered) parts.push('已解决');
  if (asked !== undefined) parts.push(`提问于 ${asked}`);
  return {
    url,
    ...(title.length > 0 ? { title } : {}),
    snippet: parts.join(' · ').slice(0, maxSnippetChars),
    ...(publishedAt === undefined ? {} : { publishedAt }),
  };
}

export function mapGithubDiscussionsPage(html: unknown, maxSnippetChars = 4_000): WebSearchResult {
  const seen = new Set<string>();
  const sources: WebSearchSource[] = [];
  for (const row of discussionRows(String(html))) {
    const source = discussionRowSource(row, maxSnippetChars);
    if (source === undefined || seen.has(source.url)) continue;
    seen.add(source.url);
    sources.push(source);
  }
  return { sources, truncated: false };
}

export function mapGithubDiscussionSearch(data: unknown, maxSnippetChars = 4_000): WebSearchResult {
  const root = isRecord(data) ? data : {};
  const payload = isRecord(root.data) ? root.data : {};
  const search = isRecord(payload.search) ? payload.search : {};
  const nodes = search.nodes;
  if (!Array.isArray(nodes)) throw webError('response.data.search.nodes is not an array', 'WEB_INVALID_RESPONSE');
  const sources: WebSearchSource[] = [];
  for (const node of nodes) {
    if (!isRecord(node) || node.__typename !== 'Discussion') continue;
    const url = typeof node.url === 'string' ? node.url.trim() : '';
    if (!isHTTPURL(url)) continue;
    const title = typeof node.title === 'string' ? node.title.trim() : '';
    const commentsField = isRecord(node.comments) ? node.comments : {};
    const comments = Number.isFinite(commentsField.totalCount) ? commentsField.totalCount : 0;
    const categoryField = isRecord(node.category) ? node.category : {};
    const category = typeof categoryField.name === 'string' ? categoryField.name.trim() : '';
    const updatedAt = typeof node.updatedAt === 'string' && ISO_TIMESTAMP.test(node.updatedAt) ? node.updatedAt : undefined;
    const parts = [`${comments} 条评论`];
    if (category.length > 0) parts.push(category);
    if (node.isAnswered === true) parts.push('已解决');
    if (updatedAt !== undefined) parts.push(`最后活动 ${updatedAt}`);
    sources.push({
      url,
      ...(title.length > 0 ? { title } : {}),
      snippet: parts.join(' · ').slice(0, maxSnippetChars),
      ...(updatedAt === undefined ? {} : { publishedAt: updatedAt }),
    });
  }
  return { sources, truncated: false };
}

function githubSource(url: string, title: string, snippet: string, publishedAt: string): WebSearchSource {
  return {
    url,
    ...(title.length > 0 ? { title } : {}),
    ...(snippet.length > 0 ? { snippet } : {}),
    ...(publishedAt.length > 0 ? { publishedAt } : {}),
  };
}

function githubItems(data: unknown, itemSource: (item: Record<string, unknown>) => WebSearchSource | undefined): WebSearchResult {
  if (!isRecord(data) || !Array.isArray(data.items)) {
    throw webError('response.items is not an array', 'WEB_INVALID_RESPONSE');
  }
  const sources: WebSearchSource[] = [];
  for (const item of data.items) {
    if (!isRecord(item)) continue;
    const source = itemSource(item);
    if (source !== undefined) sources.push(source);
  }
  return { sources, truncated: false };
}

function repoSource(item: unknown, maxSnippetChars: number): WebSearchSource | undefined {
  if (!isRecord(item)) return undefined;
  const url = typeof item.html_url === 'string' ? item.html_url.trim() : '';
  if (!isHTTPURL(url)) return undefined;
  const title = typeof item.full_name === 'string' ? item.full_name.trim() : '';
  const parts = [];
  if (typeof item.description === 'string' && item.description.trim().length > 0) parts.push(item.description.trim());
  const stats = [];
  if (Number.isFinite(item.stargazers_count)) stats.push(`★ ${item.stargazers_count}`);
  if (typeof item.language === 'string' && item.language.length > 0) stats.push(item.language);
  if (Array.isArray(item.topics) && item.topics.length > 0) stats.push(item.topics.join(', '));
  if (stats.length > 0) parts.push(stats.join(' · '));
  const snippet = parts.join('\n').slice(0, maxSnippetChars);
  const publishedAt = typeof item.pushed_at === 'string' ? item.pushed_at : '';
  return githubSource(url, title, snippet, publishedAt);
}

export function mapGithubRepoSearch(data: unknown, maxSnippetChars = 4_000): WebSearchResult {
  return githubItems(data, (item) => repoSource(item, maxSnippetChars));
}

export function mapGithubRepo(data: unknown, maxSnippetChars = 4_000): WebSearchResult {
  const source = repoSource(data, maxSnippetChars);
  if (source === undefined) throw webError('response is not a GitHub repository', 'WEB_INVALID_RESPONSE');
  return { sources: [source], truncated: false };
}

export function mapGithubIssueSearch(data: unknown, maxSnippetChars = 4_000, includePullRequests = false): WebSearchResult {
  return githubItems(data, (item) => {
    if (!includePullRequests && item.pull_request !== undefined) return undefined;
    const url = typeof item.html_url === 'string' ? item.html_url.trim() : '';
    if (!isHTTPURL(url)) return undefined;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const body = typeof item.body === 'string' ? item.body.trim() : '';
    const state = typeof item.state === 'string' ? item.state : 'unknown';
    const comments = Number.isFinite(item.comments) ? item.comments : 0;
    const meta = `[${state} · ${comments} 条评论]`;
    const snippet = `${body}\n\n${meta}`.slice(0, maxSnippetChars);
    const publishedAt = typeof item.created_at === 'string' ? item.created_at : '';
    return githubSource(url, title, snippet, publishedAt);
  });
}

function mapGithubCommitSearch(data: unknown, maxSnippetChars = 4_000): WebSearchResult {
  return githubItems(data, (item) => {
    const url = typeof item.html_url === 'string' ? item.html_url.trim() : '';
    if (!isHTTPURL(url)) return undefined;
    const commit = isRecord(item.commit) ? item.commit : {};
    const message = typeof commit.message === 'string' ? commit.message.trim() : '';
    const [headline = '', ...rest] = message.split('\n');
    const title = headline.trim();
    const body = rest.join('\n').trim();
    const repositoryField = isRecord(item.repository) ? item.repository : {};
    const repository = typeof repositoryField.full_name === 'string' ? repositoryField.full_name.trim() : '';
    const sha = typeof item.sha === 'string' ? item.sha.trim().slice(0, 12) : '';
    const meta = [repository, sha].filter((part) => part.length > 0).join(' · ');
    const snippet = [body, meta]
      .filter((part) => part.length > 0)
      .join('\n')
      .slice(0, maxSnippetChars);
    const author = isRecord(commit.author) ? commit.author : {};
    const publishedAt = typeof author.date === 'string' ? author.date : '';
    return githubSource(url, title, snippet, publishedAt);
  });
}

function mapGithubUserSearch(data: unknown, maxSnippetChars = 4_000): WebSearchResult {
  return githubItems(data, (item) => {
    const url = typeof item.html_url === 'string' ? item.html_url.trim() : '';
    if (!isHTTPURL(url)) return undefined;
    const title = typeof item.login === 'string' ? item.login.trim() : '';
    const accountType = typeof item.type === 'string' ? item.type.trim() : '';
    const snippet = accountType.length > 0 ? `类型 ${accountType}`.slice(0, maxSnippetChars) : '';
    return githubSource(url, title, snippet, '');
  });
}

function mapGithubTopicSearch(data: unknown, maxSnippetChars = 4_000): WebSearchResult {
  return githubItems(data, (item) => {
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name.length === 0) return undefined;
    const description =
      [item.description, item.short_description]
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .find((value) => value.length > 0) ?? '';
    const parts: string[] = [];
    if (item.curated === true) parts.push('精选');
    if (description.length > 0) parts.push(description);
    const snippet = parts.join(' · ').slice(0, maxSnippetChars);
    return githubSource(`https://github.com/topics/${encodeURIComponent(name)}`, name, snippet, '');
  });
}

type GithubSearchMapper = (data: unknown, maxSnippetChars: number, includePullRequests?: boolean) => WebSearchResult;

const SEARCH_MAPPERS: Record<string, GithubSearchMapper> = {
  issues: mapGithubIssueSearch,
  repositories: mapGithubRepoSearch,
  commits: mapGithubCommitSearch,
  users: mapGithubUserSearch,
  topics: mapGithubTopicSearch,
};

function releaseEntry(release: unknown): string | undefined {
  if (!isRecord(release)) return undefined;
  const tag = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  if (tag.length === 0) return undefined;
  const name = typeof release.name === 'string' ? release.name.trim() : '';
  const published = typeof release.published_at === 'string' && release.published_at.length > 0 ? release.published_at : '';
  const created = typeof release.created_at === 'string' ? release.created_at : '';
  const date = published.length > 0 ? published : created;
  const flags = [release.draft === true ? '草稿' : '', release.prerelease === true ? '预发布' : ''].filter((flag) => flag.length > 0);
  const meta = [date, ...flags].filter((part) => part.length > 0).join(' · ');
  const heading = `## ${tag}${name.length > 0 && name !== tag ? ` ${name}` : ''}${meta.length > 0 ? ` — ${meta}` : ''}`;
  const body = typeof release.body === 'string' ? release.body.trim() : '';
  return body.length === 0 ? heading : `${heading}\n\n${body}`;
}

function releaseText(owner: string, repo: string, data: unknown): string {
  const header = `# ${owner}/${repo}`;
  if (Array.isArray(data)) {
    const entries = data
      .slice(0, RELEASE_LIST_LIMIT)
      .map((release) => releaseEntry(release))
      .filter((entry) => entry !== undefined);
    if (entries.length === 0) return `${header} releases\n\n该仓库没有发布。`;
    return `${header} releases\n\n${entries.join('\n\n')}`;
  }
  const entry = releaseEntry(data);
  if (entry === undefined) throw webError('response is not a GitHub release', 'WEB_INVALID_RESPONSE');
  return `${header} ${entry.replace(/^## /u, '')}`;
}

type ReleaseFetchTarget = Extract<GithubFetchTarget, { readonly kind: 'releases' | 'release-latest' | 'release-tag' }>;

function releasePath(target: ReleaseFetchTarget): string {
  const base = `/repos/${target.owner}/${target.repo}/releases`;
  if (target.kind === 'releases') return base;
  if (target.kind === 'release-latest') return `${base}/latest`;
  return `${base}/tags/${encodeURIComponent(target.tag)}`;
}

function withoutAuthorization(headers: Record<string, string>): Record<string, string> {
  if (!('authorization' in headers)) return headers;
  const copy = { ...headers };
  delete copy.authorization;
  return copy;
}

function recordGithubRateLimit(response: Response, observed: number): void {
  const remaining = Number(response?.headers?.get?.('x-ratelimit-remaining'));
  if (!Number.isFinite(remaining)) return;
  recordProviderUsage('github', { remaining }, observed, Date.now());
}

export class GithubProvider {
  declare settings: () => GithubRouterSettings;
  declare resolveKey: GithubKeyResolver;
  declare cooldownUntil: number;

  constructor({ settings, resolveKey }: { settings: () => GithubRouterSettings; resolveKey: GithubKeyResolver }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
    this.cooldownUntil = 0;
  }

  get id() {
    return GITHUB_PROVIDER_ID;
  }

  get title() {
    return 'GitHub';
  }

  get probeUrl() {
    return 'https://github.com/octocat/Hello-World';
  }

  get description() {
    return {
      en: 'GitHub search for repositories, issues, commits, users, topics and discussions (GraphQL with a token, public list page without one), plus structured issue, README and release fetch.',
      zh: 'GitHub 搜索：仓库、issue、commit、用户、topic 与 discussions（有 Token 走 GraphQL，匿名抓公开列表页），以及 issue、README 与 release 结构化抓取。',
    };
  }

  available(): boolean {
    if (Date.now() < this.cooldownUntil) return false;
    return isProviderAvailable(this.settings().github);
  }

  async ready(): Promise<boolean> {
    return true;
  }

  async apiKey(config: GithubRouterSettings['github']): Promise<string | undefined> {
    return typeof this.resolveKey === 'function' ? this.resolveKey(config.apiKeyEnv) : undefined;
  }

  rateLimitError(error: unknown): unknown {
    const status = errorField(error, 'status');
    if (status === 403 || status === 429) {
      const retryAfterMs = errorField(error, 'retryAfterMs');
      if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
        const settings = this.settings();
        this.cooldownUntil = Date.now() + Math.min(retryAfterMs, settings.breakerCooldownMs ?? 300_000);
      }
      return webError('GitHub rate limited', 'WEB_RATE_LIMITED', { cause: error });
    }
    return error;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.github;
    const token = await this.apiKey(config);
    const auth: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
    const headers = { accept: 'application/vnd.github+json', ...API_HEADERS, ...auth };
    const observed = nextUsageObservation();
    const discussions = parseGithubDiscussionsQuery(request.query);
    if (discussions !== undefined) {
      try {
        return token === undefined
          ? await this.searchDiscussionsPage(discussions, request, settings, signal)
          : await this.searchDiscussionsGraphQL(discussions, request, settings, signal, token);
      } catch (error) {
        throw this.rateLimitError(error);
      }
    }
    const exact = parseRepoSlug(request.query);
    if (exact !== undefined) {
      const directUrl = new URL(joinURL(config.baseURL, `/repos/${exact.owner}/${exact.repo}`));
      try {
        return await providerOperation({
          settings,
          provider: 'GitHub',
          operation: 'search',
          url: directUrl.toString(),
          request: { method: 'GET', headers, signal, redirect: 'follow' },
          observe: (response) => recordGithubRateLimit(response, observed),
          map: (data) => mapGithubRepo(data, settings.maxSnippetChars),
        });
      } catch (error) {
        const status = errorField(error, 'status');
        if (status !== 404) throw this.rateLimitError(error);
      }
    }
    const { endpoint, q, wantsPullRequests } = buildGithubQuery(request.query);
    const url = new URL(joinURL(config.baseURL, SEARCH_PATHS[endpoint]));
    url.searchParams.set('q', q);
    url.searchParams.set('per_page', String(clampCount(request.maxResults, 10, 100)));
    const searchHeaders = endpoint === 'users' ? withoutAuthorization(headers) : headers;
    try {
      return await providerOperation({
        settings,
        provider: 'GitHub',
        operation: 'search',
        url: url.toString(),
        request: { method: 'GET', headers: searchHeaders, signal },
        observe: (response) => recordGithubRateLimit(response, observed),
        map: (data) => SEARCH_MAPPERS[endpoint](data, settings.maxSnippetChars, wantsPullRequests),
      });
    } catch (error) {
      throw this.rateLimitError(error);
    }
  }

  async searchDiscussionsPage(
    target: GithubDiscussionsQuery,
    request: WebSearchRequest,
    settings: GithubRouterSettings,
    signal: AbortSignal | undefined,
  ): Promise<WebSearchResult> {
    const url = new URL(`${GITHUB_WEB_ORIGIN}/${target.owner}/${target.repo}/discussions`);
    if (target.q.length > 0) url.searchParams.set('discussions_q', target.q);
    return providerOperation({
      settings,
      provider: 'GitHub',
      operation: 'search',
      text: true,
      url: url.toString(),
      request: {
        method: 'GET',
        redirect: 'follow',
        headers: { 'user-agent': USER_AGENT, accept: 'text/html', 'accept-language': 'en-US,en;q=0.9' },
        signal,
      },
      map: (html) => {
        const result = mapGithubDiscussionsPage(html, settings.maxSnippetChars);
        return { ...result, sources: result.sources.slice(0, clampCount(request.maxResults, 10, 50)) };
      },
    });
  }

  async searchDiscussionsGraphQL(
    target: GithubDiscussionsQuery,
    request: WebSearchRequest,
    settings: GithubRouterSettings,
    signal: AbortSignal | undefined,
    token: string,
  ): Promise<WebSearchResult> {
    const observed = nextUsageObservation();
    const url = new URL(joinURL(settings.github.baseURL, '/graphql'));
    const first = clampCount(request.maxResults, 10, 100);
    const q = [`repo:${target.owner}/${target.repo}`, target.q]
      .filter((part) => part.length > 0)
      .join(' ')
      .slice(0, 250);
    return providerOperation({
      settings,
      provider: 'GitHub',
      operation: 'search',
      url: url.toString(),
      request: {
        method: 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          ...API_HEADERS,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: { query: DISCUSSION_SEARCH_QUERY, variables: { q, first } },
        signal,
      },
      observe: (response) => recordGithubRateLimit(response, observed),
      map: (data) => mapGithubDiscussionSearch(data, settings.maxSnippetChars),
    });
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.github;
    const target = githubFetchTarget(request.url);
    if (target === undefined) {
      throw webError('GitHub fetch supports issue, pull request, release and repository pages only', 'WEB_INVALID_URL');
    }
    const token = await this.apiKey(config);
    const auth: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
    const observed = nextUsageObservation();
    try {
      if (target.kind === 'readme') {
        const url = joinURL(config.baseURL, `/repos/${target.owner}/${target.repo}/readme`);
        return await providerOperation({
          settings,
          provider: 'GitHub',
          operation: 'fetch',
          isFetch: true,
          text: true,
          url,
          request: { method: 'GET', headers: { accept: 'application/vnd.github.raw', ...API_HEADERS, ...auth }, signal },
          observe: (response) => recordGithubRateLimit(response, observed),
          map: (body) => {
            const text = typeof body === 'string' ? body : '';
            if (text.trim().length === 0) throw webError('GitHub README is empty', 'WEB_INVALID_RESPONSE');
            return textResult(request.url, `# ${target.owner}/${target.repo}\n\n${text}`, settings.maxFetchChars);
          },
        });
      }
      if (target.kind === 'releases' || target.kind === 'release-latest' || target.kind === 'release-tag') {
        const url = new URL(joinURL(config.baseURL, releasePath(target)));
        if (target.kind === 'releases') url.searchParams.set('per_page', String(RELEASE_LIST_LIMIT));
        return await providerOperation({
          settings,
          provider: 'GitHub',
          operation: 'fetch',
          isFetch: true,
          url: url.toString(),
          request: { method: 'GET', headers: { accept: 'application/vnd.github+json', ...API_HEADERS, ...auth }, signal },
          observe: (response) => recordGithubRateLimit(response, observed),
          map: (data) => textResult(request.url, releaseText(target.owner, target.repo, data), settings.maxFetchChars),
        });
      }
      const number = target.kind === 'issue' || target.kind === 'pull' ? target.number : undefined;
      const url = joinURL(config.baseURL, `/repos/${target.owner}/${target.repo}/issues/${number}`);
      return await providerOperation({
        settings,
        provider: 'GitHub',
        operation: 'fetch',
        isFetch: true,
        url,
        request: { method: 'GET', headers: { accept: 'application/vnd.github+json', ...API_HEADERS, ...auth }, signal },
        observe: (response) => recordGithubRateLimit(response, observed),
        map: (data) => {
          const record = isRecord(data) ? data : {};
          const user = isRecord(record.user) ? record.user : {};
          const title = typeof record.title === 'string' ? record.title : '';
          const state = typeof record.state === 'string' ? record.state : 'unknown';
          const login = typeof user.login === 'string' ? user.login : 'unknown';
          const comments = Number.isFinite(record.comments) ? record.comments : 0;
          const body = typeof record.body === 'string' ? record.body : '';
          return textResult(request.url, `# ${title}\n\n> ${state} · ${login} · ${comments} 条评论\n\n${body}`, settings.maxFetchChars);
        },
      });
    } catch (error) {
      throw this.rateLimitError(error);
    }
  }
}
