import { expect } from 'e2e';
import { dshTest, openDshSettings, reopenDshSettings, saveSettings, setSwitch } from './support/dsh.ts';

dshTest(
  '匿名错误上报开关默认关闭，开启保存并刷新后保持，关闭恢复默认',
  { platforms: ['web'], tags: ['smoke'] },
  async ({ app, browser, dsh, screen }) => {
    const reportToggle = /^匿名错误上报$|^Error reporting$/u;
    const openTransportTab = async () => {
      await reopenDshSettings(screen);
      await screen.getByRole('button', { name: /^(搜索与抓取策略|Search and fetch strategy)$/u }).click();
      await screen.getByRole('tab', { name: /^(阅读选项|Reading options)$/u }).click();
      await expect(screen.getByRole('switch', { name: reportToggle })).toBeVisible();
    };

    await openDshSettings(app, screen, dsh);
    await openTransportTab();
    await expect(screen.getByRole('switch', { name: reportToggle })).not.toBeChecked();

    await setSwitch(screen, reportToggle, true);
    await saveSettings(screen);
    await browser.reload();
    await openTransportTab();
    await expect(screen.getByRole('switch', { name: reportToggle })).toBeChecked();

    await setSwitch(screen, reportToggle, false);
    await saveSettings(screen);
    await browser.reload();
    await openTransportTab();
    await expect(screen.getByRole('switch', { name: reportToggle })).not.toBeChecked();
  },
);
