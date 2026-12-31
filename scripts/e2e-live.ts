import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { LIVE_DESKTOP_PORT, modelPatchYaml, ownsActivePointer, resolveMagpieConnection, type E2eModelMode } from '../config/e2e-agent.ts';
import { packPluginOnce } from './e2e-cli.ts';
import { reserveModelPort, startIsolatedHost, type IsolatedHost } from './e2e-host.ts';

export type LivePlan = {
  readonly mode: E2eModelMode;
  readonly port: number;
  readonly slot: number;
  readonly modelId: string;
  readonly baseURL: string;
  readonly searchProviders: readonly string[];
  readonly timeoutMs: number;
  readonly preflightOnly: boolean;
  readonly help: boolean;
  readonly credentialEnv: Readonly<Record<string, string>>;
};

const SEARCH_CREDENTIAL_KEYS = ['anysearch', 'tavily', 'exa', 'keenable', 'firecrawl', 'zhihu', 'crawl4ai', 'tinyfish'] as const;

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const usageText = [
  '用法：node scripts/e2e-live.ts [--model mock|magpie] [--port 端口] [--slot 槽位] [--search 来源,逗号分隔] [--timeout-ms 毫秒] [--preflight]',
  '--model mock：隔离 DSH 宿主使用本地 mock 模型（零模型费用），挂载网络 fixture。',
  '--model magpie：隔离 DSH 宿主使用 magpie auto/minimax-m3.1-flash（消耗模型 token），搜索与提取走真实公网请求。',
  '--search anysearch,tavily：把搜索优先来源锁定到指定来源。',
].join('\n');

function positiveInt(raw: string, label: string, min: number, max: number): number {
  if (!/^\d+$/u.test(raw)) throw new Error(`${label} 必须是整数，当前收到 ${raw}`);
  const value = Number(raw);
  if (value < min || value > max) throw new Error(`${label} 必须在 ${min} 到 ${max} 之间，当前收到 ${raw}`);
  return value;
}

function parseSearchProviders(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  for (const id of list) {
    if (!/^[a-z0-9-]+$/u.test(id)) throw new Error(`--search 来源 id 非法：${id}；修法：使用小写字母、数字或连字符的来源名`);
  }
  return [...new Set(list)];
}

function localOverrides(): NodeJS.ProcessEnv {
  const file = resolve(root, '.env.e2e.local');
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
}

function pickCredentials(mode: E2eModelMode, searchProviders: readonly string[], source: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  if (mode === 'magpie') {
    const key = source.MAGPIE_API_KEY?.trim() ?? '';
    if (!key) throw new Error('缺少 MAGPIE_API_KEY；修法：在当前 shell 设置 MAGPIE_API_KEY 后重跑（值只走环境变量，不落盘不打印）');
    result.MAGPIE_API_KEY = key;
  }
  for (const provider of searchProviders) {
    if (!(SEARCH_CREDENTIAL_KEYS as readonly string[]).includes(provider)) continue;
    const keyName = `${provider.toUpperCase()}_API_KEY`;
    const value = source[keyName]?.trim();
    if (value) result[keyName] = value;
  }
  return result;
}

export function buildLivePlan(argv: readonly string[], env: NodeJS.ProcessEnv, local: NodeJS.ProcessEnv = {}): LivePlan {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      model: { type: 'string', default: 'mock' },
      port: { type: 'string', default: String(LIVE_DESKTOP_PORT) },
      slot: { type: 'string', default: '48' },
      search: { type: 'string' },
      'timeout-ms': { type: 'string', default: String(30 * 60 * 1000) },
      preflight: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  const mode = values.model;
  if (mode !== 'mock' && mode !== 'magpie') {
    throw new Error(`--model 只接受 mock 或 magpie，当前收到 ${String(mode)}`);
  }
  const slot = positiveInt(values.slot ?? '48', '--slot', 32, 64);
  const port = positiveInt(values.port ?? String(LIVE_DESKTOP_PORT), '--port', 1024, 65535);
  const timeoutMs = positiveInt(values['timeout-ms'] ?? '1800000', '--timeout-ms', 60_000, 2 * 60 * 60 * 1000);
  const searchProviders = parseSearchProviders(values.search);
  const connection = mode === 'magpie' ? resolveMagpieConnection(env, local) : undefined;
  return {
    mode,
    port,
    slot,
    modelId: connection?.model ?? 'e2e-mock-model',
    baseURL: connection?.baseURL ?? 'http://127.0.0.1:0/v1',
    searchProviders,
    timeoutMs,
    preflightOnly: values.preflight === true,
    help: values.help === true,
    credentialEnv: pickCredentials(mode, searchProviders, env),
  };
}

function writeModelPatch(plan: LivePlan): string {
  const patchDir = resolve(root, '.e2e', `live-host-p${plan.slot}`);
  mkdirSync(patchDir, { recursive: true });
  const patchPath = join(patchDir, 'model-patch.yml');
  writeFileSync(
    patchPath,
    modelPatchYaml({
      model: plan.mode,
      modelId: plan.modelId,
      baseURL: plan.baseURL,
      searchProviders: plan.searchProviders,
    }),
    { encoding: 'utf8', mode: 0o600 },
  );
  return patchPath;
}

async function isHttpPortOpen(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code !== 'ECONNREFUSED';
  }
}

