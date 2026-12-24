#!/usr/bin/env node

import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILD_TIMEOUT_MS,
  artifactDirOf,
  assertOwnedArtifactPath,
  claimOf,
  elapsed,
  envFor,
  exists,
  npmHostLayoutOf,
  packageNameOf,
  prepareDshHost,
  processStartedAt,
  pruneArtifactRoot,
  readPluginCandidate,
  redact,
  removeQuietly,
  resolvePnpm,
  runCapture,
  runLogged,
  stopProcess,
  tailLines,
  type ResolvedDsh,
} from './verify-live/shared.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TIMEOUT_MS = 180_000;
const INSTALL_TIMEOUT_MS = 600_000;
const COMPAT_PROFILE = 'headless';
const COMPAT_TASK = '使用 web_search 查询 DeepSeek Harness，再用 web_fetch 读取 https://example.com/，完成后只回复 COMPAT_OK。';

export type CompatMode = 'smoke' | 'teardown' | 'help';

export interface CompatOptions {
  mode: CompatMode;
  dshBin?: string;
  version?: string;
  claim?: string;
  packagePath?: string;
  timeoutMs: number;
  sessionPath: string;
  logDir: string;
}

interface CompatPaths {
  artifactDir: string;
  tempDir: string;
  homeDir: string;
  profileDir: string;
}

interface CompatSession extends CompatPaths {
  claim: string;
  version: string;
  startedAt: string;
  cleaned: boolean;
  pid?: number;
  pidStartedAt?: string;
}

interface ModelRequest {
  tools: string[];
  roles: string[];
  toolContents: string[];
  stream: boolean;
}

interface SearchRequest {
  query: string;
  maxResults?: number;
}

interface ModelReply {
  message: Record<string, unknown>;
  finish: 'stop' | 'tool_calls';
}

interface HeadlessOutcome {
  code: number;
  out: string;
  err: string;
  ms: number;
  timedOut: boolean;
}

interface CompatLog {
  version: string;
  dshBin: string;
  exitCode: number;
  elapsedMs: number;
  checks: Record<string, boolean>;
  modelRequests: ModelRequest[];
  searchRequests: SearchRequest[];
  events: string[];
  error?: string;
}

type JsonRecord = Record<string, unknown>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!isRecord(part) || typeof part.text !== 'string') return '';
      return part.text;
    })
    .filter((text) => text !== '')
    .join(' ');
}

function usage(): string {
  return [
    '用法：node scripts/verify-compat.ts [选项]',
    '',
    '在隔离 HOME/profile 中打包安装插件，启动目标 DSH 并运行 web_search / web_fetch 冒烟。',
    '',
    '选项：',
    '  --dsh-bin <路径>      目标 DSH 的 bin.js、npm shim 或安装目录；默认取 DSH_BIN',
    '  --version <版本>      断言目标 DSH 版本，例如 0.3.0-rc.4',
    '  --claim <名称>        隔离目录名，默认 compat-<版本>-<进程号>',
    '  --package <安装包>    跳过打包，直接安装指定 tarball',
    '  --timeout <毫秒>      等待 headless 运行结束的上限，默认 180000',
    '  --session <文件>      清理会话文件，默认 .e2e/compat/session.json',
    '  --log-dir <目录>      脱敏日志目录，默认 .e2e/compat',
    '  --teardown <会话>     停止残留进程、删除隔离目录并核对无残留',
    '  --help                打印这段用法',
  ].join('\n');
}

