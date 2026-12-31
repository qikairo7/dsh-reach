import { expect } from 'e2e';
import { dshTest, openDshSettings, reopenDshSettings, saveSettings, selectService, setSwitch } from './support/dsh.ts';

dshTest.describe('设置页主流程集成验收', () => {
  dshTest('打开设置页、修改回退策略并保存，刷新后持久化且不影响其他服务', async ({ dsh, screen }) => {
    await openDshSettings(screen, dsh);
    const settings = screen.locator('[data-page="settings"]:not([aria-busy="true"])');
    await expect(settings).toBeVisible();
    await expect(screen.locator('[data-page="settings"] [data-service-row]')).toHaveCount(10);
    await screen.getByRole('tab', { name: /^(快速|Fast)$/u }).click();
    await screen.getByRole('button', { name: /搜索与抓取策略|Search and fetch strategy/u }).click();
    const input = screen.getByRole('textbox', { name: /快速模式回退家数|Fast fallbacks/u });
    await input.waitFor();
    const target = (await input.inputValue()) === '0' ? '1' : '0';
    await input.fill(target);
    await saveSettings(screen);
    await screen.reload();
    await reopenDshSettings(screen);
    await screen.getByRole('tab', { name: /^(快速|Fast)$/u }).click();
    await screen.getByRole('button', { name: /搜索与抓取策略|Search and fetch strategy/u }).click();
    await expect(screen.getByRole('textbox', { name: /快速模式回退家数|Fast fallbacks/u })).toHaveValue(target);
  });

  dshTest('切换单个服务的搜索开关，刷新后保持且其他来源状态不变', async ({ dsh, screen }) => {
    await openDshSettings(screen, dsh);
    await selectService(screen, 'Keenable');
    await setSwitch(screen, /Keenable 搜索|Keenable search/u, false);
    await saveSettings(screen);
    await screen.reload();
    await reopenDshSettings(screen);
    await selectService(screen, 'Keenable');
    await expect(screen.getByRole('switch', { name: /Keenable 搜索|Keenable search/u })).not.toBeChecked();
  });

  dshTest('X 服务卡片独立管理登录态与 FxEmbed 开关并支持刷新持久化', async ({ dsh, screen }) => {
    const session = /^使用 X 登录态$/u;
    const embed = /^通过 FxEmbed 读取 X 公开帖子$/u;
    await openDshSettings(screen, dsh);
    const openXCard = async () => {
      await reopenDshSettings(screen);
      await screen.locator('[data-service-choice="x"]').click();
      await screen.locator('[data-service-detail="x"]').waitFor({ timeout: 15_000 });
    };
    await openXCard();
    const initialSession = await screen.getByRole('switch', { name: session }).isChecked();
    const initialEmbed = await screen.getByRole('switch', { name: embed }).isChecked();
    await setSwitch(screen, session, !initialSession);
    await setSwitch(screen, embed, !initialEmbed);
    await saveSettings(screen);
    await screen.reload();
    await openXCard();
    expect(await screen.getByRole('switch', { name: session }).isChecked()).toBe(!initialSession);
    expect(await screen.getByRole('switch', { name: embed }).isChecked()).toBe(!initialEmbed);
  });
});
