import { expect } from 'e2e';
import type { Screen } from 'e2e';
import type { WebApp } from '@e2e-dev/web';
import { composerInput, openDsh } from './dsh.ts';
import { startMockModel } from './mock-model.ts';
import type { DshSession } from './dsh.ts';
import type { MockModel } from './mock-model.ts';

let sharedMock: Promise<MockModel> | undefined;

export function acquireMockModel(): Promise<MockModel> {
  sharedMock ??= startMockModel().catch((error: unknown) => {
    sharedMock = undefined;
    throw error;
  });
  return sharedMock;
}

export async function closeSharedMockModel(): Promise<void> {
  const current = sharedMock;
  sharedMock = undefined;
  if (current !== undefined) {
    await current.then(
      (mock) => mock.close(),
      () => undefined,
    );
  }
}

export async function configureMockDshModel(options: { app: WebApp; dsh: DshSession; screen: Screen }) {
  const { app, screen, dsh } = options;
  await openDsh(app, screen, dsh);
  await selectMockModel(screen);
}

async function selectMockModel(screen: Screen): Promise<void> {
  const input = composerInput(screen).first();
  if (await input.isVisible().catch(() => false)) {
    const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u }).first();
    const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
    if (await selected.isVisible().catch(() => false)) return;
    await modelButton.click();
    const mockModel = screen.getByRole('menuitemradio', { name: /^E2E Flash$/u });
    await mockModel.click();
    return;
  }
  const workspacePicker = screen.getByRole('button', { name: /选择工作区|选择一个工作区|Select workspace/u }).first();
  const deadline = Date.now() + 20_000;
  let opened = false;
  while (!(await input.isVisible()) && Date.now() < deadline) {
    if (!opened && (await workspacePicker.isVisible())) {
      await workspacePicker.click();
      opened = true;
    }
    const defaultWorkspace = screen
      .getByRole('menuitemradio', { name: /默认工作区|Default workspace/u })
      .or(screen.getByRole('menuitem', { name: /默认工作区|Default workspace/u }))
      .first();
    if (await defaultWorkspace.isVisible().catch(() => false)) {
      await defaultWorkspace.click();
      opened = false;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await input.waitFor({ timeout: 30_000 });
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u }).first();
  await modelButton.waitFor();
  const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
  if (await selected.isVisible()) return;
  await modelButton.click();
  const mockModel = screen.getByRole('menuitemradio', { name: /^E2E Flash$/u });
  await mockModel.waitFor();
  await mockModel.click();
}

export async function runDshToolTask(options: { app: WebApp; dsh: DshSession; screen: Screen; task: string }) {
  const { screen, task } = options;
  await selectMockModel(screen);
  await screen
    .getByRole('button', { name: /^(新建会话|New session)$/u })
    .first()
    .click();
  const input = composerInput(screen);
  await expect(input).toHaveCount(1, { timeout: 30_000 });
  await expect(input).toBeVisible({ timeout: 30_000 });
  await input.fill(task);
  const send = screen.getByRole('button', { name: /^(发送消息|Send message)$/u });
  await expect(send).toBeEnabled();
  await send.click();
  const trajectory = screen.getByRole('tab', { name: /^(轨迹|Trajectory)$/u });
  await trajectory.waitFor();
  await trajectory.click();
}
