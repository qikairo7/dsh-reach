import { attribute, content, documentOf, elements, type HtmlPage } from './staticHtml.ts';
import type { WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { requestJSON } from '../http.ts';
import { USER_AGENT } from './shared.ts';
import { webError } from '../errors.ts';

const origin = 'https://x.com';
const statusLink = /^\/([a-z0-9_]{1,15})\/status\/(\d{1,20})$/iu;
function sessionCookies(value?: string) {
  const cookies = new Map<string, string>();
  for (const item of value?.split(';') ?? []) {
    const match = /^(auth_token|ct0)=([a-z0-9._~%-]{1,1024})$/iu.exec(item.trim());
    if (match && !cookies.has(match[1])) cookies.set(match[1], match[2]);
  }
  if (!cookies.has('auth_token'))
    throw webError('Set DSH_REACH_X_COOKIE with auth_token for X session access.', 'WEB_PROVIDER_CREDENTIAL_MISSING');
  return Array.from(cookies, ([name, value]) => name + '=' + value).join('; ');
}

function field(item: unknown, ...keys: string[]): unknown {
  let value = item;
  for (const key of keys) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return;
    value = Reflect.get(value, key);
  }
  return value;
}

function pick(item: unknown, ...keys: string[]): unknown {
  if (typeof item !== 'object' || item === null) return undefined;
  for (const key of keys) if (Object.hasOwn(item, key) && Reflect.get(item, key) !== undefined) return Reflect.get(item, key);
  return undefined;
}

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function records(page: HtmlPage) {
  const result: unknown[] = [];
  for (const script of elements(page, 'script')) {
    if (attribute(script, 'data-graphql-request-stream') === undefined) continue;
    const raw = script.childNodes.map((node) => ('value' in node ? node.value : '')).join('');
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    for (const packet of Array.isArray(parsed) ? parsed : [parsed]) {
      const res = pick(packet, 'result');
      const resValue = pick(res, 'value');
      const value = pick(resValue, 'data') ?? pick(res, 'data') ?? resValue ?? res ?? packet;
      if (value && typeof value === 'object') result.push(value);
    }
  }
  return result;
}

function findTweetPosts(root: unknown): unknown[] {
  const found: unknown[] = [];
  const seen = new Set<string>();
  let visited = 0;
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 14 || visited > 50_000) return;
    visited += 1;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    const byRest = pick(record, 'tweet_result_by_rest_id');
    const nested = pick(record, 'tweet_results');
    const wrapper =
      byRest && typeof byRest === 'object'
        ? (byRest as Record<string, unknown>)
        : nested && typeof nested === 'object'
          ? (nested as Record<string, unknown>)
          : undefined;
    const post =
      wrapper && pick(wrapper, 'result') !== undefined
        ? (pick(wrapper, 'result') as Record<string, unknown>)
        : record.__typename === 'Tweet' && (record.rest_id !== undefined || record.id !== undefined)
          ? record
          : undefined;
    if (post && typeof post === 'object') {
      const id = text((post as Record<string, unknown>).rest_id) || text((post as Record<string, unknown>).id);
      if (id && !seen.has(id)) {
        seen.add(id);
        found.push(post);
        return;
      }
    }
    for (const value2 of Object.values(record)) visit(value2, depth + 1);
  };
  visit(root, 0);
  return found;
}

function postAuthor(post: unknown): string {
  return (
    text(field(post, 'core', 'user_results', 'result', 'core', 'screen_name')) ||
    text(field(post, 'core', 'user_results', 'result', 'legacy', 'screen_name'))
  );
}

function articleBody(post: unknown) {
  const article = field(post, 'article', 'article_results', 'result');
  if (!article) return;
  const body =
    text(field(article, 'plain_text')) ||
    items(field(article, 'content_state', 'blocks'))
      .map((block) => text(field(block, 'text')))
      .filter(Boolean)
      .join('\n\n');
  if (!body) return '';
  return [text(field(article, 'title')), body].filter(Boolean).join('\n\n');
}

function postBody(post: unknown) {
  return (
    text(field(post, 'note_tweet', 'note_tweet_results', 'result', 'text')) ||
    text(field(post, 'details', 'full_text')) ||
    text(field(post, 'legacy', 'full_text'))
  );
}

