import { statSync as fs_stat, closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, secrets } from 'e2e';
import type { Screen } from 'e2e';
import type { Browser, WebApp } from '@e2e-dev/web';
import { dismissDialogs, openDsh } from './dsh.ts';
import type { DshSession } from './dsh.ts';
import type { MockModel } from './mock-model.ts';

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
  const lockPath = join(dsh.profileDir, '.e2e-model-config.lock');
  await openDsh(app, screen, dsh);
  let lockFd: number | undefined;
  const deadline = Date.now() + 150_000;
  while (lockFd === undefined) {
    try {
      lockFd = openSync(lockPath, 'wx');
    } catch {
      try {
        const statAge = Date.now() - Number(fs_stat(lockPath).mtimeMs);
        if (statAge > 180_000) unlinkSync(lockPath);
      } catch {}
      if (Date.now() > deadline) throw new Error('timed out waiting for mock model configuration lock');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  try {
    let patch = readFileSync(patchPath, 'utf8');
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
      await panel.waitFor({ state: 'hidden', timeout: 30_000 });
      await expect.poll(async () => /["']?e2e-dsh["']?:/u.test(readFileSync(patchPath, 'utf8'))).toBe(true);
      patch = readFileSync(patchPath, 'utf8');
    }
    if (!/apiKeyEnv:\s*["']?E2E_DSH_API_KEY["']?/u.test(patch)) {
      throw new Error('mock model provider was saved without apiKeyEnv');
    }
    const updated = patch.replace(/baseURL:\s*["']?http:\/\/127\.0\.0\.1:\d+\/v1["']?/u, `baseURL: ${mock.origin}/v1`);
    if (updated === patch && !patch.includes(`${mock.origin}/v1`)) {
      throw new Error('mock model base URL was not saved in the DSH profile');
    }
    if (updated !== patch) writeFileSync(patchPath, updated, 'utf8');
    if (patch !== updated || !(await isModelSelected(screen))) {
      await browser.reload();
      await dismissDialogs(screen);
    }
  } finally {
    closeSync(lockFd);
    unlinkSync(lockPath);
  }
}

async function isModelSelected(screen: Screen): Promise<boolean> {
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u });
  await modelButton.waitFor();
  const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
  if (await selected.isVisible()) return true;
  await modelButton.click();
  await screen.getByRole('menuitemradio', { name: /^E2E Flash$/u }).click();
  await expect(selected).toBeVisible();
  return true;
}

export async function runDshToolTask({ app, dsh, screen, task }: { app: WebApp; dsh: DshSession; screen: Screen; task: string }) {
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
  const input = screen.getByRole('textbox', { name: /描述你想要构建的内容|Describe what you want/u });
  await input.fill(task);
  const send = screen.getByRole('button', { name: /^(发送消息|Send message)$/u });
  await expect(send).toBeEnabled();
  await send.click();
  const trajectory = screen.getByRole('tab', { name: /^(轨迹|Trajectory)$/u });
  await trajectory.waitFor();
  await trajectory.click();
}
