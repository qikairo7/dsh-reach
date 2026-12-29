import { existsSync } from 'node:fs';
import type { Page } from 'playwright-core';
import type { WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { requestJSON } from '../http.ts';
import { USER_AGENT } from './shared.ts';
import { isSeamError, webError } from '../errors.ts';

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

async function records(page: Page) {
  const streams = await page.locator('script[type="application/json"][data-graphql-request-stream]').allTextContents();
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

async function withPage<T>(url: string, cookie: string | undefined, signal: AbortSignal, read: (page: Page) => Promise<T>) {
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
  const { chromium } = await import('playwright-core');
  if (signal.aborted) throw webError('X request aborted', 'WEB_ABORTED');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value &&
      /^(?:systemroot|windir|path|home|userprofile|localappdata|appdata|temp|tmp|tmpdir|lang|systemdrive|programfiles(?:\(x86\))?)$/iu.test(
        key,
      )
    )
      env[key] = value;
  }
  const browser = await chromium
    .launch({
      headless: true,
      chromiumSandbox: true,
      env,
      timeout: 12000,
      ...(existsSync(chromium.executablePath())
        ? { channel: 'chromium' }
        : { channel: process.platform === 'win32' ? 'msedge' : 'chrome' }),
    })
    .catch(() => {
      throw webError('X session requires a local sandboxed Chromium browser.', 'WEB_PROVIDER_ERROR');
    });
  const close = () => browser.close().catch(() => undefined);
  const abort = () => {
    void close();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, javaScriptEnabled: false, offline: true });
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(data, { waitUntil: 'domcontentloaded' });
    return await read(page);
  } catch (error) {
    if (isSeamError(error)) throw error;
    if (signal.aborted)
      throw webError('X session request interrupted', signal.reason?.name === 'TimeoutError' ? 'WEB_FETCH_TIMEOUT' : 'WEB_ABORTED');
    throw webError('X session returned no readable content. Check login and access.', 'WEB_PROVIDER_ERROR');
  } finally {
    signal.removeEventListener('abort', abort);
    await close();
  }
}

export function searchSession(query: string, limit: number, cookie: string | undefined, signal: AbortSignal) {
  const url = origin + '/search?' + new URLSearchParams({ q: query, src: 'typed_query', f: 'live' });
  return withPage(url, cookie, signal, async (page) => {
    const result = timelineSources(await records(page), limit);
    if (result) return result;
    const rows = page.locator('article[data-testid="tweet"]');
    if (!(await rows.count()) && !(await page.locator('[data-testid="emptyState"]').count()))
      throw webError('Missing X search results.', 'WEB_INVALID_RESPONSE');
    const sources = new Map<string, WebSearchSource>();
    for (const row of await rows.all()) {
      const link = row.locator('a[href*="/status/"]:has(time)').first();
      if (!(await link.count())) continue;
      const status = statusLink.exec((await link.getAttribute('href')) ?? '');
      if (!status) continue;
      const text = await row.locator('[data-testid="tweetText"]').first().allInnerTexts();
      const publishedAt = await link.locator('time').first().getAttribute('datetime');
      const url = origin + status[0];
      sources.set(status[2], { url, title: '@' + status[1], snippet: text.join(' '), ...(publishedAt ? { publishedAt } : {}) });
      if (sources.size >= limit) break;
    }
    return { sources: [...sources.values()], truncated: (await rows.count()) > sources.size };
  });
}

export function readSession(path: string, id: string, cookie: string | undefined, signal: AbortSignal) {
  return withPage(origin + path, cookie, signal, async (page) => {
    const direct = /\/article\//iu.test(path);
    let postText = '';
    let needsArticle = direct;
    const nodeId = Buffer.from('Tweet:' + id).toString('base64');
    for (const packet of await records(page)) {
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
    const main = page
      .locator('article[data-testid="tweet"]')
      .filter({ has: page.locator('a[href$="/status/' + id + '"]:has(time)') })
      .first();
    const article = main.locator('[data-testid="twitterArticleRichTextView"]').first();
    if (await article.count()) return article.innerText();
    const body = main.locator('[data-testid="tweetText"]').first();
    if (!(await body.count())) throw webError('No matching X post.', 'WEB_INVALID_RESPONSE');
    return body.innerText();
  });
}
