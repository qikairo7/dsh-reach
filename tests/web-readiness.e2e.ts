import { expect } from 'e2e';
import { agentPreset, composerInput, dismissDialogs, dshTest, openDsh, ReadinessTimeout, readinessControl } from './support/dsh.ts';

declare const document: {
  readonly activeElement: unknown;
  readonly body: unknown;
  querySelectorAll(selector: string): ArrayLike<unknown>;
};
declare const HTMLElement: new () => {
  readonly style: { display: string };
  readonly dataset: { dshReadiness?: string };
};

function setControlDisplay(display: string | null) {
  const controls = document.querySelectorAll('[data-dsh-readiness]');
  const target = controls[0];
  if (controls.length !== 1 || !(target instanceof HTMLElement)) throw new Error('Readiness control was replaced');
  target.style.display = display ?? 'none';
  if (display !== null) delete target.dataset.dshReadiness;
  return null;
}

dshTest.describe('会话就绪检查', () => {
  dshTest('隐藏预设控件会中止等待，重新显示后可以继续', async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset();
    await openDsh(app, screen, dsh);
    const composer = composerInput(screen);
    await composer.waitFor();
    await expect(composer).toHaveCount(1);
    await expect(composer).toBeVisible();
    const target = readinessControl(screen, preset);
    await expect(target).toHaveCount(1);
    await expect(target).toBeVisible();
    await target.focus();
    await expect(target).toBeFocused();
    const previousDisplay = await browser.evaluate(() => {
      const target = document.activeElement;
      if (!(target instanceof HTMLElement) || target === document.body) throw new Error('Missing focused control');
      if (document.querySelectorAll('[data-dsh-readiness]').length) throw new Error('Duplicate readiness control');
      target.dataset.dshReadiness = 'selected';
      return target.style.display;
    });
    const failures: unknown[] = [];
    try {
      await expect(target).toHaveAttribute('data-dsh-readiness', 'selected');
      await browser.evaluate(setControlDisplay, null);
      await expect(target).toBeHidden();
      await expect(screen.getByRole('button', { name: /^(插件|Plugins)$/u }).first()).toBeVisible();
      if (preset === 'standard') await expect(composer).toBeVisible();
      else await expect(composer).toBeHidden();
      const result = await dismissDialogs(screen, 2).catch((error: unknown) => {
        if (!(error instanceof ReadinessTimeout)) throw error;
        const label = preset === 'ptc' ? 'PTC 会话输入框' : '标准模式按钮';
        expect(error.name).toBe('ReadinessTimeout');
        expect(error.message).toBe(`DSH ${label}未就绪，关闭弹窗 0 次，检查控件 2 次，连续可见 0 次`);
        return { preset: error.preset, checks: error.checks, dialogs: error.dialogs, consecutive: error.consecutive };
      });
      expect(result).toEqual({ preset, checks: 2, dialogs: 0, consecutive: 0 });
      await expect(target).toBeHidden();
    } catch (error) {
      failures.push(error);
    }
    try {
      await browser.evaluate(setControlDisplay, previousDisplay);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Readiness check and restoration failed');
    await expect(target).toBeVisible();
    await dismissDialogs(screen, 2);
  });
});
