import { expect } from 'e2e';
import { dshTest, openDshSettings } from './support/dsh.ts';

const agentMode = process.env.DSH_E2E_AGENT;
if (agentMode === 'record' || agentMode === 'replay') {
  dshTest('智能体定位 X 公开阅读开关', { platforms: ['web'], tags: ['agent-journey'] }, async ({ app, agent, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    const action = await agent.act(
      '在当前设置页服务列表中只点击一次“X (Twitter)”服务条目。不要修改任何设置，不要点击任何开关或保存按钮。',
      { maxSteps: 3, maxModelCalls: 4 },
    );
    const toggle = screen.getByRole('switch', { name: /^通过 FxEmbed 读取 X 公开帖子$/u });
    await expect(toggle).toBeVisible();
    expect(await toggle.isChecked()).toBe(false);
    if (agentMode === 'replay') expect(action.modelCalls).toBe(0);
    else await agent.assert('当前已打开 X (Twitter) 服务卡片，能看到通过 FxEmbed 读取 X 公开帖子的开关。');
  });
}

if (agentMode === 'live') {
  dshTest('真实模型定位 X 公开阅读开关', { platforms: ['web'], tags: ['agent-journey'] }, async ({ app, agent, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    const action = await agent.act(
      '请在当前 DSH-Reach 设置页的服务列表中打开“X (Twitter)”服务卡片，让用户能看到“通过 FxEmbed 读取 X 公开帖子”开关。不要点击任何开关或保存按钮，不要修改任何设置。',
      { maxSteps: 6, maxModelCalls: 8 },
    );
    expect(action.modelCalls).toBeGreaterThan(0);
    const toggle = screen.getByRole('switch', { name: /^通过 FxEmbed 读取 X 公开帖子$/u });
    await expect(toggle).toBeVisible();
    expect(await toggle.isChecked()).toBe(false);
    await agent.assert('当前打开了 X (Twitter) 服务卡片，能看到通过 FxEmbed 读取 X 公开帖子的开关，且它处于关闭状态。');
  });
}
