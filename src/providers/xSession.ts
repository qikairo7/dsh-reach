import { attribute, content, documentOf, elements, jsonScripts, type HtmlPage } from './staticHtml.ts';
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

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function records(page: HtmlPage) {
  const streams = jsonScripts(page, 'data-graphql-request-stream');
  const result: unknown[] = [];
  for (const stream of streams) {
    try {
      for (const packet of items(JSON.parse(stream))) result.push(field(packet, 'result', 'value', 'data'));
    } catch {
      throw webError('Unreadable X page data.', 'WEB_INVALID_RESPONSE');
    }
  }
  return result;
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
  let found = false;
  for (const packet of data) {
    const instructions = field(packet, 'search_by_raw_query', 'search_timeline', 'timeline', 'instructions');
    if (!Array.isArray(instructions)) continue;
    found = true;
    for (const instruction of items(instructions)) {
      for (const entry of items(field(instruction, 'entries'))) {
        const post = field(entry, 'content', 'itemContent', 'tweet_results', 'result');
        const id = text(field(post, 'rest_id'));
        const author = text(field(post, 'core', 'user_results', 'result', 'core', 'screen_name'));
        if (!/^[1-9]\d{0,19}$/u.test(id) || !/^[a-z0-9_]{1,15}$/iu.test(author)) continue;
        const date = field(post, 'details', 'created_at_ms');
        const publishedAt =
          typeof date === 'number' && Number.isFinite(new Date(date).getTime()) ? new Date(date).toISOString() : undefined;
        sources.set(id, {
          url: origin + '/' + author + '/status/' + id,
          title: '@' + author,
          snippet: postBody(post),
          ...(publishedAt ? { publishedAt } : {}),
        });
      }
    }
  }
  if (found) return { sources: [...sources.values()].slice(0, limit), truncated: sources.size > limit };
}

async function loadPage(url: string, cookie: string | undefined, signal: AbortSignal) {
  const headers = { cookie: sessionCookies(cookie), 'user-agent': USER_AGENT };
  if (new URL(url).origin !== origin) throw webError('Invalid X target.', 'WEB_BLOCKED_URL');
  const { data } = await requestJSON<string>(url, {
    provider: 'x',
    operation: 'session',
    headers,
    parse: 'text',
    networkMode: 'direct',
    redirect: 'error',
    signal,
    maxBytes: 5_000_000,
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

export async function searchSession(query: string, limit: number, cookie: string | undefined, signal: AbortSignal) {
  const url = origin + '/search?' + new URLSearchParams({ q: query, src: 'typed_query', f: 'live' });
  const page = await loadPage(url, cookie, signal);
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

export async function readSession(path: string, id: string, cookie: string | undefined, signal: AbortSignal) {
  const page = await loadPage(origin + path, cookie, signal);
  const direct = /\/article\//iu.test(path);
  let postText = '';
  let needsArticle = direct;
  const nodeId = Buffer.from('Tweet:' + id).toString('base64');
  for (const packet of records(page)) {
    const post = field(packet, 'tweet_result_by_rest_id', 'result');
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
