import { expect } from 'e2e';
import { dshTest, networkLogSince, networkLogSize, saveToolEvidence } from './support/dsh.ts';
import { acquireMockModel, closeSharedMockModel, configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';

dshTest.describe('DSH-Reach 网页工具', () => {
  dshTest.afterAll(closeSharedMockModel);

  dshTest('web_fetch 返回公开页面正文与来源', async ({ app, browser, dsh, screen }) => {
    const mock = await acquireMockModel();
    await configureMockDshModel({ app, dsh, screen });
    const requestOffset = mock.requests.length;
    const offset = await networkLogSize();
    await runDshToolTask({
      app,
      dsh,
      screen,
      task: '请调用 web_fetch 获取 https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html，并引用 satisfies 与 4.9。',
    });
    const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText('HTTP 200', { timeout: 30_000 });
    await expect(screen.getByRole('row', { name: /^(?:请求 \d+，助手|Request #\d+, ASSISTANT).*satisfies/u }).first()).toBeVisible({
      timeout: 30_000,
    });
    const pageRequest = '{"url":"https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html","kind":"fixture"}';
    await expect.poll(async () => (await networkLogSince(offset)).includes(pageRequest), { timeout: 60_000 }).toBe(true);
    const networkLog = await networkLogSince(offset);
    expect(networkLog.includes('"kind":"external"')).toBe(false);
    const delta = mock.requests.slice(requestOffset);
    await saveToolEvidence('web-fetch', { requests: delta }, screen, browser);
  });

  dshTest('web_search 返回官方 HTTPS 来源', async ({ app, browser, dsh, screen }) => {
    const mock = await acquireMockModel();
    await configureMockDshModel({ app, dsh, screen });
    const requestOffset = mock.requests.length;
    const offset = await networkLogSize();
    await runDshToolTask({
      app,
      dsh,
      screen,
      task: '请调用 web_search 查询 site:typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html satisfies operator，列出前三个 HTTPS 来源并附链接。',
    });
    const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_search/u });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText('Sources:', { timeout: 30_000 });
    await expect(row).toContainText('typescriptlang.org', { timeout: 30_000 });
    const searchRequest = '{"url":"https://api.anysearch.com/v1/search","kind":"fixture"}';
    await expect.poll(async () => (await networkLogSince(offset)).includes(searchRequest), { timeout: 60_000 }).toBe(true);
    const networkLog = await networkLogSince(offset);
    expect(networkLog.includes('"kind":"external"')).toBe(false);
    const delta = mock.requests.slice(requestOffset);
    await saveToolEvidence('web-search', { requests: delta }, screen, browser);
  });

  dshTest('web_fetch 拒绝回环地址', async ({ app, browser, dsh, screen }) => {
    const mock = await acquireMockModel();
    await configureMockDshModel({ app, dsh, screen });
    const requestOffset = mock.requests.length;
    const offset = await networkLogSize();
    await runDshToolTask({
      app,
      dsh,
      screen,
      task: '请调用 web_fetch 获取 http://127.0.0.1:1/，只说明请求是否成功以及原因。',
    });
    const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText('private or reserved address', { timeout: 30_000 });
    const networkLog = await networkLogSince(offset);
    expect(networkLog.includes('127.0.0.1:1')).toBe(false);
    expect(networkLog.includes('"kind":"private-url"')).toBe(false);
    expect(networkLog.includes('"kind":"external"')).toBe(false);
    const delta = mock.requests.slice(requestOffset);
    await saveToolEvidence('web-fetch-private', { requests: delta }, screen, browser);
  });
});
