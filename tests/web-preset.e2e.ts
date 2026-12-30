import { expect } from 'e2e';
import { agentPreset, composerInput, dismissDialogs, dshTest, openDsh, saveToolEvidence } from './support/dsh.ts';
import { startMockModel } from './support/mock-model.ts';
import { configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';

dshTest.describe('网页工具调用预设', () => {
  dshTest('隐藏预设控件会中止等待，重新显示后可以继续', async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset();
    await openDsh(app, screen, dsh);
    if (preset === 'ptc') await expect(composerInput(screen).first()).toBeVisible();
    const previous = await browser.evaluate<string>('document.documentElement.style.display');
    try {
      await browser.evaluate('document.documentElement.style.display = "none"');
      const result = await dismissDialogs(screen, 2).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : null),
      );
      expect(result).toBe(preset === 'ptc' ? 'DSH PTC 会话输入框未就绪' : 'DSH 标准模式未就绪');
    } finally {
      await browser.evaluate('value => document.documentElement.style.display = value', previous);
    }
    await dismissDialogs(screen);
  });

  dshTest('同一会话搜索、读取官方来源并拒绝回环目标', async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset();
    const program = preset === 'ptc';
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
      const search = screen.getByRole('row', { name: program ? /^(?:SUBTOOL, |子工具，)web_search/u : /^(?:TOOL, |工具，)web_search/u });
      const fetches = screen.getByRole('row', { name: program ? /^(?:SUBTOOL, |子工具，)web_fetch/u : /^(?:TOOL, |工具，)web_fetch/u });
      await expect(search).toContainText('Sources:', { timeout: 30000 });
      await expect(search).toContainText('typescriptlang.org');
      await expect(fetches).toHaveCount(2, { timeout: 30000 });
      await expect(fetches.first()).toContainText('HTTP 200');
      await expect(fetches.first()).toContainText('satisfies');
      await expect(fetches.last()).toContainText('private or reserved address', { timeout: 30000 });
      await expect(screen.getByRole('row', { name: /^(?:TOOL, |工具，)run_code/u })).toHaveCount(program ? 3 : 0);
      const offers = mock.requests.filter((entry) => entry.tools.length > 0);
      expect(offers.length).toBeGreaterThanOrEqual(3);
      for (const { tools } of offers) {
        if (program) expect(tools).toEqual(['run_code']);
        else {
          expect(tools).toContain('web_search');
          expect(tools).toContain('web_fetch');
        }
      }
      await saveToolEvidence('web-' + preset, mock, screen, browser);
    } finally {
      await mock.close();
    }
  });
});
