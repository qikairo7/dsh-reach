import { expect } from 'e2e';
import { dshTest, openDsh, openDshSettings, saveSettings, saveSettingsEvidence, selectService, setSwitch } from './support/dsh.ts';

dshTest.describe('DSH-Reach 设置', () => {
  dshTest('从隔离登录会话打开服务设置', async ({ app, browser, dsh, screen }) => {
    await openDsh(app, screen, dsh);
    await openDshSettings(app, screen, dsh);

    const settings = browser.locator('[data-page="settings"]:not([aria-busy="true"])');
    await expect(settings).toBeVisible();
    await expect(browser.locator('[data-page="settings"] [data-service-row]')).toHaveCount(9);
    await expect(screen.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  });

  dshTest('保存快速回退次数并在刷新后读回', async ({ app, browser, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    await screen.getByRole('tab', { name: /^(快速|Fast)$/u }).click();
    await screen.getByRole('button', { name: /搜索与抓取策略|Search and fetch strategy/u }).click();
    const input = screen.getByRole('textbox', { name: /快速模式回退家数|Fast fallbacks/u });
    await input.waitFor();
    const target = (await input.inputValue()) === '0' ? '1' : '0';
    await input.fill(target);
    await saveSettings(screen);
    await browser.reload();
    await openDshSettings(app, screen, dsh);
    await screen.getByRole('tab', { name: /^(快速|Fast)$/u }).click();
    await screen.getByRole('button', { name: /搜索与抓取策略|Search and fetch strategy/u }).click();

    const fallbacks = screen.getByRole('textbox', { name: /快速模式回退家数|Fast fallbacks/u });
    await expect(fallbacks).toHaveValue(target);
    await expect(screen.getByRole('button', { name: /^(保存|Save)$/ })).toBeDisabled();
    await saveSettingsEvidence('settings-fast-fallbacks', screen, browser);
  });

  dshTest('关闭第二项服务能力后刷新仍保持', async ({ app, browser, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    await selectService(screen, 'Keenable');
    await setSwitch(screen, /Keenable 搜索|Keenable search/u, false);
    await saveSettings(screen);
    await browser.reload();
    await openDshSettings(app, screen, dsh);
    await selectService(screen, 'Keenable');

    await expect(screen.getByRole('switch', { name: /Keenable 搜索|Keenable search/u })).not.toBeChecked();
    const keenableBack = screen.getByRole('button', { name: /^(返回服务列表|Back to services)$/u });
    if (await keenableBack.isVisible()) await keenableBack.click();
    await expect(screen.getByRole('switch', { name: /启用 Keenable|Enable Keenable/u })).toBeChecked();
    await saveSettingsEvidence('settings-second-service', screen, browser);
    await selectService(screen, 'Keenable');
    await setSwitch(screen, /Keenable 搜索|Keenable search/u, true);
    await saveSettings(screen);
  });

  dshTest('关闭第二项服务能力后第一项搜索能力不变', async ({ app, browser, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    await selectService(screen, 'Keenable');
    await setSwitch(screen, /Keenable 搜索|Keenable search/u, false);
    await saveSettings(screen);
    await browser.reload();
    await openDshSettings(app, screen, dsh);
    await selectService(screen, 'AnySearch');

    await expect(screen.getByRole('switch', { name: /AnySearch 搜索|AnySearch search/u })).toBeChecked();
    const anysearchBack = screen.getByRole('button', { name: /^(返回服务列表|Back to services)$/u });
    if (await anysearchBack.isVisible()) await anysearchBack.click();
    await expect(screen.getByRole('switch', { name: /启用 AnySearch|Enable AnySearch/u })).toBeChecked();
    await saveSettingsEvidence('settings-first-service', screen, browser);
    await openDshSettings(app, screen, dsh);
    await selectService(screen, 'Keenable');
    await setSwitch(screen, /Keenable 搜索|Keenable search/u, true);
    await saveSettings(screen);
  });
});
