import { expect } from 'e2e';
import { dshTest, networkLogSince, networkLogSize, saveToolEvidence } from './support/dsh.ts';
import { configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';
import { startMockModel } from './support/mock-model.ts';

dshTest.describe('DSH-Reach 网页工具网络边界', () => {
  dshTest('web_fetch 固定响应经过网络拦截', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel();
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      const offset = await networkLogSize();
      await runDshToolTask({
        app,
        dsh,
        screen,
        task: '请调用 web_fetch 获取 https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html，并引用 satisfies 与 4.9。',
      });
      const pageRequest = '{"url":"https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html","kind":"fixture"}';
      await expect.poll(async () => (await networkLogSince(offset)).includes(pageRequest), { timeout: 60_000 }).toBe(true);
      await saveToolEvidence('web-fetch-network', mock, screen, browser);
      const networkLog = await networkLogSince(offset);
      expect(networkLog.includes(pageRequest)).toBe(true);
      expect(networkLog.includes('"kind":"external"')).toBe(false);
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toContainText('HTTP 200', { timeout: 45_000 });
    } finally {
      await mock.close();
    }
  });

  dshTest('web_search 搜索接口经过网络拦截', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel();
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      const offset = await networkLogSize();
      await runDshToolTask({
        app,
        dsh,
        screen,
        task: '请调用 web_search 查询 site:typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html satisfies operator，列出前三个 HTTPS 来源并附链接。',
      });
      const searchRequest = '{"url":"https://api.anysearch.com/v1/search","kind":"fixture"}';
      await expect.poll(async () => (await networkLogSince(offset)).includes(searchRequest), { timeout: 60_000 }).toBe(true);
      await saveToolEvidence('web-search-network', mock, screen, browser);
      const networkLog = await networkLogSince(offset);
      expect(networkLog.includes(searchRequest)).toBe(true);
      expect(networkLog.includes('"kind":"external"')).toBe(false);
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_search/u });
      await expect(row).toContainText('Sources:', { timeout: 45_000 });
    } finally {
      await mock.close();
    }
  });

  dshTest('web_fetch 私网拒绝没有业务请求', async ({ app, browser, dsh, screen }) => {
    const mock = await startMockModel();
    try {
      await configureMockDshModel({ app, browser, dsh, screen, mock });
      const offset = await networkLogSize();
      await runDshToolTask({
        app,
        dsh,
        screen,
        task: '请调用 web_fetch 获取 http://127.0.0.1:1/，只说明请求是否成功以及原因。',
      });
      await saveToolEvidence('web-fetch-private-network', mock, screen, browser);
      const networkLog = await networkLogSince(offset);
      expect(networkLog.includes('127.0.0.1:1')).toBe(false);
      expect(networkLog.includes('"kind":"private-url"')).toBe(false);
      expect(networkLog.includes('"kind":"external"')).toBe(false);
      const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(row).toContainText('private or reserved address', { timeout: 30_000 });
    } finally {
      await mock.close();
    }
  });
});
