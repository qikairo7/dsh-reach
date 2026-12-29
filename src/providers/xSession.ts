import { existsSync } from 'node:fs';
import type { Page, Route } from 'playwright-core';
import type { WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { requestJSON } from '../http.ts';
import { webError } from '../errors.ts';

const origin = 'https://x.com';
const statusLink = /^\/([a-z0-9_]{1,15})\/status\/(\d{1,20})$/iu;
const timeline = /^\/i\/api\/graphql\/[\w-]+\/SearchTimeline$/u;
const detail = /^\/i\/api\/graphql\/[\w-]+\/(?:TweetDetail|TweetResultByRestId|ArticleByRestId|ArticleResultByRestId)$/u;

function sessionCookies(value?: string) {
  const cookies = new Map<string, string>();
  for (const item of value?.split(';') ?? []) {
    const match = /^(auth_token|ct0)=([a-z0-9._~%-]{1,1024})$/iu.exec(item.trim());
    if (match && !cookies.has(match[1])) cookies.set(match[1], match[2]);
  }
  if (!cookies.has('auth_token') || !cookies.has('ct0'))
    throw webError('Set DSH_REACH_X_COOKIE with auth_token and ct0 for X session access.', 'WEB_PROVIDER_CREDENTIAL_MISSING');
  return Array.from(cookies, ([name, value]) => ({ name, value, url: origin + '/', secure: true, httpOnly: name === 'auth_token' }));
}

async function serve(route: Route, target: string, signal: AbortSignal) {
  const request = route.request();
  const url = new URL(request.url());
  const firstParty = url.origin === origin;
  const method = request.method();
  const kind = request.resourceType();
  const query = target.startsWith(origin + '/search?') ? timeline : detail;
  const read = firstParty && (kind === 'document' ? url.href === target : ['xhr', 'fetch'].includes(kind) && query.test(url.pathname));
  const script =
    kind === 'script' && url.origin === 'https://abs.twimg.com' && !url.search && /^\/responsive-web\/[\w./-]+\.js$/u.test(url.pathname);
  if ((!read && !script) || (method !== 'GET' && !(firstParty && method === 'POST' && timeline.test(url.pathname)))) return route.abort();
  const headers: Record<string, string> = {};
  if (firstParty) {
    const sent = await request.allHeaders();
    for (const key of [
      'authorization',
      'cookie',
      'user-agent',
      'content-type',
      'x-csrf-token',
      'x-twitter-auth-type',
      'x-twitter-active-user',
      'x-twitter-client-language',
      'x-client-transaction-id',
      'referer',
      'origin',
    ]) {
      if (sent[key]) headers[key] = sent[key];
    }
  }
  const { data, response } = await requestJSON<string>(url.href, {
    provider: 'x',
    operation: 'session',
    method,
    headers,
    body: request.postData() ?? undefined,
    parse: 'text',
    networkMode: 'direct',
    redirect: 'error',
    signal,
    maxBytes: 5_000_000,
  });
  const type = response.headers.get('content-type') ?? '';
  if (!data || !/^(?:text\/(?:html|javascript|plain)|application\/(?:json|javascript))\b/iu.test(type)) return route.abort();
  await route.fulfill({ contentType: type, body: data, headers: { 'access-control-allow-origin': origin, 'cache-control': 'no-store' } });
}

async function withPage<T>(url: string, cookie: string | undefined, signal: AbortSignal, read: (page: Page) => Promise<T>) {
  const cookies = sessionCookies(cookie);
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
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    await context.addCookies(cookies);
    await context.routeWebSocket('**/*', (socket) => socket.close());
    let remaining = 96;
    await context.route('**/*', async (route) => {
      try {
        if (signal.aborted || --remaining < 0) await route.abort();
        else await serve(route, url, signal);
      } catch {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return await read(page);
  } catch {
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
    const rows = page.locator('article[data-testid="tweet"]');
    await rows.first().or(page.locator('[data-testid="emptyState"]').first()).first().waitFor();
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
    const main = page
      .locator('article[data-testid="tweet"]')
      .filter({ has: page.locator('a[href$="/status/' + id + '"]:has(time)') })
      .first();
    const direct = /\/article\//iu.test(path);
    const article = (direct ? page : main).locator('[data-testid="twitterArticleRichTextView"]').first();
    if (direct) {
      await article.waitFor();
      if (await article.locator('xpath=ancestor::article[@data-testid="tweet"]').count())
        throw webError('Unexpected article container', 'WEB_INVALID_RESPONSE');
      return article.innerText();
    }
    await article.or(main).first().waitFor();
    if (await article.count()) return article.innerText();
    return main.locator('[data-testid="tweetText"]').first().innerText();
  });
}