export function parseCompatArgs(argv: readonly string[]): CompatOptions {
  const options: CompatOptions = {
    mode: 'smoke',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    sessionPath: resolve('.e2e/compat/session.json'),
    logDir: resolve('.e2e/compat'),
  };
  const seen = new Set<string>();
  const pending = [...argv];
  while (pending.length > 0) {
    const raw = pending.shift() ?? '';
    const equals = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const flag = equals > 2 ? raw.slice(0, equals) : raw;
    const inline = equals > 2 ? raw.slice(equals + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) {
        if (inline === '') throw new Error(`${flag} 需要一个值`);
        return inline;
      }
      const next = pending.shift();
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} 需要一个值`);
      return next;
    };
    seen.add(flag);
    if (flag === '--dsh-bin') options.dshBin = value();
    else if (flag === '--version') options.version = value();
    else if (flag === '--claim') options.claim = claimOf(value(), '');
    else if (flag === '--package') options.packagePath = resolve(value());
    else if (flag === '--timeout') {
      const timeout = Number(value());
      if (!Number.isInteger(timeout) || timeout < 1_000) throw new Error('--timeout 至少 1000 毫秒');
      options.timeoutMs = timeout;
    } else if (flag === '--session') options.sessionPath = resolve(value());
    else if (flag === '--log-dir') options.logDir = resolve(value());
    else if (flag === '--teardown') {
      options.mode = 'teardown';
      options.sessionPath = resolve(value());
    } else if (flag === '--help' || flag === '-h') options.mode = 'help';
    else throw new Error(`看不懂的参数：${flag}`);
  }
  if (options.mode === 'teardown' && [...seen].some((flag) => flag !== '--teardown' && flag !== '--help')) {
    throw new Error('--teardown 不能和冒烟参数一起使用');
  }
  return options;
}

async function findDshEntry(input: string): Promise<string> {
  const absolute = resolve(input);
  const name = basename(absolute).toLowerCase();
  const candidates: string[] = [];
  if (name === 'bin.js') candidates.push(absolute);
  if (name === 'dsh' || name === 'dsh.cmd' || name === 'dsh.ps1') {
    candidates.push(resolve(dirname(absolute), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
    candidates.push(resolve(dirname(absolute), '..', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  }
  candidates.push(join(absolute, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  throw new Error(`无法从 ${input} 定位 @deepseek-ai/dsh/lib/bin.js`);
}

export async function resolveCompatDsh(input: string | undefined): Promise<ResolvedDsh> {
  const raw = input?.trim() ?? '';
  if (raw === '') throw new Error('找不到 DSH 入口：请传 --dsh-bin 或设置 DSH_BIN');
  const entry = await findDshEntry(raw);
  const resolved: ResolvedDsh = { command: process.execPath, prefix: [entry], source: entry };
  const layout = npmHostLayoutOf(resolved);
  if (layout === undefined) throw new Error(`DSH 入口不是可核验的 npm 布局：${entry}`);
  const manifest: unknown = JSON.parse(await readFile(layout.packageJson, 'utf8'));
  const name = packageNameOf(manifest);
  if (name !== '@deepseek-ai/dsh') throw new Error(`入口对应包不是 @deepseek-ai/dsh：${name === '' ? '空' : name}`);
  return resolved;
}

async function dshVersionOf(dsh: ResolvedDsh): Promise<string> {
  const layout = npmHostLayoutOf(dsh);
  if (layout === undefined) throw new Error('DSH 入口不是 npm 布局，无法读取版本');
  const manifest: unknown = JSON.parse(await readFile(layout.packageJson, 'utf8'));
  const version = isRecord(manifest) && typeof manifest.version === 'string' ? manifest.version : '';
  if (version === '') throw new Error('无法读取 DSH 版本');
  const probe = await runCapture(dsh.command ?? process.execPath, [...dsh.prefix, '--version'], {
    cwd: ROOT,
    env: process.env,
    timeoutMs: 30_000,
  });
  if (probe.code !== 0 || probe.timedOut) throw new Error(`DSH --version 退出码 ${probe.code}`);
  const reported = probe.out.trim();
  if (reported !== version) throw new Error(`DSH --version 输出 ${reported} 与 package.json 版本 ${version} 不一致`);
  return version;
}

function compatPathsOf(claim: string): CompatPaths {
  const artifactDir = artifactDirOf(claim);
  const tempDir = join(artifactDir, 'run');
  const homeDir = join(tempDir, 'home');
  return { artifactDir, tempDir, homeDir, profileDir: join(homeDir, 'profiles', COMPAT_PROFILE) };
}

function samePath(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

function parseCompatSession(raw: unknown): CompatSession {
  if (!isRecord(raw)) throw new Error('会话文件不是 JSON 对象');
  const claim = typeof raw.claim === 'string' ? claimOf(raw.claim, '') : '';
  if (claim === '') throw new Error('会话缺少 claim');
  const paths = compatPathsOf(claim);
  const checks: Array<[string, unknown, string]> = [
    ['artifactDir', raw.artifactDir, paths.artifactDir],
    ['tempDir', raw.tempDir, paths.tempDir],
    ['homeDir', raw.homeDir, paths.homeDir],
    ['profileDir', raw.profileDir, paths.profileDir],
  ];
  for (const [label, value, expected] of checks) {
    if (typeof value !== 'string' || !samePath(value, expected)) throw new Error(`${label} 不属于会话 claim`);
  }
  return {
    claim,
    ...paths,
    version: typeof raw.version === 'string' ? raw.version : '',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    cleaned: raw.cleaned === true,
    ...(typeof raw.pid === 'number' ? { pid: raw.pid } : {}),
    ...(typeof raw.pidStartedAt === 'string' ? { pidStartedAt: raw.pidStartedAt } : {}),
  };
}

async function writeSession(sessionPath: string, session: CompatSession): Promise<void> {
  await mkdir(dirname(sessionPath), { recursive: true });
  await writeFile(sessionPath, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
}

async function teardownSession(sessionPath: string): Promise<boolean> {
  if (!(await exists(sessionPath))) {
    console.log('teardown: 会话文件不存在，无需清理');
    return true;
  }
  let session: CompatSession;
  try {
    session = parseCompatSession(JSON.parse(await readFile(sessionPath, 'utf8')));
  } catch (error) {
    console.error(`teardown: 会话文件无效：${errorMessage(error)}`);
    return false;
  }
  if (session.cleaned) {
    if (await exists(session.artifactDir)) {
      console.error(`teardown: 已标记清理但隔离目录仍存在：${session.claim}`);
      return false;
    }
    console.log(`teardown VERIFIED: ${session.claim}（幂等确认）`);
    return true;
  }
  if (session.pid !== undefined) {
    if (session.pidStartedAt !== undefined && session.pidStartedAt !== '') {
      const stop = await stopProcess(session.pid, session.pidStartedAt);
      if (!stop.stopped) {
        const current = await processStartedAt(session.pid).catch(() => undefined);
        if (current !== undefined) {
          console.error(`teardown: ${stop.note}`);
          return false;
        }
      }
    } else {
      const current = await processStartedAt(session.pid).catch(() => undefined);
      if (current !== undefined) {
        console.error(`teardown: 进程 ${session.pid} 仍在但缺少启动时间，拒绝发送信号`);
        return false;
      }
    }
    const remaining = await processStartedAt(session.pid).catch(() => undefined);
    if (remaining !== undefined) {
      console.error(`teardown: 进程 ${session.pid} 仍在`);
      return false;
    }
  }
  try {
    await assertOwnedArtifactPath(session.artifactDir);
    await removeQuietly(session.artifactDir);
    await pruneArtifactRoot();
  } catch (error) {
    console.error(`teardown: 删除隔离目录失败：${errorMessage(error)}`);
    return false;
  }
  if (await exists(session.artifactDir)) {
    console.error('teardown: 隔离目录仍存在');
    return false;
  }
  await writeSession(sessionPath, { ...session, cleaned: true });
  console.log(`teardown VERIFIED: ${session.claim}`);
  return true;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function writeJson(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

function listen(server: Server): Promise<string> {
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('本地 mock 服务没有端口'));
        return;
      }
      resolveListen(`http://127.0.0.1:${address.port}`);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolveClose, reject) => {
    server.close((error) => (error === undefined ? resolveClose() : reject(error)));
  });
}

