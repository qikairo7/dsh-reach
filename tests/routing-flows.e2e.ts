import { readFile } from 'node:fs/promises';
import { expect } from 'e2e';
import type { Screen } from 'e2e';
import type { WebApp } from '@e2e-dev/web';
import { dshTest, openDshSettings, saveSettings, setSwitch } from './support/dsh.ts';
import type { DshSession } from './support/dsh.ts';
import { configureMockDshModel, runDeterministicToolTask } from './support/dsh-model.ts';
import { startMockModel } from './support/mock-model.ts';

const PAGE_URL = 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html';
const QUERY_URL = `${PAGE_URL}?from=docs`;
const PRIVATE_URL = 'http://127.0.0.1:9/';
const LOGIN_URL = 'https://example.com/e2e-login-required';
const CLOUD_HOSTS = [
  'api.anysearch.com',
  'api.keenable.ai',
  'api.exa.ai',
  'mcp.exa.ai',
  'api.tavily.com',
  'api.firecrawl.dev',
  'api.search.tinyfish.ai',
  'api.fetch.tinyfish.ai',
  'api.crawl4ai.com',
];
const FETCH_SWITCHES = [
  { service: 'AnySearch', toggle: /^(?:AnySearch 抓取|AnySearch fetch)$/u },
  { service: 'Keenable', toggle: /^(?:Keenable 抓取|Keenable fetch)$/u },
  { service: 'Exa', toggle: /^(?:Exa 抓取|Exa fetch)$/u },
  { service: 'Tavily', toggle: /^(?:Tavily 抓取|Tavily fetch)$/u },
  { service: 'Firecrawl', toggle: /^(?:Firecrawl 抓取|Firecrawl fetch)$/u },
  { service: 'TinyFish', toggle: /^(?:TinyFish 抓取|TinyFish fetch)$/u },
  { service: 'Crawl4AI', toggle: /^(?:Crawl4AI 抓取|Crawl4AI fetch)$/u },
];

type NetworkTrace = {
  readonly url: string;
  readonly kind: string;
  readonly method: string;
  readonly status?: number;
};

async function networkOffset(): Promise<number> {
  try {
    return (await readFile('.e2e/network.jsonl', 'utf8')).length;
  } catch {
    return 0;
  }
}

async function readTraces(offset: number): Promise<NetworkTrace[]> {
  const text = await readFile('.e2e/network.jsonl', 'utf8');
  const traces: NetworkTrace[] = [];
  for (const line of text.slice(offset).split('\n')) {
    if (line.trim() === '') continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (entry.type !== 'network-trace') continue;
      traces.push({
        url: String(entry.url),
        kind: String(entry.kind),
        method: String(entry.method),
        ...(typeof entry.status === 'number' ? { status: entry.status } : {}),
      });
    } catch {
      continue;
    }
  }
  return traces;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function cloudRequests(traces: readonly NetworkTrace[]): NetworkTrace[] {
  return traces.filter((trace) => CLOUD_HOSTS.includes(hostOf(trace.url)));
}

async function openService(screen: Screen, label: string) {
  const choice = screen.getByRole('button', { name: new RegExp(`^${label}(?:\\s|$)`, 'u') });
  if ((await choice.getAttribute('aria-pressed')) !== 'true') {
    await choice.click();
    await screen.getByRole('heading', { name: new RegExp(`^${label}$`, 'u') }).waitFor();
  }
}

async function setCloudFetch(screen: Screen, enabled: boolean) {
  for (const entry of FETCH_SWITCHES) {
    await openService(screen, entry.service);
    await setSwitch(screen, entry.toggle, enabled);
  }
}

async function setHttpEnabled(screen: Screen, enabled: boolean) {
  await openService(screen, '直连 HTTP');
  await setSwitch(screen, /^(?:启用\s*直连 HTTP|Enable Direct HTTP)$/u, enabled);
}

async function configureFastSearch(screen: Screen, primary: string, fallbacks: string) {
  await screen
    .getByRole('tablist', { name: /^(搜索模式|Search mode)$/u })
    .getByRole('tab', { name: /^(快速|Fast)$/u })
    .click();
  const primaryInput = screen.getByRole('textbox', { name: /^(快速模式首选后端|Fast primary backend)$/u });
  if (!(await primaryInput.isVisible())) {
    await screen.getByRole('button', { name: /^(搜索与抓取策略|Search and fetch strategy)$/u }).click();
  }
  await primaryInput.waitFor();
  await primaryInput.fill(primary);
  await screen.getByRole('textbox', { name: /^(快速模式回退家数|Fast fallbacks)$/u }).fill(fallbacks);
}

