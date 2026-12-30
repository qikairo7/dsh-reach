import { expect } from 'e2e';
import { agentPreset, composerInput, dismissDialogs, dshTest, openDsh, ReadinessTimeout, readinessControl } from './support/dsh.ts';

dshTest.describe('会话就绪检查', () => {
  dshTest('隐藏预设控件会中止等待，重新显示后可以继续', async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset();
    await openDsh(app, screen, dsh);
    const composer = composerInput(screen);
    await expect(composer).toHaveCount(1);
    await expect(composer).toBeVisible();
    const target = readinessControl(screen, preset);
    await expect(target).toBeVisible();
    await target.focus();
    await expect(target).toBeFocused();
    const restoreEvent = JSON.stringify('dsh-e2e-restore-control');
    await browser.evaluate(`(() => {
      const target = document.activeElement;
      if (!(target instanceof HTMLElement) || target === document.body) throw new Error("Missing focused control");
      const display = target.style.display;
      document.addEventListener(${restoreEvent}, () => { target.style.display = display }, { once: true });
      target.style.display = "none";
    })()`);
    try {
      await expect(target).toBeHidden();
      await expect(screen.getByRole('button', { name: /^(插件|Plugins)$/u }).first()).toBeVisible();
      if (preset === 'standard') await expect(composer).toBeVisible();
      else await expect(composer).toBeHidden();
      const result = await dismissDialogs(screen, 2).catch((error: unknown) => {
        if (!(error instanceof ReadinessTimeout)) throw error;
        expect(error.dialogs).toBeGreaterThanOrEqual(0);
        expect(error.message).toContain(`关闭弹窗 ${error.dialogs} 次`);
        return { preset: error.preset, checks: error.checks, consecutive: error.consecutive };
      });
      expect(result).toEqual({ preset, checks: 2, consecutive: 0 });
      await expect(target).toBeHidden();
    } finally {
      await browser.evaluate(`document.dispatchEvent(new Event(${restoreEvent}))`);
    }
    await expect(target).toBeVisible();
    await dismissDialogs(screen, 2);
  });
});