function toolNames(tools: readonly unknown[]): string[] {
  return tools.flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.function) || typeof entry.function.name !== 'string') return [];
    return [entry.function.name];
  });
}

function modelMessages(body: JsonRecord): unknown[] {
  return Array.isArray(body.messages) ? body.messages : [];
}

function toolContents(messages: readonly unknown[]): string[] {
  return messages.flatMap((message) => {
    if (!isRecord(message) || message.role !== 'tool') return [];
    const content = textOf(message.content);
    return content === '' ? [] : [content];
  });
}

function modelReply(body: JsonRecord): ModelReply {
  const messages = modelMessages(body);
  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (tools.length === 0) {
    return { message: { role: 'assistant', content: 'compat' }, finish: 'stop' };
  }
  const results = toolContents(messages);
  if (results.length === 0) {
    return {
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_search',
            type: 'function',
            function: {
              name: 'web_search',
              arguments: JSON.stringify({ queries: ['DeepSeek Harness compatibility'], maxResults: 2 }),
            },
          },
        ],
      },
      finish: 'tool_calls',
    };
  }
  if (!results.some((content) => content.includes('Fetched https://example.com/'))) {
    return {
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_fetch',
            type: 'function',
            function: { name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.com/' }) },
          },
        ],
      },
      finish: 'tool_calls',
    };
  }
  return { message: { role: 'assistant', content: 'COMPAT_OK: web_search 与 web_fetch 已完成。' }, finish: 'stop' };
}