async function main(): Promise<void> {
  const env = process.env;
  const plan = buildLivePlan(process.argv.slice(2), env, localOverrides());
  if (plan.help) {
    console.log(usageText);
    return;
  }
  if (plan.preflightOnly) {
    console.log(
      `preflight ok mode=${plan.mode} port=${plan.port} model=${plan.modelId} search=${plan.searchProviders.join(',') || 'default'} credentialKeys=${Object.keys(plan.credentialEnv).sort().join(',') || 'none'}`,
    );
    return;
  }
  process.env.E2E_TELEMETRY_DISABLED = '1';
  const controller = new AbortController();
  let mock: Awaited<ReturnType<typeof import('../tests/support/mock-model.ts').startMockModel>> | undefined;
  let host: IsolatedHost | undefined;
  let stopping = false;
  let cleaned = false;
  const state: { timer?: NodeJS.Timeout } = {};
  const stopAll = async (exitCode: number): Promise<void> => {
    if (stopping) return;
    stopping = true;
    if (state.timer !== undefined) clearTimeout(state.timer);
    const errors: string[] = [];
    if (mock !== undefined) {
      await mock.close().catch((error: unknown) => errors.push(error instanceof Error ? error.message : String(error)));
    }
    if (host !== undefined) {
      await host.stop().catch((error: unknown) => errors.push(error instanceof Error ? error.message : String(error)));
    }
    cleaned = errors.length === 0;
    process.exitCode = errors.length > 0 || exitCode !== 0 ? 1 : 0;
    if (errors.length > 0) console.error(`cleanup failed: ${errors.join(' | ')}`);
  };
  const requestStop = (code = 0): void => {
    controller.abort();
    void stopAll(code);
  };
  state.timer = setTimeout(() => requestStop(0), plan.timeoutMs);
  state.timer.unref();
  process.on('SIGINT', () => requestStop(0));
  process.on('SIGTERM', () => requestStop(0));
  process.stdin.on('data', () => requestStop(0));
  if (process.stdin.isTTY) process.stdin.resume();

  try {
    const modelPort =
      plan.mode === 'mock'
        ? await reserveModelPort()
        : (() => {
            const parsed = new URL(plan.baseURL);
            return parsed.port ? Number(parsed.port) : 3425;
          })();
    if (plan.mode === 'mock') {
      process.env.MOCK_MODEL_PORT = String(modelPort);
      const { startMockModel } = await import('../tests/support/mock-model.ts');
      mock = await startMockModel();
      process.env.DSH_E2E_NETWORK_FIXTURE = '1';
      process.env.DSH_E2E_HOST_NODE_OPTIONS = '--import ' + pathToFileURL(resolve(root, 'tests/support/network-fixture.ts')).href;
    } else {
      delete process.env.DSH_E2E_NETWORK_FIXTURE;
      delete process.env.DSH_E2E_HOST_NODE_OPTIONS;
      delete process.env.NODE_V8_COVERAGE;
      delete process.env.DSH_E2E_COV_DIR;
    }
    if (await isHttpPortOpen(plan.port)) {
      throw new Error(`端口 ${plan.port} 已被占用；修法：用 --port 换一个空闲端口，或先停止占用该端口的实例`);
    }
    const publicSessionPath = resolve(root, '.e2e', `live-session-s${plan.slot}.json`);
    const tarball = await packPluginOnce(controller.signal);
    host = await startIsolatedHost({
      slot: plan.slot,
      port: plan.port,
      modelPort,
      packagePath: tarball,
      publicSessionPath,
      modelPatchPath: writeModelPatch(plan),
      hostCredentialEnv: plan.credentialEnv,
      signal: controller.signal,
      ...(plan.mode === 'mock' ? { networkLogPath: resolve(root, '.e2e', `live-network-s${plan.slot}.jsonl`) } : {}),
      forwardEnvKeys: Object.keys(plan.credentialEnv),
    });
    const controlPath = resolve(root, '.e2e', `live-control-s${plan.slot}.json`);
    const activePointerPath = resolve(root, '.e2e', 'active-live-session.json');
    writeFileSync(
      controlPath,
      JSON.stringify({ mode: plan.mode, origin: host.origin, publicSessionPath, internalSessionPath: host.sessionPath }) + '\n',
      { encoding: 'utf8', mode: 0o600 },
    );
    writeFileSync(activePointerPath, JSON.stringify({ sessionFile: publicSessionPath }) + '\n', { encoding: 'utf8', mode: 0o600 });
    console.log(`READY mode=${plan.mode} model=${plan.modelId} origin=${host.origin} session=${publicSessionPath} control=${controlPath}`);
    await new Promise<void>((resolveDone) => {
      if (controller.signal.aborted) {
        resolveDone();
        return;
      }
      controller.signal.addEventListener('abort', () => resolveDone(), { once: true });
    });
    await stopAll(0);
    if (cleaned && (process.exitCode ?? 0) === 0) {
      rmSyncSafe(controlPath);
      if (ownsActivePointer(activePointerPath, publicSessionPath)) rmSyncSafe(activePointerPath);
    } else console.error(`宿主或模型清理未确认成功，保留控制与清理句柄：${controlPath}`);
  } catch (error) {
    await stopAll(1);
    console.error(
      `启动或运行异常，已尝试清理；若宿主未退出且 .e2e/live-control-s${plan.slot}.json 存在，请用其中的 internalSessionPath 重跑 --teardown`,
    );
    throw error;
  }
}

function rmSyncSafe(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    void 0;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main().catch((error: unknown) => {
    console.error(`e2e-live 失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
