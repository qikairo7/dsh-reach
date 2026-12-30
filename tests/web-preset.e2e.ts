import { expect } from 'e2e';
import {
  agentPreset,
  composerInput,
  dismissDialogs,
  dshTest,
  openDsh,
  ReadinessTimeout,
  saveToolEvidence,
  standardPresetButton,
} from './support/dsh.ts';
import { startMockModel } from './support/mock-model.ts';
import { configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';

dshTest.describe('网页工具调用预设', () => {
  dshTest('隐藏预设控件会中止等待，重新显示后可以继续', async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset();
    await openDsh(app, screen, dsh);
    await expect(composerInput(screen).first()).toBeVisible();
    const target = (preset === 'ptc' ? composerInput(screen) : standardPresetButton(screen)).first();
    await expect(target).toBeVisible();
    await target.focus();
    await expect(target).toBeFocused();
    await browser.evaluate(`() => {
      const target = document.activeElement;
      if (!(target instanceof HTMLElement) || target === document.body) throw new Error("Missing focused control");
      const display = target.style.display;
      document.addEventListener("dsh-e2e-restore-control", () => { target.style.display = display }, { once: true });
      target.style.display = "none";
    }`);
    try {
      await expect(target).toBeHidden();
      await expect(screen.getByRole('button', { name: /^(插件|Plugins)$/u }).first()).toBeVisible();
      if (preset === 'standard') await expect(composerInput(screen).first()).toBeVisible();
      const result = await dismissDialogs(screen, 2).catch((error: unknown) => {
        if (!(error instanceof ReadinessTimeout)) throw error;
        return { preset: error.preset, checks: error.checks, dialogs: error.dialogs };
      });
      expect(result).toEqual({ preset, checks: 2, dialogs: 0 });
      await expect(target).toBeHidden();
    } finally {
      await browser.evaluate('document.dispatchEvent(new Event("dsh-e2e-restore-control"))');
    }
    await expect(target).toBeVisible();
    await dismissDialogs(screen, 2);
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