function completion(model: string, reply: ModelReply): JsonRecord {
  return {
    id: 'chatcmpl-compat',
    object: 'chat.completion',
    created: 0,
    model,
    choices: [{ index: 0, message: reply.message, finish_reason: reply.finish }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

function writeStream(response: ServerResponse, model: string, reply: ModelReply): void {
  const deltas: JsonRecord[] = [{ role: 'assistant', content: reply.message.content }];
  const calls = Array.isArray(reply.message.tool_calls) ? reply.message.tool_calls : [];
  for (const [index, call] of calls.entries()) {
    if (!isRecord(call) || !isRecord(call.function)) continue;
    deltas.push({
      tool_calls: [
        {
          index,
          id: call.id,
          type: 'function',
          function: { name: call.function.name, arguments: call.function.arguments },
        },
      ],
    });
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const [index, delta] of deltas.entries()) {
    const chunk = {
      id: 'chatcmpl-compat',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [{ index: 0, delta, finish_reason: index === deltas.length - 1 ? reply.finish : null }],
    };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  response.end('data: [DONE]\n\n');
}

async function startModelServer(): Promise<{
  origin: string;
  requests: ModelRequest[];
  close: () => Promise<void>;
}> {
  const requests: ModelRequest[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404);
      response.end();
      return;
    }
    try {
      const parsed: unknown = JSON.parse(await readBody(request));
      if (!isRecord(parsed)) throw new Error('模型请求不是 JSON 对象');
      const messages = modelMessages(parsed);
      const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
      requests.push({
        tools: toolNames(tools),
        roles: messages.flatMap((message) => (isRecord(message) && typeof message.role === 'string' ? [message.role] : [])),
        toolContents: toolContents(messages),
        stream: parsed.stream === true,
      });
      const reply = modelReply(parsed);
      const model = typeof parsed.model === 'string' ? parsed.model : 'compat-mock-model';
      if (parsed.stream === true) writeStream(response, model, reply);
      else writeJson(response, completion(model, reply));
    } catch (error) {
      writeJson(response, { error: { message: 'invalid mock model request' } }, 400);
    }
  });
  const origin = await listen(server);
  return { origin, requests, close: () => closeServer(server) };
}

async function startSearchServer(): Promise<{
  origin: string;
  requests: SearchRequest[];
  close: () => Promise<void>;
}> {
  const requests: SearchRequest[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/search') {
      response.writeHead(404);
      response.end();
      return;
    }
    try {
      const parsed: unknown = JSON.parse(await readBody(request));
      const record = isRecord(parsed) ? parsed : {};
      requests.push({
        query: typeof record.query === 'string' ? record.query : '',
        ...(typeof record.max_results === 'number' ? { maxResults: record.max_results } : {}),
      });
      writeJson(response, {
        code: 0,
        data: {
          results: [
            {
              url: 'https://example.com/',
              title: 'Example Domain',
              snippet: 'Example Domain public page for compatibility smoke.',
              content: 'Example Domain public page for compatibility smoke.',
            },
            {
              url: 'https://www.iana.org/domains/reserved',
              title: 'IANA-managed Reserved Domains',
              snippet: 'Reserved example domains managed by IANA.',
              content: 'Reserved example domains managed by IANA.',
            },
          ],
          metadata: { total_results: 2, search_time_ms: 1 },
        },
      });
    } catch (error) {
      writeJson(response, { code: 400, message: 'invalid mock search request' }, 400);
    }
  });
  const origin = await listen(server);
  return { origin, requests, close: () => closeServer(server) };
}

