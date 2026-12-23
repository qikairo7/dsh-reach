import { readFile } from 'node:fs/promises';
import { expect } from 'e2e';
import { dshTest, saveToolEvidence } from './support/dsh.ts';
import { configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';
import { startMockModel } from './support/mock-model.ts';

dshTest.describe('DSH-Reach 网页工具', () => {
  dshTest('web_fetch 返回公开页面正文与来源', async ({ agent, app, browser, dsh, screen }) => {
    const mock = await startMockModel();
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await runDshToolTask({
        agent,
        app,
        dsh,
        screen,
        task: '请调用 web_fetch 获取 https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html，并引用 satisfies 与 4.9。',
      });
      await saveToolEvidence('web-fetch', mock, screen, browser);
      const networkLog = await readFile('.e2e/network.jsonl', 'utf8');
      expect(networkLog.includes('www.typescriptlang.org')).toBe(true);
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('HTTP 200', { timeout: 30_000 });
      await expect(screen.getByRole('row', { name: /^(?:请求 \d+，助手|Request #\d+, ASSISTANT).*satisfies/u })).toContainText(
        'satisfies',
        { timeout: 30_000 },
      );
      expect(mock.requests.length).toBeGreaterThanOrEqual(2);
    } finally {
      await mock.close();
    }
  });

  dshTest('web_search 返回官方 HTTPS 来源', async ({ agent, app, browser, dsh, screen }) => {
    const mock = await startMockModel();
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await runDshToolTask({
        agent,
        app,
        dsh,
        screen,
        task: '请调用 web_search 查询 site:typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html satisfies operator，列出前三个 HTTPS 来源并附链接。',
      });
      await saveToolEvidence('web-search', mock, screen, browser);
      const networkLog = await readFile('.e2e/network.jsonl', 'utf8');
      expect(/api\.(?:anysearch|tavily|firecrawl)/u.test(networkLog)).toBe(true);
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_search/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('Sources:', { timeout: 30_000 });
      await expect(row).toContainText('typescriptlang.org', { timeout: 30_000 });
      await expect(row).toContainText('satisfies', { timeout: 30_000 });
      expect(mock.requests.length).toBeGreaterThanOrEqual(2);
    } finally {
      await mock.close();
    }
  });

  dshTest('web_fetch 拒绝回环地址', async ({ agent, app, browser, dsh, screen }) => {
    const mock = await startMockModel();
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      await runDshToolTask({
        agent,
        app,
        dsh,
        screen,
        task: '请调用 web_fetch 获取 http://127.0.0.1:1/，只说明请求是否成功以及原因。',
      });
      await saveToolEvidence('web-fetch-private', mock, screen, browser);
      const networkLog = await readFile('.e2e/network.jsonl', 'utf8');
      expect(networkLog.includes('127.0.0.1:1')).toBe(false);
      expect(networkLog.includes('"kind":"private-url"')).toBe(false);
      expect(networkLog.includes('"kind":"external"')).toBe(false);
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row).toContainText('private or reserved address', { timeout: 30_000 });
      await expect(row).toContainText('127.0.0.1', { timeout: 30_000 });
      expect(mock.requests.length).toBeGreaterThanOrEqual(2);
    } finally {
      await mock.close();
    }
  });
});
