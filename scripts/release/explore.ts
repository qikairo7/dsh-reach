import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { e2eCli, packPluginOnce } from '../e2e-cli.ts';
import { reserveModelPort, startIsolatedHost, type IsolatedHost } from '../e2e-host.ts';
import { modelPatchYaml } from '../../config/e2e-agent.ts';
import type { MockModel } from '../../tests/support/mock-model.ts';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

function writeReport(lines: string[]) {
  const outDir = resolve(root, '.e2e', 'release-explore');
  mkdirSync(outDir, { recursive: true });
  const reportPath = joinPath(outDir, 'REPORT.md');
  writeFileSync(reportPath, lines.join('\n') + '\n', 'utf8');
  return reportPath;
}

function joinPath(...parts: string[]) {
  return parts.join(process.platform === 'win32' ? '\\' : '/');
}

async function main() {
  const apiKey = process.env.EXPLORE_MODEL_API_KEY?.trim() ?? '';
  const baseURL = process.env.EXPLORE_MODEL_BASE_URL?.trim() ?? '';
  const model = process.env.EXPLORE_MODEL_NAME?.trim() ?? '';
  const lines = [`# 发版前探索测试报告`, '', `时间：${new Date().toISOString()}`, `模型：${model || '未配置'}`];
  if (!apiKey || !baseURL || !model) {
    writeReport([...lines, '', '缺少探索模型配置（ANTDIGITAL_API_KEY / ANTDIGITAL_BASE_URL / ANTDIGITAL_MODEL），跳过探索。']);
    console.log('release-explore skipped: missing model credentials');
    return;
  }
  const controller = new AbortController();
  let host: IsolatedHost | undefined;
  let mock: MockModel | undefined;
  try {
    process.env.E2E_TELEMETRY_DISABLED = '1';
    process.env.DSH_E2E_NETWORK_FIXTURE = '1';
    process.env.MOCK_MODEL_PORT = String(await reserveModelPort());
    process.env.DSH_E2E_HOST_NODE_OPTIONS = '--import ' + pathToFileURL(resolve(root, 'tests/support/network-fixture.ts')).href;
    const { startMockModel } = await import('../../tests/support/mock-model.ts');
    mock = await startMockModel();
    const tarball = await packPluginOnce(controller.signal);
    const patchDir = resolve(root, '.e2e', 'explore-host');
    mkdirSync(patchDir, { recursive: true });
    const patchPath = resolve(patchDir, 'model-patch.yml');
    writeFileSync(
      patchPath,
      modelPatchYaml({ model: 'mock', modelId: 'e2e-mock-model', baseURL: 'http://127.0.0.1:0/v1', searchProviders: ['anysearch'] }),
      'utf8',
    );
    host = await startIsolatedHost({
      slot: 21,
      modelPort: Number(process.env.MOCK_MODEL_PORT),
      packagePath: tarball,
      modelPatchPath: patchPath,
      publicSessionPath: resolve(root, '.e2e', 'explore-session.json'),
      signal: controller.signal,
    });
    const sessionData = JSON.parse(readFileSync(host.publicSessionPath, 'utf8')) as { loginUrl?: string };
    const loginUrl = typeof sessionData.loginUrl === 'string' ? sessionData.loginUrl : host.origin;
    const goal = `你是 DSH-Reach 插件的真实用户。本机隔离宿主的认证入口链接是 ${loginUrl}，请第一步先在浏览器地址栏直接打开这个完整链接完成登录（它会自动完成配对，无需手动输入令牌）。登录后进入「插件/Plugins」页面找到 DSH-Reach 设置页，实际操作开关切换、修改数值并保存、刷新后验证持久化；然后在对话中输入包含 web_search 或 web_fetch 的任务触发工具调用，观察返回结果与调用批注。主动尝试边界输入和异常恢复，找出真实可复现的插件缺陷或令人困惑的行为并给出复现步骤。无需重复测试宿主的配对码流程。`;
    const result = spawnSync(
      process.execPath,
      [e2eCli, 'explore', goal, '--target', 'desktop', '--max-steps', '25', '--output', '.e2e/release-explore/runs'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 20 * 60 * 1000,
        windowsHide: true,
        env: {
          ...process.env,
          CI: 'true',
          GITHUB_ACTIONS: 'true',
          DSH_E2E_DESKTOP_URL: host.origin,
          DSH_E2E_SESSION_FILE: host.publicSessionPath,
        },
      },
    );
    lines.push(
      '',
      `探索执行退出码：${result.status ?? -1}`,
      '',
      '## 执行日志摘要',
      '',
      '```text',
      (result.stdout ?? '').replaceAll(loginUrl, '[login-url]').slice(-12000),
      '```',
    );
    if (result.stderr)
      lines.push('', '## stderr 摘要', '', '```text', result.stderr.replaceAll(loginUrl, '[login-url]').slice(-4000), '```');
    const reportJsonPath = resolve(root, '.e2e/release-explore/runs/report.json');
    if (existsSync(reportJsonPath)) {
      const runReport = JSON.parse(readFileSync(reportJsonPath, 'utf8')) as { run?: { explore?: unknown } };
      lines.push('', '## 结构化探索结论', '', '```json', JSON.stringify(runReport.run?.explore ?? null, null, 2), '```');
    }
  } catch (error) {
    lines.push('', '探索宿主启动或运行异常（仅记录，不阻断发布）：', '', String(error instanceof Error ? error.message : error));
  } finally {
    if (mock) await mock.close().catch(() => undefined);
    if (host) await host.stop().catch(() => undefined);
  }
  const reportPath = writeReport(lines);
  console.log(`release-explore report written: ${reportPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 0;
});
