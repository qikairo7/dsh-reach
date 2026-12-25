import { expect } from 'e2e';
import type { Screen } from 'e2e';
import type { WebApp } from '@e2e-dev/web';
import { openDsh } from './dsh.ts';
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
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u });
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
  await screen.getByRole('textbox', { name: /描述你想要构建的内容|Describe what you want/u }).waitFor();
  const modelButton = screen.getByRole('button', { name: /选择模型|Select model/u });
  await modelButton.waitFor();
  const selected = screen.getByRole('button', { name: /选择模型，当前 E2E Flash|Select model, current E2E Flash/u });
  if (!(await selected.isVisible())) {
    await modelButton.click();
    const mockModel = screen.getByRole('menuitemradio', { name: /^E2E Flash$/u });
    await mockModel.waitFor();
    await mockModel.click();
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
