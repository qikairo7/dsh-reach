import { expect } from 'e2e';
import { dshTest, saveToolEvidence } from './support/dsh.ts';
import { startMockModel } from './support/mock-model.ts';
import { configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';

dshTest.describe('网页工具调用预设', () => {
  dshTest('同一会话搜索、读取官方来源并拒绝回环目标', async ({ app, browser, dsh, screen }) => {
    const preset = process.env.DSH_E2E_PRESET;
    if (preset !== undefined && preset !== 'standard' && preset !== 'ptc') throw new Error('Unexpected agent preset');
    const url = 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html?preset=conversation';
    const query = 'site:typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html TypeScript 4.9 satisfies operator';
    const mock = await startMockModel([
      {
        match: 'web_search',
        calls: [
          { name: 'web_search', arguments: { queries: [query], maxResults: 3 } },
          { name: 'web_fetch', arguments: { url } },
          { name: 'web_fetch', arguments: { url: 'http://127.0.0.1:1/' } },
        ],
      },
    ]);
    try {
      await configureMockDshModel({ app, dsh, screen });
      await runDshToolTask({
        app,
        dsh,
        screen,
        task: '使用 web_search 查找 TypeScript 4.9 satisfies 文档，用 web_fetch 读取官方说明，再检查回环地址是否会被拒绝。',
      });
      const anySearchRow = screen.getByRole('row', { name: /^(?:(?:SUBTOOL, |子工具，)|(?:TOOL, |工具，))web_search/u });
      await expect(anySearchRow.first()).toContainText('Sources:', { timeout: 30_000 });
      await expect.poll(() => mock.requests.some((entry) => entry.tools.length > 0), { timeout: 30_000 }).toBe(true);
      const program = mock.requests.some((entry) => entry.tools.includes('run_code'));
      if (preset !== undefined) expect(program).toBe(preset === 'ptc');
      if (preset === undefined && dsh.dshVersion !== undefined) expect(program).toBe(dsh.dshVersion === '0.4.1-alpha.1');
      const search = screen.getByRole('row', { name: program ? /^(?:SUBTOOL, |子工具，)web_search/u : /^(?:TOOL, |工具，)web_search/u });
      const fetches = screen.getByRole('row', { name: program ? /^(?:SUBTOOL, |子工具，)web_fetch/u : /^(?:TOOL, |工具，)web_fetch/u });
      await expect(search).toContainText('typescriptlang.org');
      await expect(fetches).toHaveCount(2, { timeout: 30000 });
      await expect(fetches.first()).toContainText('HTTP 200');
      await expect(fetches.first()).toContainText('satisfies');
      await expect(fetches.last()).toContainText('private or reserved address', { timeout: 30000 });
      await expect(screen.getByRole('row', { name: /^(?:TOOL, |工具，)run_code/u })).toHaveCount(program ? 3 : 0);
      const offers = mock.requests.filter((entry) => entry.tools.length > 0);
      expect(offers.length).toBeGreaterThanOrEqual(3);
      for (const { tools, system } of offers) {
        if (program) expect(tools).toEqual(['run_code']);
        else {
          expect(tools).toContain('web_search');
          expect(tools).toContain('web_fetch');
        }
        const prompt = system.join('\n');
        expect(prompt).toContain('Keep author, topic and date filters');
        expect(prompt).toContain('Prefer authoritative primary sources');
        expect(prompt).toContain('Copy the final URL from the Fetched header');
      }
      if (dsh.dshVersion === '0.4.1-alpha.1') {
        const conversationTab = screen.getByRole('tab', { name: /^(对话|Chat)$/u });
        if (await conversationTab.isVisible().catch(() => false)) await conversationTab.click();
        const annotations = browser.locator('[data-reach-annotation]');
        const doneFold = browser.locator('[data-turn-process="1"]').first();
        if ((await doneFold.isVisible().catch(() => false)) && (await doneFold.getAttribute('aria-expanded')) !== 'true') {
          await doneFold.click();
        }
        const programHeader = screen.getByRole('button', { name: /运行了代码/u }).first();
        if ((await programHeader.isVisible().catch(() => false)) && (await programHeader.getAttribute('aria-expanded')) !== 'true') {
          await programHeader.click().catch(() => undefined);
        }
        if (!program) {
          const toolFold = screen.getByRole('button', { name: /已访问网页|已搜索|已读取网页|Visited|Browsed|Searched/u }).first();
          if (await toolFold.isVisible().catch(() => false)) await toolFold.click().catch(() => undefined);
        }
        await expect(annotations.first()).toBeVisible({ timeout: 20_000 });
        const texts = await annotations.allTextContents();
        expect(texts.some((text) => /来源|sources|HTTP/u.test(text))).toBe(true);
        expect(texts.filter((text) => text.trim() === '' || text.includes('失败')).length).toBe(0);
        expect(texts.every((text) => !text.includes('typescriptlang.org') && !text.includes('127.0.0.1'))).toBe(true);
      }
      await saveToolEvidence('web-' + (preset ?? 'default'), mock, screen, browser);
    } finally {
      await mock.close();
    }
  });
});
