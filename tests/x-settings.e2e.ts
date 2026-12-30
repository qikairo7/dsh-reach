import { expect } from 'e2e';
import { dshTest, openDshSettings, reopenDshSettings, saveSettings, setSwitch } from './support/dsh.ts';

dshTest('X 登录态与公开阅读可独立保存并在刷新后读回', { platforms: ['web'], tags: ['smoke'] }, async ({ app, browser, dsh, screen }) => {
  const session = /^使用 X 登录态$/u;
  const embed = /^通过 FxEmbed 读取 X 公开帖子$/u;
  await openDshSettings(app, screen, dsh);
  const panel = async () => {
    await reopenDshSettings(screen);
    await screen.getByRole('button', { name: '搜索与抓取策略' }).click();
    await screen.getByRole('tab', { name: '搜索选项' }).click();
  };
  const reading = () => screen.getByRole('tab', { name: '阅读选项' }).click();
  await panel();
  const initialSession = await screen.getByRole('switch', { name: session }).isChecked();
  await setSwitch(screen, session, !initialSession);
  await reading();
  const initialEmbed = await screen.getByRole('switch', { name: embed }).isChecked();
  await setSwitch(screen, embed, !initialEmbed);
  await saveSettings(screen);
  await browser.reload();
  await panel();
  expect(await screen.getByRole('switch', { name: session }).isChecked()).toBe(!initialSession);
  await setSwitch(screen, session, initialSession);
  await reading();
  expect(await screen.getByRole('switch', { name: embed }).isChecked()).toBe(!initialEmbed);
  await setSwitch(screen, embed, initialEmbed);
  await saveSettings(screen);
});