function overlayYaml(modelOrigin: string, searchOrigin: string): string {
  return [
    '- id: credentials',
    '  disabled: false',
    '- id: agent-default-model',
    '  config:',
    '    provider: compat-mock',
    '    model: compat-mock-model',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      compat-mock:',
    '        displayName: Compat Mock',
    '        apiKeyEnv: COMPAT_MOCK_API_KEY',
    '        api: openai-completions',
    `        baseURL: ${modelOrigin}/v1`,
    '        models:',
    '          - id: compat-mock-model',
    '            name: Compat Mock',
    '            contextWindow: 131072',
    '- id: web-search-router',
    '  config:',
    '    searchMode: auto',
    '    fetchMode: fast',
    '    intentRouting: false',
    '    languageRouting: false',
    '    officialDocsEnabled: false',
    '    newsFreshnessEnabled: false',
    '    enrichEnabled: false',
    '    defaultSearchOrder: anysearch',
    '    chineseSearchOrder: anysearch',
    '    fetchOrder: http',
    '    cleanFetchOrder: http',
    '    anysearchEnabled: true',
    '    anysearchSearchEnabled: true',
    '    anysearchFetchEnabled: false',
    `    anysearchBaseURL: ${searchOrigin}`,
    '    anysearchZone: auto',
    '    anysearchCleanContent: true',
    '',
  ].join('\n');
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<HeadlessOutcome> {
  const started = process.hrtime.bigint();
  return new Promise((resolveExit) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let settled = false;
    const settle = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveExit({ code, out, err, ms: elapsed(started), timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      settle(-1);
    }, timeoutMs);
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      err += chunk;
    });
    child.once('error', (error) => {
      err += errorMessage(error);
      settle(-1);
    });
    child.once('close', (code) => settle(code ?? -1));
  });
}

function parseEvents(stdout: string): JsonRecord[] {
  return stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) throw new Error('headless 事件不是 JSON 对象');
      return parsed;
    });
}

function sanitize(text: string, paths: readonly string[]): string {
  let value = redact(text);
  for (const path of [...paths].sort((left, right) => right.length - left.length)) {
    if (path.length > 1) value = value.split(path).join('<local-path>');
  }
  return value.replaceAll(ROOT, '<repo>');
}

async function writeCompatLog(logDir: string, log: CompatLog, text: string): Promise<void> {
  await mkdir(logDir, { recursive: true });
  const base = log.version.replaceAll(/[^A-Za-z0-9._-]/gu, '-');
  await writeFile(join(logDir, `${base}.json`), `${JSON.stringify(log, null, 2)}\n`, 'utf8');
  await writeFile(join(logDir, `${base}.log`), text, 'utf8');
}

function summarizeEvents(events: readonly JsonRecord[]): string[] {
  return events.flatMap((event) => {
    const type = typeof event.type === 'string' ? event.type : '';
    if (type === 'tool_call') return [`tool_call ${String(event.tool ?? '')} ${JSON.stringify(event.input ?? {})}`];
    if (type === 'tool_result') return [`tool_result ${String(event.status ?? '')} ${String(event.result ?? '').slice(0, 300)}`];
    if (type === 'final') return [`final ${JSON.stringify(event.reason ?? null)} ${String(event.text ?? '').slice(0, 200)}`];
    if (type === 'error') return [`error ${JSON.stringify(event)}`];
    return [];
  });
}

async function packPlugin(packagePath: string | undefined, packDir: string, logDir: string): Promise<string> {
  if (packagePath !== undefined) {
    if (!(await exists(packagePath))) throw new Error(`安装包不存在：${packagePath}`);
    return packagePath;
  }
  const pnpm = await resolvePnpm();
  if (pnpm === undefined) throw new Error('找不到 pnpm 命令，无法打包插件');
  const packed = await runLogged(pnpm.command, [...pnpm.prefix, 'pack', '--pack-destination', packDir], {
    cwd: ROOT,
    env: process.env,
    logPath: join(logDir, 'pack.log'),
    timeoutMs: BUILD_TIMEOUT_MS,
  });
  if (packed.code !== 0 || packed.timedOut) {
    throw new Error(`pnpm pack 退出码 ${packed.code}：${tailLines(`${packed.out}\n${packed.err}`)}`);
  }
  const archives = (await readdir(packDir)).filter((name) => name.endsWith('.tgz'));
  if (archives.length !== 1) throw new Error(`pnpm pack 产出 ${archives.length} 个安装包`);
  return join(packDir, archives[0]);
}

