import { expect } from 'e2e';
import { dshTest, openDshSettings } from './support/dsh.ts';

const agentMode = process.env.DSH_E2E_AGENT;
if (agentMode === 'record' || agentMode === 'replay') {
  dshTest('智能体定位公开阅读选项', { platforms: ['web'], tags: ['agent-journey'] }, async ({ app, agent, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    await screen.getByRole('button', { name: '搜索与抓取策略' }).click();
    await screen.getByRole('tab', { name: '搜索选项' }).click();
    const action = await agent.act('只点击一次“阅读选项”选项卡。不要修改任何设置。', { maxSteps: 2, maxModelCalls: 4 });
    const toggle = screen.getByRole('switch', { name: /^通过 FxEmbed 读取 X 公开帖子$/u });
    await expect(toggle).toBeVisible();
    expect(await toggle.isChecked()).toBe(false);
    if (agentMode === 'replay') expect(action.modelCalls).toBe(0);
    else await agent.assert('当前是阅读选项页面，用户可以找到通过 FxEmbed 读取 X 公开帖子的开关。');
  });
}

if (agentMode === 'live') {
  dshTest('真实模型定位公开阅读选项', { platforms: ['web'], tags: ['agent-journey'] }, async ({ app, agent, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    const searchTab = screen.getByRole('tab', { name: '搜索选项' });
    if (!(await searchTab.isVisible().catch(() => false))) {
      await screen.getByRole('button', { name: '搜索与抓取策略' }).click();
    }
    await searchTab.click();
    const action = await agent.act(
      '当前页面打开后先点开“搜索与抓取策略”面板，然后只点击一次“阅读选项”选项卡。不要点击任何开关或保存按钮，不要修改任何设置。',
      { maxSteps: 6, maxModelCalls: 8 },
    );
    expect(action.modelCalls).toBeGreaterThan(0);
    const toggle = screen.getByRole('switch', { name: /^通过 FxEmbed 读取 X 公开帖子$/u });
    await expect(toggle).toBeVisible();
    expect(await toggle.isChecked()).toBe(false);
    await agent.assert('当前是阅读选项页面，能看到通过 FxEmbed 读取 X 公开帖子的开关，且它处于关闭状态。');
  });
}
