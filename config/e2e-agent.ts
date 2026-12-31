import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { stringify } from 'yaml';
import type { E2EConfig } from 'e2e';

export type E2eModelMode = 'mock' | 'magpie';
export type AgentRuntimeEnv = { readonly [key: string]: string | undefined };

export const DEFAULT_MAGPIE_PORT = 3425;
export const DEFAULT_MAGPIE_MODEL = 'auto/minimax-m3.1-flash';
export const DEFAULT_DESKTOP_ORIGIN = 'http://127.0.0.1:19317';
export const DEFAULT_MAGPIE_MODEL_PATCH_FILE = 'model-magpie.patch.yml';
export const LIVE_DESKTOP_PORT = 19437;

export function isCiEnv(env: AgentRuntimeEnv): boolean {
  return env.GITHUB_ACTIONS === 'true' || !['', 'false', '0'].includes((env.CI ?? '').trim().toLowerCase());
}

export function readLocalE2eEnv(env: AgentRuntimeEnv, localFile: string | URL): NodeJS.ProcessEnv {
  if (isCiEnv(env) || !existsSync(localFile)) return {};
  return parseEnv(readFileSync(localFile, 'utf8'));
}

function loopbackUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export function resolveMagpieConnection(
  env: AgentRuntimeEnv,
  local: Readonly<Record<string, string | undefined>> = {},
): { port: number; baseURL: string; model: string } {
  const rawPort = env.E2E_MAGPIE_PORT ?? local.E2E_MAGPIE_PORT ?? String(DEFAULT_MAGPIE_PORT);
  if (!/^\d+$/u.test(rawPort)) {
    throw new Error(`E2E_MAGPIE_PORT 必须是 1 到 65535 的整数，当前值无效；修法：export E2E_MAGPIE_PORT=${DEFAULT_MAGPIE_PORT} 后重试`);
  }
  const port = Number(rawPort);
  if (port < 1 || port > 65535) {
    throw new Error(`E2E_MAGPIE_PORT 超出范围（${rawPort}）；修法：改成 1 到 65535 的端口，默认 ${DEFAULT_MAGPIE_PORT}`);
  }
  const model = (env.E2E_MAGPIE_MODEL ?? local.E2E_MAGPIE_MODEL ?? DEFAULT_MAGPIE_MODEL).trim();
  if (!model) {
    throw new Error(`E2E_MAGPIE_MODEL 不能为空；修法：export E2E_MAGPIE_MODEL=${DEFAULT_MAGPIE_MODEL}`);
  }
  return { port, baseURL: `http://127.0.0.1:${port}/v1`, model };
}

export function allowsLiveModel(env: AgentRuntimeEnv, argv: readonly string[]): boolean {
  if (env.DSH_E2E_AGENT === 'live' || env.DSH_E2E_AGENT === 'record') return true;
  const subcommand = argv[0];
  return subcommand === 'explore' || subcommand === 'mcp';
}

