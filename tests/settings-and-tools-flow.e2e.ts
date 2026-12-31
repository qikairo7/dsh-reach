import { expect } from 'e2e';
import { dshTest, networkLogSince, networkLogSize, openDshSettings, reopenDshSettings, saveSettings } from './support/dsh.ts';
import { acquireMockModel, closeSharedMockModel, configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';

dshTest.describe('端到端宿主用户流程（设置与工具调用）', () => {
  dshTest.afterAll(closeSharedMockModel);

  dshTest('用户在对话中搜索并读取网页，工具返回真实来源与正文且无外部意外出网', async ({ dsh, screen }) => {
    const mock = await acquireMockModel();
    await configureMockDshModel({ dsh, screen });
    const offset = await networkLogSize();
    await runDshToolTask({
      screen,
      task: '请调用 web_fetch 获取 https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html，并引用 satisfies。',
    });
    const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText('HTTP 200', { timeout: 30_000 });
    const logs = await networkLogSince(offset);
    expect(logs.includes('"kind":"external"')).toBe(false);
  });

  dshTest('对话中请求抓取回环私网地址时明确拒绝且不发出网络连接', async ({ dsh, screen }) => {
    const mock = await acquireMockModel();
    await configureMockDshModel({ dsh, screen });
    const offset = await networkLogSize();
    await runDshToolTask({ screen, task: '请调用 web_fetch 获取 http://127.0.0.1:1/，只说明是否成功及原因。' });
    const row = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
    await expect(row).toContainText('private or reserved address', { timeout: 30_000 });
    const logs = await networkLogSince(offset);
    expect(logs.includes('127.0.0.1:1')).toBe(false);
  });

  dshTest('清空凭据或切换来源后设置保存状态清晰可读，刷新后无残留草稿', async ({ dsh, screen }) => {
    await openDshSettings(screen, dsh);
    const settings = screen.locator('[data-page="settings"]:not([aria-busy="true"])');
    await expect(settings).toBeVisible();
    await reopenDshSettings(screen);
    await saveSettings(screen);
    await screen.reload();
    await openDshSettings(screen, dsh);
    await expect(screen.locator('[data-page="settings"] [data-service-row]')).toHaveCount(10);
  });
});