async function restoreDefaultSettings(app: WebApp, screen: Screen, dsh: DshSession) {
  await openDshSettings(app, screen, dsh);
  await configureFastSearch(screen, '', '5');
  await screen
    .getByRole('tablist', { name: /^(搜索模式|Search mode)$/u })
    .getByRole('tab', { name: /^(自动|Auto)$/u })
    .click();
  await setCloudFetch(screen, true);
  await setHttpEnabled(screen, true);
  await saveSettings(screen);
}

dshTest.describe('DSH-Reach 路由、回退与安全停止', () => {
  dshTest('关闭云端抓取开关后 web_fetch 只走直连', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel([
      {
        match: 'typescript-4-9.html',
        calls: [{ name: 'web_fetch', arguments: { url: PAGE_URL } }],
      },
    ]);
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await openDshSettings(app, screen, dsh);
      await setCloudFetch(screen, false);
      await setHttpEnabled(screen, true);
      await saveSettings(screen);
      const offset = await networkOffset();
      await runDeterministicToolTask({
        app,
        screen,
        dsh,
        mock,
        task: `请调用 web_fetch 获取 ${PAGE_URL}，并说明是否成功。`,
      });
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('HTTP 200', { timeout: 30_000 });
      await expect(row).toContainText('satisfies', { timeout: 30_000 });
      const traces = await readTraces(offset);
      const pageRequests = traces.filter((trace) => trace.url === PAGE_URL);
      expect(pageRequests).toHaveLength(1);
      expect(pageRequests[0]?.method).toBe('GET');
      expect(pageRequests[0]?.status).toBe(200);
      expect(cloudRequests(traces)).toEqual([]);
      expect(traces.filter((trace) => trace.kind === 'external')).toEqual([]);
    } finally {
      try {
        await restoreDefaultSettings(app, screen, dsh);
      } finally {
        await mock.close();
      }
    }
  });

  dshTest('关闭直连和 AnySearch 抓取后仅 Keenable 收到抓取请求', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel([
      {
        match: 'keenable-fetch-only',
        calls: [{ name: 'web_fetch', arguments: { url: PAGE_URL } }],
      },
    ]);
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await openDshSettings(app, screen, dsh);
      await setHttpEnabled(screen, false);
      await openService(screen, 'AnySearch');
      await setSwitch(screen, /^(?:AnySearch 抓取|AnySearch fetch)$/u, false);
      await openService(screen, 'Keenable');
      await setSwitch(screen, /^(?:Keenable 抓取|Keenable fetch)$/u, true);
      await saveSettings(screen);
      const offset = await networkOffset();
      await runDeterministicToolTask({
        app,
        screen,
        dsh,
        mock,
        task: `请调用 web_fetch 获取 ${PAGE_URL}（keenable-fetch-only），并说明是否成功。`,
      });
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('HTTP 200', { timeout: 30_000 });
      await expect(row).toContainText('satisfies', { timeout: 30_000 });
      const traces = await readTraces(offset);
      const keenable = traces.filter((trace) => trace.url.startsWith('https://api.keenable.ai/v1/fetch'));
      expect(keenable).toHaveLength(1);
      expect(keenable[0]?.method).toBe('POST');
      expect(keenable[0]?.status).toBe(200);
      expect(traces.filter((trace) => hostOf(trace.url) === 'api.anysearch.com')).toEqual([]);
      expect(traces.filter((trace) => trace.url === PAGE_URL)).toEqual([]);
      expect(cloudRequests(traces).filter((trace) => hostOf(trace.url) !== 'api.keenable.ai')).toEqual([]);
      expect(traces.filter((trace) => trace.kind === 'external')).toEqual([]);
    } finally {
      try {
        await restoreDefaultSettings(app, screen, dsh);
      } finally {
        await mock.close();
      }
    }
  });

  dshTest('私网 URL 在云端模式下不发送给任何云端抓取服务', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel([
      {
        match: '127.0.0.1:9/secret',
        calls: [{ name: 'web_fetch', arguments: { url: PRIVATE_URL } }],
      },
    ]);
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await openDshSettings(app, screen, dsh);
      await setHttpEnabled(screen, false);
      await saveSettings(screen);
      const offset = await networkOffset();
      await runDeterministicToolTask({
        app,
        screen,
        dsh,
        mock,
        task: `请调用 web_fetch 获取 ${PRIVATE_URL}，并说明结果。`,
      });
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('cloud URL failed safety validation', { timeout: 30_000 });
      await expect(row).not.toContainText('HTTP 200');
      const traces = await readTraces(offset);
      expect(cloudRequests(traces)).toEqual([]);
      expect(traces.filter((trace) => trace.kind === 'external')).toEqual([]);
      expect(traces.filter((trace) => trace.url.startsWith('http://127.0.0.1:9'))).toEqual([]);
    } finally {
      try {
        await restoreDefaultSettings(app, screen, dsh);
      } finally {
        await mock.close();
      }
    }
  });

  dshTest('带查询参数 URL 在直连关闭时不发送给任何云端抓取服务', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel([
      {
        match: 'typescript-4-9.html?from=docs',
        calls: [{ name: 'web_fetch', arguments: { url: QUERY_URL } }],
      },
    ]);
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await openDshSettings(app, screen, dsh);
      await setHttpEnabled(screen, false);
      await saveSettings(screen);
      const offset = await networkOffset();
      await runDeterministicToolTask({
        app,
        screen,
        dsh,
        mock,
        task: `请调用 web_fetch 获取 ${QUERY_URL}，并说明结果。`,
      });
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('restricted to direct HTTP', { timeout: 30_000 });
      await expect(row).not.toContainText('HTTP 200');
      const traces = await readTraces(offset);
      expect(cloudRequests(traces)).toEqual([]);
      expect(traces.filter((trace) => trace.kind === 'external')).toEqual([]);
      expect(traces.filter((trace) => trace.url.includes('typescript-4-9.html?from=docs'))).toEqual([]);
    } finally {
      try {
        await restoreDefaultSettings(app, screen, dsh);
      } finally {
        await mock.close();
      }
    }
  });

  dshTest('fastMaxFallbacks 为 0 时首选搜索 429 只发一次请求且不回退', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel([
      {
        match: 'e2e-anysearch-rate-limited',
        calls: [
          {
            name: 'web_search',
            arguments: { queries: ['e2e-anysearch-rate-limited'], maxResults: 3 },
          },
        ],
      },
    ]);
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await openDshSettings(app, screen, dsh);
      await configureFastSearch(screen, 'anysearch', '0');
      await saveSettings(screen);
      const offset = await networkOffset();
      await runDeterministicToolTask({
        app,
        screen,
        dsh,
        mock,
        task: '请调用 web_search 查询 e2e-anysearch-rate-limited，并说明结果。',
      });
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_search/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('All search providers failed', { timeout: 30_000 });
      await expect(row).toContainText('anysearch', { timeout: 30_000 });
      await expect(row).toContainText('429', { timeout: 30_000 });
      await expect(row).not.toContainText('Sources:');
      const traces = await readTraces(offset);
      const anysearch = traces.filter((trace) => trace.url === 'https://api.anysearch.com/v1/search');
      expect(anysearch).toHaveLength(1);
      expect(anysearch[0]?.method).toBe('POST');
      expect(anysearch[0]?.status).toBe(429);
      expect(traces.filter((trace) => hostOf(trace.url) === 'api.keenable.ai')).toEqual([]);
      expect(traces.filter((trace) => hostOf(trace.url) === 'api.tavily.com')).toEqual([]);
      expect(traces.filter((trace) => hostOf(trace.url) === 'api.firecrawl.dev')).toEqual([]);
      expect(traces.filter((trace) => trace.kind === 'external')).toEqual([]);
    } finally {
      try {
        await restoreDefaultSettings(app, screen, dsh);
      } finally {
        await mock.close();
      }
    }
  });

  dshTest('目标页要求登录时停止抓取且不转发其他云端', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel([
      {
        match: 'e2e-login-required',
        calls: [{ name: 'web_fetch', arguments: { url: LOGIN_URL } }],
      },
    ]);
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await openDshSettings(app, screen, dsh);
      await setHttpEnabled(screen, true);
      await openService(screen, 'AnySearch');
      await setSwitch(screen, /^(?:AnySearch 抓取|AnySearch fetch)$/u, true);
      await openService(screen, 'Keenable');
      await setSwitch(screen, /^(?:Keenable 抓取|Keenable fetch)$/u, true);
      await saveSettings(screen);
      const offset = await networkOffset();
      await runDeterministicToolTask({
        app,
        screen,
        dsh,
        mock,
        task: `请调用 web_fetch 获取 ${LOGIN_URL}，并说明结果。`,
      });
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('cloud fallback was not attempted', { timeout: 30_000 });
      await expect(row).toContainText('challenge or login page', { timeout: 30_000 });
      await expect(row).not.toContainText('HTTP 200');
      const traces = await readTraces(offset);
      const target = traces.filter((trace) => trace.url === LOGIN_URL);
      expect(target).toHaveLength(1);
      expect(target[0]?.method).toBe('GET');
      expect(target[0]?.status).toBe(200);
      expect(cloudRequests(traces)).toEqual([]);
      expect(traces.filter((trace) => trace.kind === 'external')).toEqual([]);
    } finally {
      try {
        await restoreDefaultSettings(app, screen, dsh);
      } finally {
        await mock.close();
      }
    }
  });
});