export function localAgents(
  env: AgentRuntimeEnv,
  localFile: string | URL,
  argv: readonly string[] = process.argv.slice(2),
  projectRoot?: string,
): NonNullable<E2EConfig['agents']> {
  const exploreKey = env.EXPLORE_MODEL_API_KEY?.trim() ?? '';
  const exploreBase = env.EXPLORE_MODEL_BASE_URL?.trim() ?? '';
  const exploreModel = env.EXPLORE_MODEL_NAME?.trim() ?? '';
  if (exploreKey && exploreBase && exploreModel && (argv[0] === 'explore' || argv.includes('explore'))) {
    const client = createOpenAICompatible({ name: 'release-explore', baseURL: exploreBase, apiKey: exploreKey });
    return { default: { model: client.chatModel(exploreModel) } };
  }
  const replay = env.DSH_E2E_AGENT === 'replay';
  const local = readLocalE2eEnv(env, localFile);
  if (isCiEnv(env) && !replay) return {};
  const agentMode = allowsLiveModel(env, argv);
  if (!replay && !agentMode) return {};
  const { baseURL, model } = resolveMagpieConnection(env, local);
  const apiKey = replay
    ? 'offline-replay'
    : env.MAGPIE_API_KEY?.trim() || local.MAGPIE_API_KEY?.trim() || (isCiEnv(env) ? '' : 'local-loopback');
  if (!apiKey) return {};
  const token = isolatedSessionToken({ ...process.env, ...env }, projectRoot);
  let remaining = 40;
  const magpie = createOpenAICompatible({
    name: 'magpie',
    baseURL,
    apiKey,
    fetch: async (input, init) => {
      if (replay) throw new Error('Offline replay requires a matching recording');
      if (!agentMode) {
        throw new Error('E2E agent model disabled for deterministic runs: 运行智能体测试请设置 DSH_E2E_AGENT=live，探索请用 e2e explore');
      }
      if (remaining-- <= 0) throw new Error('E2E model request limit reached');
      if (typeof init?.body !== 'string') throw new Error('Unsupported E2E model payload');
      const body = JSON.stringify(JSON.parse(init.body), (_name, value: unknown) => {
        if (typeof value !== 'string') return value;
        const text = token ? value.replaceAll(token, '[session]') : value;
        return text.replace(/(?:\b[a-z]:[\\/]|\/(?:Users|home|tmp)\/)[^\s"<>]+/giu, '[local]');
      });
      if (/bearer\s+[a-z0-9._~-]{24,}|[A-Z]:[\\/]+Users[\\/]+[^\\/]+[\\/]/iu.test(body)) throw new Error('Unsafe E2E observation');
      return fetch(input, { ...init, body, redirect: 'error' });
    },
  });
  return { default: { model: magpie.chatModel(model) } };
}

function sessionFilePath(env: AgentRuntimeEnv, projectRoot?: string): string {
  const configured = env.DSH_E2E_SESSION_FILE?.trim();
  const rootDir = projectRoot ?? process.cwd();
  if (configured) return resolve(rootDir, configured);
  const pointerFile = resolve(rootDir, '.e2e/active-live-session.json');
  if (existsSync(pointerFile)) {
    try {
      const pointer: unknown = JSON.parse(readFileSync(pointerFile, 'utf8'));
      if (pointer && typeof pointer === 'object' && 'sessionFile' in pointer && typeof pointer.sessionFile === 'string') {
        const candidate = resolve(rootDir, pointer.sessionFile);
        const e2eDir = resolve(rootDir, '.e2e');
        const rel = relative(e2eDir, candidate);
        if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && candidate.endsWith('.json') && existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {}
  }
  return resolve(rootDir, '.e2e/dsh-session.json');
}

export function ownsActivePointer(pointerPath: string, sessionFile: string): boolean {
  if (!existsSync(pointerPath)) return false;
  try {
    const pointer: unknown = JSON.parse(readFileSync(pointerPath, 'utf8'));
    if (!pointer || typeof pointer !== 'object' || !('sessionFile' in pointer) || typeof pointer.sessionFile !== 'string') {
      return false;
    }
    return resolve(pointer.sessionFile) === resolve(sessionFile);
  } catch {
    return false;
  }
}

export function buildHostForwardEnv(
  baseEnv: NodeJS.ProcessEnv,
  hostCredentialEnv: Readonly<Record<string, string>>,
  forwardEnvKeys: readonly string[],
): NodeJS.ProcessEnv {
  const allowed = new Set(forwardEnvKeys);
  const result: NodeJS.ProcessEnv = {
    ...baseEnv,
    DSH_E2E_FORWARD_KEYS: [...forwardEnvKeys].join(','),
  };
  delete result.MAGPIE_API_KEY;
  for (const [key, value] of Object.entries(hostCredentialEnv)) {
    if (allowed.has(key) && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

function isInsideTemp(filePath: string): boolean {
  const tempRoot = tmpdir();
  const rel = relative(tempRoot, filePath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export function isolatedSessionToken(env: AgentRuntimeEnv, projectRoot?: string): string | undefined {
  const file = sessionFilePath(env, projectRoot);
  if (!existsSync(file)) return undefined;
  try {
    const session: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!session || typeof session !== 'object' || !('loginUrl' in session) || typeof session.loginUrl !== 'string') return undefined;
    const url = loopbackUrl(session.loginUrl);
    if (!url) return undefined;
    return url.searchParams.get('token') ?? undefined;
  } catch {
    return undefined;
  }
}

export function desktopAppUrl(env: AgentRuntimeEnv, argv: readonly string[] = process.argv.slice(2), projectRoot?: string): string {
  const explicit = env.DSH_E2E_DESKTOP_URL?.trim();
  if (explicit) {
    const url = loopbackUrl(explicit);
    if (!url) throw new Error('DSH_E2E_DESKTOP_URL 必须是 http://127.0.0.1 或 localhost 地址；修法：传入隔离宿主的 origin');
    return url.origin;
  }
  if (!allowsLiveModel(env, argv)) return DEFAULT_DESKTOP_ORIGIN;
  const file = sessionFilePath(env, projectRoot);
  if (!existsSync(file)) return DEFAULT_DESKTOP_ORIGIN;
  try {
    const session: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!session || typeof session !== 'object') return DEFAULT_DESKTOP_ORIGIN;
    if (!('loginUrl' in session) || typeof session.loginUrl !== 'string') return DEFAULT_DESKTOP_ORIGIN;
    const login = loopbackUrl(session.loginUrl);
    if (login === undefined || !('origin' in session) || session.origin !== login.origin) return DEFAULT_DESKTOP_ORIGIN;
    if (!('profileDir' in session) || typeof session.profileDir !== 'string' || !isInsideTemp(resolve(session.profileDir))) {
      return DEFAULT_DESKTOP_ORIGIN;
    }
    return login.origin;
  } catch {
    return DEFAULT_DESKTOP_ORIGIN;
  }
}

export type ModelPatchPlanOptions = {
  readonly model: E2eModelMode;
  readonly modelId: string;
  readonly baseURL: string;
  readonly searchProviders: readonly string[];
};

export function modelPatchDocument(options: ModelPatchPlanOptions): Record<string, unknown>[] {
  const doc: Record<string, unknown>[] = [];
  if (options.model === 'magpie') {
    const base = loopbackUrl(options.baseURL);
    if (base === undefined) {
      throw new Error(`magpie baseURL 必须指向本机回环 http 地址（当前 ${options.baseURL}）；修法：使用 http://127.0.0.1:3425/v1`);
    }
    doc.push({
      id: 'llm-pi-ai',
      config: {
        providers: {
          'magpie-e2e': {
            displayName: 'Magpie MiniMax Flash',
            apiKeyEnv: 'MAGPIE_API_KEY',
            api: 'openai-completions',
            baseURL: options.baseURL,
            models: [
              {
                id: options.modelId,
                name: 'MiniMax Flash (magpie)',
                contextWindow: 200000,
                maxTokens: 8192,
              },
            ],
          },
        },
      },
    });
    doc.push({
      id: 'agent-default-model',
      name: '@deepseek-ai/dsh-agent-default-model',
      config: { provider: 'magpie-e2e', model: options.modelId },
    });
  }
  if (options.searchProviders.length > 0) {
    const allowed = options.searchProviders.filter((id) => /^[a-z0-9-]+$/u.test(id));
    if (allowed.length !== options.searchProviders.length) {
      throw new Error(`真实搜索来源 id 非法：${options.searchProviders.join(',')}；修法：只允许小写字母、数字和连字符的来源 id`);
    }
    const first = allowed[0] ?? 'anysearch';
    const list = allowed.join(',');
    doc.push({
      id: 'web-search-router',
      config: {
        searchMode: 'fast',
        fastPrimaryProvider: first,
        defaultSearchOrder: list,
        chineseSearchOrder: list,
      },
    });
  }
  return doc;
}

export function modelPatchYaml(options: ModelPatchPlanOptions): string {
  return stringify(modelPatchDocument(options), { indent: 2 });
}
