import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { htmlSection, htmlToMarkdown, htmlToText } from '../src/clean.ts';
import { fetchPinned } from '../src/pinnedFetch.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

type Page = {
  group: string;
  url: string;
  expect?: string;
  expect2?: string;
  title?: string;
  author?: string;
  published?: string;
  status?: number;
  date?: string;
  anchor?: string;
};

type Candidate = (html: string, url: string) => Promise<{ content: string; title?: string; date?: string } | undefined>;

function normalize(text: string) {
  return text
    .replace(/\]\(https?:\/\/[^\s)]*\)/gu, ']')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function score(page: Page, body: string) {
  const text = normalize(body.replace(/\]\(https?:\/\/[^\s)]*\)/gu, ']'));
  return {
    chars: body.length,
    marker: page.expect ? text.includes(normalize(page.expect)) : null,
    second: page.expect2 ? text.includes(normalize(page.expect2)) : null,
    hasTitle: page.title ? text.includes(normalize(page.title)) : null,
    author: page.author ? text.includes(normalize(page.author)) : null,
    publishedDate: page.published ? body.includes(page.published) : null,
    date: page.date ? text.includes(normalize(page.date)) : null,
    links: body.match(/\]\(https?:\/\//gu)?.length ?? 0,
    code: body.includes('~~~') || body.includes(String.fromCharCode(96).repeat(3)),
    table: /^\|.*\|$/mu.test(body),
  };
}

async function measure(page: Page, candidates: Record<string, Candidate>) {
  const { group, url } = page;
  const calls: number[] = [];
  const provider = new HttpFetchProvider({
    settings: () => DEFAULT_SETTINGS,
    fetch: async (target, options) => {
      const response = await fetchPinned(target, options);
      calls.push(response.status);
      if (!response.body || response.status !== 200 || !response.headers.get('content-type')?.includes('html')) return response;
      const chunks: Uint8Array[] = [];
      let size = 0;
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            size += chunk.length;
            if (size <= 5_000_000) chunks.push(chunk);
            controller.enqueue(chunk);
          },
          flush() {
            if (size <= 5_000_000) snapshot = Buffer.concat(chunks);
          },
        }),
      );
      return { ...response, body };
    },
  });
  let snapshot: Buffer | undefined;
  const start = performance.now();
  try {
    const result = await provider.fetch({ url }, AbortSignal.timeout(20000));
    const ms = Math.round(performance.now() - start);
    const base = { group, url, calls, ms, status: result.statusCode };
    if (page.status || result.statusCode !== 200) return { ...base, expectedStatus: page.status };
    const current = score(page, result.body.kind === 'html' ? htmlToText(result.body.content) : result.body.content);
    const variants: Record<string, unknown> = {};
    let anchorFound: boolean | undefined;
    if (snapshot) {
      const html = snapshot.toString('utf8');
      if (page.anchor) anchorFound = Boolean(htmlSection(html, page.anchor));
      for (const [name, extract] of Object.entries(candidates)) {
        try {
          const parsed = await extract(html, result.url);
          if (!parsed?.content) {
            variants[name] = { empty: true };
            continue;
          }
          const body = htmlToMarkdown(parsed.content, result.url, DEFAULT_SETTINGS.maxFetchChars);
          variants[name] = {
            ...score(page, body.slice(0, DEFAULT_SETTINGS.maxFetchChars)),
            title: Boolean(parsed.title),
            published: Boolean(parsed.date),
            withTitle: score(page, (parsed.title ?? '') + '\n' + body.slice(0, DEFAULT_SETTINGS.maxFetchChars)).marker,
          };
        } catch (error) {
          variants[name] = { error: error instanceof Error ? error.name : 'unknown' };
        }
      }
    }
    return {
      ...base,
      anchorFound,
      bytes: snapshot?.length,
      sha256: snapshot && createHash('sha256').update(snapshot).digest('hex'),
      current,
      truncated: result.truncated,
      variants,
    };
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;
    return { group, url, calls, ms: Math.round(performance.now() - start), error: error.code, expectedStatus: page.status };
  }
}

export async function evaluatePages(pages: Page[], candidates: Record<string, Candidate> = {}) {
  const seen = new Set<string>();
  for (const page of pages) {
    const url = new URL(page.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || seen.has(url.href)) {
      throw new Error('Expected unique, anonymous HTTPS pages without a query or fragment');
    }
    if (!page.status && !normalize(page.expect ?? '')) throw new Error('Expected a nonempty text marker');
    seen.add(url.href);
  }
  for (const page of pages) console.log(JSON.stringify(await measure(page, candidates)));
}

if (import.meta.main) {
  const pages: Page[] = JSON.parse(await readFile(new URL('./web-corpus.json', import.meta.url), 'utf8'));
  await evaluatePages(pages);
}