function timelineSources(data: unknown[], limit: number) {
  const sources = new Map<string, WebSearchSource>();
  let hasTimeline = false;
  for (const packet of data) {
    const instructions = field(packet, 'search_by_raw_query', 'search_timeline', 'timeline', 'instructions');
    if (!Array.isArray(instructions)) continue;
    hasTimeline = true;
    const entries = instructions.flatMap((instruction) =>
      items(field(instruction, 'entries')).flatMap((entry) => [
        field(entry, 'content', 'itemContent', 'tweet_results', 'result'),
        ...items(field(entry, 'content', 'items')).map((item) => field(item, 'item', 'itemContent', 'tweet_results', 'result')),
      ]),
    );
    for (const post of entries) {
      if (!post || typeof post !== 'object') continue;
      const id = text(field(post, 'rest_id')) || text(field(post, 'id'));
      const author = postAuthor(post);
      if (!/^[1-9]\d{0,19}$/u.test(id) || !/^[a-z0-9_]{1,15}$/iu.test(author)) continue;
      const date = field(post, 'details', 'created_at_ms');
      const publishedAt = typeof date === 'number' && Number.isFinite(new Date(date).getTime()) ? new Date(date).toISOString() : undefined;
      sources.set(id, {
        url: origin + '/' + author + '/status/' + id,
        title: '@' + author,
        snippet: postBody(post),
        ...(publishedAt ? { publishedAt } : {}),
      });
    }
  }
  if (!hasTimeline || sources.size === 0) return undefined;
  return { sources: [...sources.values()].slice(0, limit), truncated: sources.size > limit };
}

async function loadPage(url: string, cookie: string | undefined, signal: AbortSignal, proxyRequest?: typeof import('node:https').request) {
  const headers = { cookie: sessionCookies(cookie), 'user-agent': USER_AGENT };
  if (new URL(url).origin !== origin) throw webError('Invalid X target.', 'WEB_BLOCKED_URL');
  const { data } = await requestJSON<string>(url, {
    provider: 'x',
    operation: 'session',
    headers,
    parse: 'text',
    networkMode: proxyRequest === undefined ? 'direct' : 'auto',
    redirect: 'error',
    signal,
    maxBytes: 5_000_000,
    ...(proxyRequest === undefined ? {} : { request: proxyRequest }),
  }).catch(() => {
    throw webError('Unable to read the X page. Check login and access.', signal.aborted ? 'WEB_ABORTED' : 'WEB_PROVIDER_ERROR');
  });
  if (!data) throw webError('Empty X page.', 'WEB_INVALID_RESPONSE');
  signal.throwIfAborted();
  return documentOf(data);
}

function visiblePosts(page: HtmlPage) {
  const posts = [];
  for (const row of elements(page, 'article')) {
    if (attribute(row, 'data-testid') !== 'tweet') continue;
    const parts = elements(row);
    const link = parts.find((item) => item.tagName === 'a' && elements(item, 'time').length > 0);
    if (!link) continue;
    const match = statusLink.exec(attribute(link, 'href') ?? '');
    if (!match) continue;
    const time = elements(link, 'time')[0];
    const body =
      parts.find((item) => attribute(item, 'data-testid') === 'twitterArticleRichTextView') ??
      parts.find((item) => attribute(item, 'data-testid') === 'tweetText');
    posts.push({
      id: match[2],
      title: '@' + match[1],
      url: origin + match[0],
      snippet: body ? content(body) : '',
      publishedAt: time ? attribute(time, 'datetime') : undefined,
    });
  }
  return posts;
}

export async function searchSession(
  query: string,
  limit: number,
  cookie: string | undefined,
  signal: AbortSignal,
  proxyRequest?: typeof import('node:https').request,
) {
  const url = origin + '/search?' + new URLSearchParams({ q: query, src: 'typed_query', f: 'live' });
  const page = await loadPage(url, cookie, signal, proxyRequest);
  const result = timelineSources(records(page), limit);
  if (result) return result;
  const posts = visiblePosts(page);
  if (!posts.length && !elements(page).some((item) => attribute(item, 'data-testid') === 'emptyState'))
    throw webError('Missing X search results.', 'WEB_INVALID_RESPONSE');
  const sources = new Map<string, WebSearchSource>();
  for (const { id, title, url, snippet, publishedAt } of posts) {
    sources.set(id, { title, url, snippet, ...(publishedAt ? { publishedAt } : {}) });
    if (sources.size >= limit) break;
  }
  return { sources: [...sources.values()], truncated: posts.length > sources.size };
}

export async function readSession(
  path: string,
  id: string,
  cookie: string | undefined,
  signal: AbortSignal,
  proxyRequest?: typeof import('node:https').request,
) {
  const page = await loadPage(origin + path, cookie, signal, proxyRequest);
  const direct = /\/article\//iu.test(path);
  let postText = '';
  let needsArticle = direct;
  const nodeId = Buffer.from('Tweet:' + id).toString('base64');
  const candidates = records(page).flatMap((packet) => findTweetPosts(packet));
  for (const post of candidates) {
    const restId = field(post, 'rest_id');
    if (restId === undefined ? field(post, 'id') !== nodeId : restId !== id) continue;
    const body = articleBody(post);
    if (body) return body;
    if (body === '') needsArticle = true;
    postText ||= postBody(post);
  }
  if (needsArticle) throw webError('No matching X article.', 'WEB_INVALID_RESPONSE');
  if (postText) return postText;
  const body = visiblePosts(page).find((post) => post.id === id)?.snippet;
  if (!body) throw webError('No matching X post.', 'WEB_INVALID_RESPONSE');
  return body;
}
