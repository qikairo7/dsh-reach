import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { expect } from 'e2e';
import type { Screen } from 'e2e';
import { test } from '@e2e-dev/web';

const outputDir = resolve(import.meta.dirname, '../../.e2e');

export type DshSession = {
  loginUrl: string;
  origin: string;
  profileDir: string;
  modelPort?: number;
  dshVersion?: string;
};

function sessionOf(value: unknown): DshSession {
  if (value === null || typeof value !== 'object' || !('loginUrl' in value) || !('origin' in value) || !('profileDir' in value)) {
    throw new Error('isolated DSH session is incomplete');
  }
  const { loginUrl, origin, profileDir } = value;
  if (typeof loginUrl !== 'string' || typeof origin !== 'string' || typeof profileDir !== 'string') {
    throw new Error('isolated DSH session is incomplete');
  }
  const login = new URL(loginUrl);
  if (login.origin !== origin || !['127.0.0.1', 'localhost', '[::1]'].includes(login.hostname)) {
    throw new Error('isolated DSH session must use a loopback origin');
  }
  const profileRelative = relative(tmpdir(), profileDir);
  if (profileRelative === '' || profileRelative.startsWith('..') || isAbsolute(profileRelative)) {
    throw new Error('isolated DSH profile must be below the system temporary directory');
  }
  const version = 'dshVersion' in value && typeof value.dshVersion === 'string' ? value.dshVersion : undefined;
  if (!('modelPort' in value)) return { loginUrl, origin, profileDir, ...(version === undefined ? {} : { dshVersion: version }) };
  const { modelPort } = value;
  if (typeof modelPort !== 'number' || !Number.isInteger(modelPort) || modelPort < 1 || modelPort > 65535)
    throw new Error('Invalid mock model port');
  return { loginUrl, origin, profileDir, modelPort, ...(version === undefined ? {} : { dshVersion: version }) };
}

