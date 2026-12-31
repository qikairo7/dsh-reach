import { expect } from 'e2e';
import { dshTest, openDshSettings, reopenDshSettings, saveSettings, setSwitch } from './support/dsh.ts';

dshTest(
  'X 服务卡片聚合登录态与 FxEmbed 开关，移出全局阅读选项并可独立保存读回',
  { platforms: ['web'], tags: ['smoke'] },
  async ({ app, browser, dsh, screen }) => {
    const session = /^使用 X 登录态$/u;
    const embed = /^通过 FxEmbed 读取 X 公开帖子$/u;
    await openDshSettings(app, screen, dsh);
    await expect(browser.locator('[data-service-row="x"]')).toHaveCount(1);
    const openXCard = async () => {
      await reopenDshSettings(screen);
      const choice = browser.locator('[data-service-choice="x"]');
      await expect(choice).toBeVisible();
      await choice.click();
      await browser.locator('[data-service-detail="x"]').waitFor({ timeout: 15_000 });
    };
    await openXCard();
    await expect(screen.getByRole('switch', { name: session })).toBeVisible();
    await expect(browser.locator('[data-service-detail="x"] [data-field="fxEmbedEnabled"]')).toBeVisible();
    await expect(browser.locator('[data-key-block="x"]')).toHaveCount(0);

    if (!(await browser.locator('[data-service-choice="x"]').isVisible())) {
      await browser.locator('[data-service-back]').click();
    }
    await screen.getByRole('button', { name: /^(搜索与抓取策略|Search and fetch strategy)$/u }).click();
    await screen.getByRole('tab', { name: /^(阅读选项|Reading options)$/u }).click();
    await expect(screen.getByRole('switch', { name: embed })).toHaveCount(0);
    await openXCard();

    const initialSession = await screen.getByRole('switch', { name: session }).isChecked();
    const initialEmbed = await screen.getByRole('switch', { name: embed }).isChecked();
    await setSwitch(screen, session, !initialSession);
    await setSwitch(screen, embed, !initialEmbed);
    await saveSettings(screen);
    await browser.reload();
    await openXCard();
    expect(await screen.getByRole('switch', { name: session }).isChecked()).toBe(!initialSession);
    expect(await screen.getByRole('switch', { name: embed }).isChecked()).toBe(!initialEmbed);
    await setSwitch(screen, session, initialSession);
    await setSwitch(screen, embed, initialEmbed);
    await saveSettings(screen);
  },
);
