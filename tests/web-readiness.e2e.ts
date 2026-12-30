import { expect } from 'e2e';
import { agentPreset, composerInput, dismissDialogs, dshTest, openDsh, ReadinessTimeout, readinessControl } from './support/dsh.ts';

declare const document: {
  querySelectorAll(selector: string): ArrayLike<unknown>;
};
declare const HTMLElement: new () => {
  style: { display: string };
  dataset: Record<string, string>;
  textContent: string | null;
  getAttribute(name: string): string | null;
};

function toggleControls(input: { isPtc: boolean; show: boolean }) {
  const { isPtc, show } = input;
  const buttons = document.querySelectorAll('button, [role="button"]');
  const inputs = document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]');
  const items = isPtc ? Array.from(inputs) : Array.from(buttons);
  const pattern = isPtc
    ? /描述你想要构建的内容|Describe what you want/u
    : /^(?:(?:Agent 预设：|会话模式：)?(?:标准模式|传统模式|智能体模式)|(?:Agent preset: |Session mode: )?(?:Standard mode|Legacy mode|Agent Mode))$/u;
  let count = 0;
  for (const item of items) {
    if (!(item instanceof HTMLElement)) continue;
    const label = (
      item.getAttribute('aria-label') ||
      item.getAttribute('data-placeholder') ||
      item.getAttribute('placeholder') ||
      item.textContent ||
      ''
    ).trim();
    if (!pattern.test(label)) continue;
    if (show) {
      if (item.dataset.dshSavedDisplay !== undefined) {
        item.style.display = item.dataset.dshSavedDisplay;
        delete item.dataset.dshSavedDisplay;
      }
    } else if (item.dataset.dshSavedDisplay === undefined) {
      item.dataset.dshSavedDisplay = item.style.display;
      item.style.display = 'none';
    }
    count += 1;
  }
  return count;
}

dshTest.describe('会话就绪检查', () => {
  dshTest('隐藏预设控件会中止等待，重新显示后可以继续', async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset();
    const isPtc = preset === 'ptc';
    await openDsh(app, screen, dsh);
    const composer = composerInput(screen);
    await expect(composer.first()).toBeVisible();
    const target = readinessControl(screen, preset).first();
    await expect(target).toBeVisible();
    const matched = await browser.evaluate(toggleControls, { isPtc, show: false });
    expect(matched).toBeGreaterThanOrEqual(1);
    const failures: unknown[] = [];
    try {
      await expect(target).toBeHidden();
      await expect(screen.getByRole('button', { name: /^(插件|Plugins)$/u }).first()).toBeVisible();
      if (isPtc) await expect(composer.first()).toBeHidden();
      else await expect(composer.first()).toBeVisible();
      const result = await dismissDialogs(screen, 2).catch((error: unknown) => {
        if (!(error instanceof ReadinessTimeout)) throw error;
        expect(error.name).toBe('ReadinessTimeout');
        return { preset: error.preset, checks: error.checks, dialogs: error.dialogs, consecutive: error.consecutive };
      });
      expect(result).toEqual({ preset, checks: 2, dialogs: 0, consecutive: 0 });
      await expect(target).toBeHidden();
    } catch (error) {
      failures.push(error);
    }
    try {
      expect(await browser.evaluate(toggleControls, { isPtc, show: true })).toBeGreaterThanOrEqual(1);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Readiness check and restoration failed');
    await expect(target).toBeVisible();
    await dismissDialogs(screen, 2);
  });
});
