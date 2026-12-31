import { expect } from 'e2e';
import { dshTest, networkLogSince, networkLogSize, openDshSettings } from './support/dsh.ts';
import { acquireMockModel, closeSharedMockModel, configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';

dshTest.describe('端到端宿主用户流程（设置与工具调用）', () => {
  dshTest.afterAll(closeSharedMockModel);

  dshTest('用户在对话中搜索并读取网页，工具返回真实来源与正文且无外部意外出网', async ({ dsh, screen }) => {
    await acquireMockModel();
    await configureMockDshModel({ dsh, screen });
    const offset = await networkLogSize();
    await runDshToolTask({
      screen,
      task: '请调用 web_fetch 获取 https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html，并引用 satisfies。',
    });
    const row = screen.getByRole('row', { name: /^(?:(?:TOOL, |工具，)|(?:SUBTOOL, |子工具，))web_fetch/u });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText('HTTP 200', { timeout: 30_000 });
    const logs = await networkLogSince(offset);
    expect(logs.includes('"kind":"external"')).toBe(false);
  });

  dshTest('对话中请求抓取回环私网地址时明确拒绝且不发出网络连接', async ({ dsh, screen }) => {
    await acquireMockModel();
    await configureMockDshModel({ dsh, screen });
    const offset = await networkLogSize();
    await runDshToolTask({ screen, task: '请调用 web_fetch 获取 http://127.0.0.1:1/，只说明是否成功及原因。' });
    const row = screen.getByRole('row', { name: /^(?:(?:TOOL, |工具，)|(?:SUBTOOL, |子工具，))web_fetch/u });
    await expect(row).toContainText('private or reserved address', { timeout: 30_000 });
    const logs = await networkLogSince(offset);
    expect(logs.includes('127.0.0.1:1')).toBe(false);
  });

  dshTest('设置页展示全部服务卡片且初始保存按钮为禁用状态', async ({ dsh, screen }) => {
    await openDshSettings(screen, dsh);
    const settings = screen.locator('[data-page="settings"]:not([aria-busy="true"])');
    await expect(settings).toBeVisible();
    await expect(screen.locator('[data-page="settings"] [data-service-row]')).toHaveCount(10);
    await expect(screen.getByRole('button', { name: /^(保存|Save)$/u }).first()).toBeDisabled();
  });

  dshTest('会话工具调用展示真实检索服务来源批注，支持展开详情与 Esc 关闭且不泄露网址', async ({ dsh, screen }) => {
    await acquireMockModel();
    await configureMockDshModel({ dsh, screen });
    await runDshToolTask({
      screen,
      task: '请调用 web_search 搜索资料，再调用 web_fetch 读取 https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
    });
    const conversationTab = screen.getByRole('tab', { name: /^(对话|Chat)$/u });
    await expect(conversationTab).toBeVisible({ timeout: 30_000 });
    await conversationTab.click();
    const processFold = screen.locator('[data-turn-process="1"]').first();
    await expect(processFold).toBeVisible({ timeout: 30_000 });
    await processFold.click();
    for (const label of [/已搜索|已访问/u, /运行了代码|执行了代码/u]) {
      const button = screen.getByRole('button', { name: label }).first();
      if ((await button.isVisible().catch(() => false)) && (await button.getAttribute('aria-expanded')) === 'false') {
        await button.click().catch(() => undefined);
      }
    }
    const visibleTriggers = screen.locator('.dshws-annotation-trigger:visible');
    await expect.poll(() => visibleTriggers.count(), { timeout: 30_000 }).toBeGreaterThan(0);
    const closedTexts = await visibleTriggers.allTextContents();
    await expect(closedTexts.some((text) => /来源|sources|HTTP/u.test(text))).toBe(true);
    await expect(closedTexts.every((text) => !text.includes('typescriptlang.org') && !text.includes('token='))).toBe(true);

    const firstTrigger = visibleTriggers.first();
    await firstTrigger.click();
    const popover = screen.locator('.dshws-annotation-popover');
    await expect(popover).toBeVisible();
    await expect.poll(() => firstTrigger.getAttribute('aria-expanded')).toBe('true');
    const fits = await screen.evaluate((): boolean => {
      const doc = globalThis as unknown as {
        document: {
          querySelector(s: string): { getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } } | null;
        };
        innerWidth: number;
        innerHeight: number;
      };
      const el = doc.document.querySelector('.dshws-annotation-popover');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= doc.innerWidth && r.bottom <= doc.innerHeight;
    });
    await expect(fits).toBe(true);
    await screen.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect.poll(() => firstTrigger.getAttribute('aria-expanded')).toBe('false');
  });
});
