import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, secrets } from 'e2e';
import type { Screen, TestFixtures } from 'e2e';
import type { Browser, WebApp } from '@e2e-dev/web';
import { dismissDialogs, openDsh } from './dsh.ts';
import type { DshSession } from './dsh.ts';
import type { MockModel } from './mock-model.ts';

type Agent = TestFixtures['agent'];

export async function configureMockDshModel({
  app,
  browser,
  dsh,
  screen,
  mock,
}: {
  app: WebApp;
  browser: Browser;
  dsh: DshSession;
  screen: Screen;
  mock: MockModel;
}) {
  const patchPath = join(dsh.profileDir, 'cordis.patch.yml');
  await openDsh(app, screen, dsh);
  let patch = await readFile(patchPath, 'utf8');
  if (!/["']?e2e-dsh["']?:/u.test(patch)) {
    await screen.getByRole('button', { name: /^(账号菜单|Account menu)$/u }).click();
    await screen.getByRole('menuitem', { name: /^(设置|Settings)$/u }).click();
    const settings = screen.getByRole('dialog', { name: /^(设置|Settings)$/u });
    await settings.getByRole('button', { name: /^(模型|Models)$/u }).click();
    await screen.getByRole('button', { name: /添加模型提供商|Add model provider/u }).click();
    await screen.getByRole('tab', { name: /自定义模型 API|Custom model API/u }).click();
    const panel = screen.getByRole('tabpanel', { name: /自定义模型 API|Custom model API/u });
    await panel.getByRole('textbox', { name: /^Provider ID$/u }).fill('e2e-dsh');
    await panel.getByRole('textbox', { name: /^(显示名称|Display name)$/u }).fill('E2E Model');
    await panel.getByRole('textbox', { name: /^(API 地址|API URL|Base URL)$/u }).fill('http://127.0.0.1:1/v1');
    await panel.getByRole('textbox', { name: /^(API 密钥|API key)$/u }).fill(secrets.get('E2E_DSH_API_KEY'));
    await panel
      .getByRole('button', { name: /^添加模型$/u })
      .last()
      .click();
    await panel.getByRole('textbox', { name: /^(模型 ID 1|Model ID 1)$/u }).fill('e2e-mock-model');
    await panel.getByRole('textbox', { name: /^(显示名称 1|Display name 1)$/u }).fill('E2E Flash');
    await panel.getByRole('textbox', { name: /^(上下文窗口 1|Context window 1)$/u }).fill('131072');
    await panel.getByRole('textbox', { name: /^(最大输出 token 数 1|Max output tokens 1)$/u }).fill('8192');
    await panel.getByRole('button', { name: /创建提供商|Create provider/u }).click();
    await expect(panel).toBeHidden();
    await expect.poll(async () => /["']?e2e-dsh["']?:/u.test(await readFile(patchPath, 'utf8'))).toBe(true);
    patch = await readFile(patchPath, 'utf8');
  }
  const providerSaved = /["']?e2e-dsh["']?:/u.test(patch);
  const credentialSaved = /apiKeyEnv:\s*["']?E2E_DSH_API_KEY["']?/u.test(patch);
  if (!providerSaved || !credentialSaved) {
    throw new Error(`DSH did not save the mock provider: provider=${String(providerSaved)}, credential=${String(credentialSaved)}`);
  }
  const updated = patch.replace(/baseURL:\s*["']?http:\/\/127\.0\.0\.1:\d+\/v1["']?/u, `baseURL: ${mock.origin}/v1`);
  if (updated === patch && !patch.includes(`${mock.origin}/v1`)) {
    throw new Error('mock model base URL was not saved in the DSH profile');
  }
  if (updated !== patch) await writeFile(patchPath, updated, 'utf8');
  await browser.reload();
  await dismissDialogs(screen);
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u });
  await modelButton.waitFor();
  const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
  if (!(await selected.isVisible())) {
    await modelButton.click();
    await screen.getByRole('menuitemradio', { name: /^E2E Flash$/u }).click();
  }
}

export async function runDshToolTask({
  agent,
  app,
  dsh,
  screen,
  task,
}: {
  agent: Agent;
  app: WebApp;
  dsh: DshSession;
  screen: Screen;
  task: string;
}) {
  await openDsh(app, screen, dsh);
  await screen
    .getByRole('button', { name: /^(新建会话|New session)$/u })
    .first()
    .click();
  await screen.getByRole('textbox', { name: /描述你想要构建的内容|Describe what you want/u }).waitFor();
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u });
  await modelButton.waitFor();
  const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
  if (!(await selected.isVisible())) {
    await modelButton.click();
    await screen.getByRole('menuitemradio', { name: /^E2E Flash$/u }).click();
  }
  await agent.act('在当前输入框输入并发送任务“{task}”。', { params: { task } });
  const trajectory = screen.getByRole('tab', { name: /^(轨迹|Trajectory)$/u });
  await trajectory.waitFor();
  await trajectory.click();
}

export async function runDeterministicToolTask({
  app,
  screen,
  dsh,
  mock,
  task,
  toolCalls = 1,
}: {
  app: WebApp;
  screen: Screen;
  dsh: DshSession;
  mock: MockModel;
  task: string;
  toolCalls?: number;
}) {
  await openDsh(app, screen, dsh);
  await screen
    .getByRole('button', { name: /^(新建会话|New session)$/u })
    .first()
    .click();
  const input = screen.getByRole('textbox', { name: /描述你想要构建的内容|Describe what you want/u });
  await input.waitFor();
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u });
  await modelButton.waitFor();
  const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
  if (!(await selected.isVisible())) {
    await modelButton.click();
    await screen.getByRole('menuitemradio', { name: /^E2E Flash$/u }).click();
  }
  await input.fill(task);
  const send = screen.getByRole('button', { name: /^(发送消息|Send message)$/u });
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => mock.requests.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(toolCalls + 1);
  const trajectory = screen.getByRole('tab', { name: /^(轨迹|Trajectory)$/u });
  await trajectory.waitFor();
  await trajectory.click();
}
