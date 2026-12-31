import { expect } from 'e2e';
import {
  agentPreset,
  composerInput,
  dismissDialogs,
  dshTest,
  openDsh,
  ReadinessTimeout,
  readinessControl,
  readinessPattern,
} from './support/dsh.ts';

type ToggleTarget = {
  style?: { display: string };
  dataset?: Record<string, string | undefined>;
  textContent: string | null;
  labels?: ArrayLike<{ textContent: string | null }>;
  getAttribute(name: string): string | null;
};

type ToggleDocument = {
  querySelectorAll(selector: string): ArrayLike<unknown>;
  getElementById(id: string): { textContent: string | null } | null;
};

declare const document: ToggleDocument;

function toggleControls(input: { isPtc: boolean; show: boolean; pattern: string }) {
  const { isPtc, show, pattern: source } = input;
  const buttons = document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]');
  const inputs = document.querySelectorAll(
    'textarea, input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]), [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
  );
  const items = Array.from(isPtc ? inputs : buttons);
  const pattern = new RegExp(source, 'u');
  let count = 0;
  for (const item of items) {
    if (item === null || typeof item !== 'object') continue;
    const target = item as ToggleTarget;
    const style = target.style;
    const dataset = target.dataset;
    if (typeof target.getAttribute !== 'function' || style === undefined || dataset === undefined) continue;
    const labelledBy = target.getAttribute('aria-labelledby');
    const labelledByText = labelledBy
      ? labelledBy
          .split(/\s+/u)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
      : '';
    const labels = target.labels
      ? Array.from(target.labels)
          .map((node) => node.textContent ?? '')
          .join(' ')
      : '';
    const label = (
      labelledByText ||
      target.getAttribute('aria-label') ||
      labels ||
      target.getAttribute('data-placeholder') ||
      target.getAttribute('placeholder') ||
      target.textContent ||
      target.getAttribute('title') ||
      ''
    )
      .replace(/\s+/gu, ' ')
      .trim();
    if (!pattern.test(label)) continue;
    if (show) {
      if (dataset.dshSavedDisplay === undefined) continue;
      style.display = dataset.dshSavedDisplay;
      delete dataset.dshSavedDisplay;
    } else if (dataset.dshSavedDisplay === undefined) {
      dataset.dshSavedDisplay = style.display;
      style.display = 'none';
    }
    count += 1;
  }
  return count;
}

dshTest.describe('会话就绪检查', () => {
  dshTest('隐藏预设控件会中止等待，重新显示后可以继续', { tags: ['good'] }, async ({ app, browser, dsh, screen }) => {
    const preset = agentPreset(dsh.dshVersion);
    const isPtc = preset === 'ptc';
    await openDsh(app, screen, dsh);
    const composer = composerInput(screen);
    await expect(composer.first()).toBeVisible();
    const target = readinessControl(screen, preset).first();
    await expect(target).toBeVisible();
    const pattern = readinessPattern(preset).source;
    const failures: unknown[] = [];
    try {
      const matched = await browser.evaluate(toggleControls, { isPtc, show: false, pattern });
      expect(matched).toBeGreaterThanOrEqual(1);
      await expect(target).toBeHidden();
      await expect(screen.getByRole('button', { name: /^(插件|Plugins)$/u }).first()).toBeVisible();
      if (isPtc) await expect(composer.first()).toBeHidden();
      else await expect(composer.first()).toBeVisible();
      const result = await dismissDialogs(screen, 2, dsh.dshVersion).catch((error: unknown) => {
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
      expect(await browser.evaluate(toggleControls, { isPtc, show: true, pattern })).toBeGreaterThanOrEqual(1);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Readiness check and restoration failed');
    await expect(target).toBeVisible();
    await dismissDialogs(screen, undefined, dsh.dshVersion);
  });
});
