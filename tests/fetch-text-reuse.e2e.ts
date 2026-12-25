import { expect, test } from 'e2e';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url).href;
const SCRIPT = `
const { AutoFetchProvider } = await import('./src/providers/router.ts');
const { DEFAULT_SETTINGS } = await import('./src/settings.ts');
const scenario = JSON.parse(process.argv[1]);
const html = '<html><body><article><h1>Fetch text reuse</h1><p>Public article body with enough detail.</p></article></body></html>';
const settings = {
  ...DEFAULT_SETTINGS,
  fetchMode: 'fast',
  fetchOrder: scenario.cloud ? ['http', 'tavily'] : ['http'],
  cacheEligibility: { search: false, fetch: scenario.cache === true },
};
const calls = [];
const provider = (id, result) => ({
  id,
  available: () => true,
  ready: async () => true,
  fetch: async (request) => {
    calls.push(id);
    return { url: request.url, truncated: false, ...result() };
  },
});
const http = provider('http', () => ({
  statusCode: scenario.statusCode ?? 200,
  body: { kind: 'html', content: scenario.gate ? scenario.content : scenario.weak ? '<div id="root"></div><script>boot()</script>' : html },
}));
const providers = scenario.cloud ? {
  http,
  tavily: provider('tavily', () => ({ statusCode: 200, body: { kind: 'html', content: html } })),
} : { http };
const fetcher = new AutoFetchProvider({ settings: () => settings, providers });
let result;
let code;
try {
  result = await fetcher.fetch({ url: 'https://example.com/article' });
  if (scenario.cache) {
    const cached = await fetcher.fetch({ url: 'https://example.com/article' });
    result.sameAsCache = JSON.stringify(cached) === JSON.stringify(result);
  }
} catch (error) {
  code = error.code;
}
console.log(JSON.stringify({ calls, code, result }));
`;

interface Outcome {
  calls: string[];
  code?: string;
  result?: { statusCode: number; body: { kind: string; content: string }; sameAsCache?: boolean };
}

function runFetch(scenario: Record<string, unknown> = {}): Outcome {
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', SCRIPT, JSON.stringify(scenario)], {
    cwd: fileURLToPath(ROOT),
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout.trim()) as Outcome;
}

test.describe('抓取正文文本复用', { platforms: ['node'], tags: ['fetch-text-reuse'] }, () => {
  test('正常 HTML 直连保持公开返回与 provider 序列', { tags: ['smoke'] }, () => {
    const outcome = runFetch();
    expect(outcome.result).toMatchObject({
      statusCode: 200,
      body: { kind: 'html', content: expect.stringContaining('Fetch text reuse') },
    });
    expect(outcome.calls).toEqual(['http']);
  });

  test('challenge、login、restricted 和 401/403 保持 gate 优先且不请求云端', { tags: ['smoke'] }, () => {
    const cases = [
      { content: '<title>Just a moment...</title><p>Checking your browser</p>' },
      { content: '<h1>Sign in to continue</h1>' },
      { content: '<p>访问受限</p>' },
      { statusCode: 401, content: '<p>article</p>' },
      { statusCode: 403, content: '<p>article</p>' },
    ];
    for (const item of cases) {
      const outcome = runFetch({ ...item, gate: true, cloud: true });
      expect(outcome.code).toBe('WEB_BLOCKED_URL');
      expect(outcome.calls).toEqual(['http']);
    }
  });

  test('weak HTML 回退到优质云端结果时保持公开结果与 provider 序列', { tags: ['smoke'] }, () => {
    const outcome = runFetch({ weak: true, cloud: true });
    expect(outcome.result?.body.content).toContain('Fetch text reuse');
    expect(outcome.calls).toEqual(['http', 'tavily']);
  });

  test('缓存命中复用结果且不重复请求上游', { tags: ['smoke'] }, () => {
    const outcome = runFetch({ cache: true });
    expect(outcome.result?.sameAsCache).toBe(true);
    expect(outcome.calls).toEqual(['http']);
  });
});