async function runSmoke(options: CompatOptions): Promise<CompatLog> {
  const started = process.hrtime.bigint();
  const dshInput = options.dshBin ?? process.env.DSH_BIN;
  const dsh = await resolveCompatDsh(dshInput);
  const version = await dshVersionOf(dsh);
  if (options.version !== undefined && options.version !== version) {
    throw new Error(`目标 DSH 版本为 ${version}，不符合 --version ${options.version}`);
  }
  const claim = options.claim ?? claimOf(`compat-${version.replaceAll('+', '-')}-${process.pid}`, '');
  const paths = compatPathsOf(claim);
  if (await exists(paths.artifactDir)) throw new Error(`claim 目录已存在：${paths.artifactDir}`);
  const env: NodeJS.ProcessEnv = { ...envFor(paths.homeDir, COMPAT_PROFILE), COMPAT_MOCK_API_KEY: 'compat-placeholder' };
  for (const dir of [
    join(paths.tempDir, 'logs'),
    join(paths.tempDir, 'pack'),
    paths.profileDir,
    join(paths.homeDir, 'tmp'),
    join(paths.homeDir, 'AppData', 'Local'),
    join(paths.homeDir, 'AppData', 'Roaming'),
    join(paths.homeDir, '.config'),
  ]) {
    await mkdir(dir, { recursive: true });
  }
  const manifest: unknown = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  const pluginName = packageNameOf(manifest);
  if (pluginName === '') throw new Error('仓库 package.json 缺少插件名');
  const prepared = await prepareDshHost(dsh, pluginName, paths.tempDir, env, paths.profileDir);
  if (!prepared.ok) throw new Error(prepared.message);
  const sessionPath = options.sessionPath;
  let session: CompatSession = {
    claim,
    ...paths,
    version,
    startedAt: new Date().toISOString(),
    cleaned: false,
  };
  await writeSession(sessionPath, session);
  const model = await startModelServer();
  const search = await startSearchServer();
  let child: ChildProcess | undefined;
  const log: CompatLog = {
    version,
    dshBin: dsh.prefix[0] ?? dsh.source,
    exitCode: 1,
    elapsedMs: 0,
    checks: {},
    modelRequests: model.requests,
    searchRequests: search.requests,
    events: [],
  };
  let stdout = '';
  let stderr = '';
  let failure: string | undefined;
  let childClosed = false;
  let closedSignal: Promise<void> = Promise.resolve();
  try {
    const tarball = await packPlugin(options.packagePath, join(paths.tempDir, 'pack'), join(paths.tempDir, 'logs'));
    const install = await runLogged(
      prepared.host.command,
      [...prepared.host.prefix, 'plugin', '--profile', COMPAT_PROFILE, 'add', tarball],
      { cwd: paths.tempDir, env, logPath: join(paths.tempDir, 'logs', 'plugin-add.log'), timeoutMs: INSTALL_TIMEOUT_MS },
    );
    if (install.code !== 0 || install.timedOut) {
      throw new Error(`插件安装退出码 ${install.code}：${tailLines(`${install.out}\n${install.err}`)}`);
    }
    const candidate = await readPluginCandidate(paths.profileDir, pluginName);
    if (!candidate.ok) throw new Error(candidate.message);
    const overlayPath = join(paths.tempDir, 'compat-overlay.yml');
    await writeFile(overlayPath, overlayYaml(model.origin, search.origin), 'utf8');
    child = spawn(
      prepared.host.command,
      [...prepared.host.prefix, '--profile', COMPAT_PROFILE, '--patch', overlayPath, '--json', COMPAT_TASK],
      { cwd: paths.tempDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    closedSignal = new Promise<void>((resolveClose) => {
      child?.once('close', () => {
        childClosed = true;
        resolveClose();
      });
      child?.once('exit', () => {
        childClosed = true;
      });
    });
    if (child.pid === undefined) throw new Error('DSH headless 进程没有 PID');
    const pidStartedAt = await processStartedAt(child.pid).catch(() => undefined);
    session = {
      ...session,
      pid: child.pid,
      ...(pidStartedAt === undefined ? {} : { pidStartedAt }),
    };
    await writeSession(sessionPath, session);
    const outcome = await waitForExit(child, options.timeoutMs);
    stdout = outcome.out;
    stderr = outcome.err;
    log.exitCode = outcome.code;
    const events = parseEvents(stdout);
    log.events = summarizeEvents(events);
    const final = events.find((event) => event.type === 'final');
    const calls = events.filter((event) => event.type === 'tool_call');
    const results = events.filter((event) => event.type === 'tool_result');
    const callNames = calls.flatMap((event) => (typeof event.tool === 'string' ? [event.tool] : []));
    const toolRequest = model.requests.find((request) => request.tools.length > 0);
    const allToolContents = model.requests.flatMap((request) => request.toolContents);
    const searchResult = allToolContents.find((content) => content.includes('Sources:'));
    const fetchResult = allToolContents.find((content) => content.includes('Fetched https://example.com/'));
    const completedResults = results.filter((event) => event.status === 'completed');
    const checks: Record<string, boolean> = {
      exitZero: outcome.code === 0 && !outcome.timedOut,
      toolsExposed: toolRequest !== undefined && toolRequest.tools.includes('web_search') && toolRequest.tools.includes('web_fetch'),
      toolCalls: callNames.includes('web_search') && callNames.includes('web_fetch'),
      toolResultsCompleted: completedResults.length >= 2 && results.every((event) => event.status === 'completed'),
      searchReturnedSources:
        search.requests.length >= 1 &&
        searchResult !== undefined &&
        searchResult.includes('](https://example.com/)') &&
        searchResult.includes('Example Domain public page for compatibility smoke.'),
      fetchReturnedPublicPage: fetchResult !== undefined && fetchResult.includes('HTTP 200') && fetchResult.includes('Example Domain'),
      finalCompleted: final !== undefined && isRecord(final.reason) && final.reason.kind === 'completed',
    };
    log.checks = checks;
    const failed = Object.entries(checks).filter(([, ok]) => !ok);
    if (failed.length > 0) {
      failure = `冒烟检查失败：${failed.map(([name]) => name).join(', ')}；stderr=${tailLines(stderr)}`;
    }
  } catch (error) {
    failure = errorMessage(error);
    log.error = failure;
    if (stderr === '') stderr = failure;
  } finally {
    if (child !== undefined && child.exitCode === null && session.pidStartedAt !== undefined) {
      await stopProcess(session.pid, session.pidStartedAt).catch(() => undefined);
    }
    if (child !== undefined && !childClosed) await closedSignal;
    const cleaned = await teardownSession(sessionPath).catch(() => false);
    await model.close().catch(() => undefined);
    await search.close().catch(() => undefined);
    if (!cleaned) {
      failure = failure === undefined ? '隔离目录或进程清理失败' : `${failure}；隔离目录或进程清理失败`;
      log.error = failure;
    }
  }
  log.elapsedMs = elapsed(started);
  if (failure !== undefined) {
    log.exitCode = 1;
    throw Object.assign(new Error(failure), { compatLog: log, stdout, stderr, paths });
  }
  log.exitCode = 0;
  return log;
}

async function main(): Promise<void> {
  let options: CompatOptions;
  try {
    options = parseCompatArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options.mode === 'help') {
    console.log(usage());
    return;
  }
  if (options.mode === 'teardown') {
    const ok = await teardownSession(options.sessionPath);
    process.exitCode = ok ? 0 : 1;
    return;
  }
  const started = process.hrtime.bigint();
  let log: CompatLog | undefined;
  let failureText = '';
  let version = options.version ?? 'unknown';
  try {
    const resolved = await resolveCompatDsh(options.dshBin ?? process.env.DSH_BIN);
    version = await dshVersionOf(resolved);
    log = await runSmoke({ ...options, dshBin: resolved.prefix[0] });
  } catch (error) {
    const attached = isRecord(error) ? error : {};
    if ('compatLog' in attached && isRecord(attached.compatLog)) log = attached.compatLog as unknown as CompatLog;
    failureText = errorMessage(error);
  }
  if (log === undefined) {
    log = {
      version,
      dshBin: options.dshBin ?? process.env.DSH_BIN ?? '',
      exitCode: 1,
      elapsedMs: elapsed(started),
      checks: {},
      modelRequests: [],
      searchRequests: [],
      events: [],
      error: failureText,
    };
  }
  const text = [
    `DSH 版本：${log.version}`,
    `退出码：${log.exitCode}`,
    `耗时：${log.elapsedMs} ms`,
    `检查：${JSON.stringify(log.checks)}`,
    `模型请求：${JSON.stringify(log.modelRequests)}`,
    `搜索请求：${JSON.stringify(log.searchRequests)}`,
    ...log.events,
    ...(failureText === '' ? [] : [`失败：${failureText}`]),
    '',
  ].join('\n');
  await writeCompatLog(
    options.logDir,
    { ...log, error: failureText === '' ? log.error : failureText },
    `${sanitize(text, [ROOT, options.logDir])}\n`,
  );
  if (log.exitCode !== 0) {
    console.error(sanitize(text, [ROOT, options.logDir]));
    process.exitCode = 1;
    return;
  }
  console.log(`compat VERIFIED ${log.version}: web_search + web_fetch (${log.elapsedMs} ms)`);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