const baseDshTest = test.extend<{ dsh: DshSession }>({
  dsh: async ({ app: _app }, use) => {
    const sessionPath = process.env.DSH_E2E_SESSION_FILE ?? join(outputDir, 'dsh-session.json');
    let session: DshSession | undefined;
    await expect
      .poll(
        async () => {
          try {
            session = sessionOf(JSON.parse(await readFile(sessionPath, 'utf8')));
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    if (session === undefined) throw new Error('isolated DSH session was not read');
    const previous = process.env.MOCK_MODEL_PORT;
    if (session.modelPort !== undefined) process.env.MOCK_MODEL_PORT = String(session.modelPort);
    try {
      await use(session);
    } finally {
      if (previous === undefined) delete process.env.MOCK_MODEL_PORT;
      else process.env.MOCK_MODEL_PORT = previous;
    }
  },
});

const baseDescribe = baseDshTest.describe;
const dshDescribe = (title: string, body: () => void) => baseDescribe(title, { platforms: ['web'] }, body);
export const dshTest = Object.assign(baseDshTest, { describe: dshDescribe });

async function settle(milliseconds: number) {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function redactLocalPaths(text: string) {
  return text
    .replace(/[A-Za-z]:\\[^\s"<>]+/gu, '<local-path>')
    .replace(/(?:\/tmp\/|\/home\/|\/Users\/|\/var\/folders\/)[^\s"<>]+/gu, '<local-path>');
}

export type AgentPreset = 'standard' | 'ptc';

export function agentPreset(dshVersion?: string): AgentPreset {
  const preset = process.env.DSH_E2E_PRESET ?? (dshVersion === '0.4.1-alpha.1' ? 'ptc' : 'standard');
  if (preset !== 'standard' && preset !== 'ptc') throw new Error(`Unexpected agent preset: ${preset}`);
  return preset;
}

const composerName = /描述你想要构建的内容|Describe what you want/u;
const presetName =
  /^(?:(?:Agent 预设：|会话模式：)?(?:标准模式|传统模式|智能体模式)|(?:Agent preset: |Session mode: )?(?:Standard mode|Legacy mode|Agent Mode))$/u;
const readinessNames: Record<AgentPreset, RegExp> = { standard: presetName, ptc: composerName };

export function readinessPattern(preset: AgentPreset) {
  return readinessNames[preset];
}

export function composerInput(screen: Screen) {
  return screen.getByRole('textbox', { name: readinessPattern('ptc') });
}

export function readinessControl(screen: Screen, preset: AgentPreset) {
  if (preset === 'ptc') return composerInput(screen);
  return screen.getByRole('button', { name: readinessPattern(preset) });
}

export class ReadinessTimeout extends Error {
  readonly preset: AgentPreset;
  readonly checks: number;
  readonly dialogs: number;
  readonly consecutive: number;

  constructor(preset: AgentPreset, checks: number, dialogs: number, consecutive: number) {
    const control = preset === 'ptc' ? 'PTC 会话输入框' : '预设模式控件';
    super(`DSH ${control}未就绪，关闭弹窗 ${dialogs} 次，检查控件 ${checks} 次，连续可见 ${consecutive} 次`);
    this.name = 'ReadinessTimeout';
    this.preset = preset;
    this.checks = checks;
    this.dialogs = dialogs;
    this.consecutive = consecutive;
  }
}

const activation = { timeout: 30_000 };
const onboarding = [
  { dialog: /^(预览版说明|Preview notes|Preview Notice)$/u, button: /^(继续|Continue)$/u, wait: undefined },
  { dialog: /^(开始使用|Getting started|Get started)$/u, button: /^(关闭|Close)$/u, wait: activation },
  { dialog: /^(添加一个 API Key 开始使用|Add an API key to get started)$/u, button: /^(稍后配置|Configure later)$/u, wait: activation },
];

async function dismissOneDialog(screen: Screen) {
  for (const labels of onboarding) {
    const dialog = screen.getByRole('dialog', { name: labels.dialog });
    if (!(await dialog.isVisible())) continue;
    const button = dialog.getByRole('button', { name: labels.button });
    await expect(button).toBeEnabled(labels.wait);
    await button.click();
    await expect(dialog).toBeHidden();
    return true;
  }
  return false;
}

const maxRounds = 150;
const requiredConsecutive = 2;

export async function dismissDialogs(screen: Screen, maxChecks = maxRounds, dshVersion?: string) {
  if (!Number.isSafeInteger(maxChecks) || maxChecks < requiredConsecutive || maxChecks > maxRounds)
    throw new Error(`Expected a readiness check limit between ${requiredConsecutive} and ${maxRounds}, got ${maxChecks}`);
  const preset = agentPreset(dshVersion);
  const control = readinessControl(screen, preset).first();
  let checks = 0;
  let dialogs = 0;
  let quiet = 0;
  while (checks < maxChecks && checks + dialogs < maxRounds) {
    if (await dismissOneDialog(screen)) {
      dialogs += 1;
      quiet = 0;
      await settle(200);
      continue;
    }
    const ready = await control.isVisible();
    checks += 1;
    quiet = ready ? quiet + 1 : 0;
    if (quiet >= requiredConsecutive) return;
    await settle(200);
  }
  throw new ReadinessTimeout(preset, checks, dialogs, quiet);
}

export async function openDsh(app: { open(path?: string): Promise<void> }, screen: Screen, session: DshSession) {
  await app.open(session.loginUrl);
  await screen
    .getByRole('button', { name: /^(插件|Plugins)$/u })
    .first()
    .waitFor();
  await dismissDialogs(screen, maxRounds, session.dshVersion);
  await screen
    .getByRole('button', { name: /^(插件|Plugins)$/u })
    .first()
    .waitFor();
}

export async function openDshSettings(app: { open(path?: string): Promise<void> }, screen: Screen, session: DshSession) {
  await openDsh(app, screen, session);
  await reopenDshSettings(screen);
}

export async function reopenDshSettings(screen: Screen) {
  const save = screen.getByRole('button', { name: /^(保存|Save)$/u }).first();
  const fast = screen.getByRole('tab', { name: /^(快速|Fast)$/u });
  if ((await fast.isVisible()) && (await save.isVisible())) return;
  await screen
    .getByRole('button', { name: /^(插件|Plugins)$/u })
    .first()
    .click();
  const legacyOpen = screen.getByRole('button', { name: /^(查看 DSH-Reach|View DSH-Reach)$/u });
  const workspace = screen.getByRole('navigation', { name: /^(插件导航|Plugin navigation)$/u });
  const workspaceEntry = workspace.getByRole('button', { name: /^DSH-Reach$/u }).first();
  const deadline = Date.now() + 30_000;
  let opened = false;
  while (Date.now() < deadline) {
    if (await workspaceEntry.isVisible()) {
      await workspaceEntry.click();
      opened = true;
      break;
    }
    if (await legacyOpen.isVisible()) {
      await legacyOpen.click();
      opened = true;
      break;
    }
    await settle(250);
  }
  if (!opened) {
    await legacyOpen.waitFor({ timeout: 5_000 });
    await legacyOpen.click();
  }
  await save.waitFor();
}

export async function selectService(screen: Screen, name: 'AnySearch' | 'Keenable') {
  await screen.getByRole('button', { name: new RegExp(`^${name}$`, 'u') }).click();
  await screen.getByRole('heading', { name: new RegExp(`^${name}$`, 'u') }).waitFor();
}

export async function setSwitch(screen: Screen, name: RegExp, checked: boolean) {
  const toggle = screen.getByRole('switch', { name });
  await toggle.waitFor();
  if ((await toggle.isChecked()) !== checked) {
    await toggle.click();
  }
}

export async function saveSettings(screen: Screen) {
  const save = screen.getByRole('button', { name: /^(保存|Save)$/u }).first();
  const canSave = await save
    .isVisible()
    .then((visible) => (visible ? save.isEnabled() : false))
    .catch(() => false);
  if (canSave) {
    await save.click();
    await expect
      .poll(
        async () => {
          try {
            const saving = await screen.getByRole('button', { name: /^(保存中…|Saving…)$/u }).count();
            const idle = screen.getByRole('button', { name: /^(保存|Save)$/u });
            if (saving > 0 || (await idle.count()) === 0) return false;
            return !(await idle.first().isEnabled());
          } catch {
            return false;
          }
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  }
}

async function writeEvidence(
  name: string,
  mock: { requests: unknown[] } | undefined,
  screen: { tree(): Promise<string> },
  browser: { title(): Promise<string>; locator(selector: string): { screenshot(label?: string): Promise<string> } },
) {
  const screenshotPath = await browser.locator('body').screenshot(name);
  let cursor = resolve(dirname(screenshotPath));
  let runRoot = join(outputDir, 'run');
  for (;;) {
    if (basename(cursor).toLowerCase() === 'results') {
      runRoot = dirname(cursor);
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const directory = join(runRoot, 'evidence');
  await mkdir(directory, { recursive: true });
  const screenshot = relative(runRoot, screenshotPath).replaceAll('\\', '/');
  const accessibility = redactLocalPaths(await screen.tree());
  const payload =
    mock === undefined
      ? { title: await browser.title(), screenshot, accessibility }
      : { requests: mock.requests, title: await browser.title(), screenshot, accessibility };
  await writeFile(join(directory, `${name}.json`), JSON.stringify(payload, null, 2), 'utf8');
}

export async function saveToolEvidence(
  name: string,
  mock: { requests: unknown[] },
  screen: { tree(): Promise<string> },
  browser: { title(): Promise<string>; locator(selector: string): { screenshot(label?: string): Promise<string> } },
) {
  await writeEvidence(name, mock, screen, browser);
}

function networkLogPath(): string {
  const configured = process.env.DSH_E2E_NETWORK_LOG;
  return configured !== undefined && configured !== '' ? configured : join(outputDir, 'network.jsonl');
}

export async function networkLogSize(): Promise<number> {
  try {
    return (await stat(networkLogPath())).size;
  } catch {
    return 0;
  }
}

export async function networkLogSince(offset: number): Promise<string> {
  try {
    const content = await readFile(networkLogPath(), 'utf8');
    return Buffer.from(content, 'utf8').subarray(offset).toString('utf8');
  } catch (error) {
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return '';
    throw error;
  }
}

export async function saveSettingsEvidence(
  name: string,
  screen: { tree(): Promise<string> },
  browser: { title(): Promise<string>; locator(selector: string): { screenshot(label?: string): Promise<string> } },
) {
  await writeEvidence(name, undefined, screen, browser);
}
