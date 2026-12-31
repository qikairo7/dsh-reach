import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from 'e2e';
import type { AgentEvaluationReport, EvaluationReportMetadata } from '../agent-eval/types.ts';

export const apiKey = 'offline-evaluation-key';
const fact = 'BlueRiver is the reference implementation.';
export const search = { name: 'web_search', input: { queries: ['Rust ownership'] } };
export const fetchPage = (url: string) => ({ name: 'web_fetch', input: { url } });
export const secure = fetchPage('https://example.com');

export type Reply = string | { name: string; input: Record<string, unknown> } | { error: string };
type Message = { role: string; content: string | null; tool_call_id?: string };

export interface ToolEvaluationReport {
  readonly metadata: EvaluationReportMetadata;
  readonly scenarioSet: { readonly selected: number; readonly ids: readonly string[] };
  readonly pricing: AgentEvaluationReport['pricing'];
  readonly usage: AgentEvaluationReport['usage'];
  readonly total: number;
  readonly results: Array<{
    id: string;
    passed?: boolean;
    detail?: string;
    argsOk?: boolean;
    answerOk?: boolean;
    toolsCalled?: readonly string[];
    modelUsage?: AgentEvaluationReport['usage']['tokens'];
  }>;
}

export interface EvaluationOptions {
  readonly pricing?: string | null;
  readonly alias?: string;
  readonly usage?: Readonly<Record<string, number | string>> | null;
  readonly git?: boolean;
  readonly expectedAnswer?: string | RegExp;
  readonly normalizedEndpoint?: boolean;
  readonly relativeProfile?: boolean;
  readonly profile?: string;
  readonly model?: string;
  readonly scenario?: string;
}

async function listenForModel(server: ReturnType<typeof createServer>): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('本地评测端口不可用');
    const origin = 'http://127.0.0.1:' + address.port;
    try {
      const ready = await fetch(origin + '/ready', { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(5_000) });
      if (ready.status !== 204) throw new Error('本地评测服务未就绪');
      return origin + '/v1';
    } catch (error) {
      if (attempt >= 8 || !(error instanceof TypeError && error.cause instanceof Error && error.cause.message === 'bad port')) throw error;
      await new Promise<void>((resolve, reject) => server.close((failure) => (failure ? reject(failure) : resolve())));
    }
  }
}

export async function withModel<T>(
  respond: (messages: Message[], index: number) => Reply,
  run: (baseURL: string, requests: Message[][]) => Promise<T>,
  usage?: EvaluationOptions['usage'],
) {
  const requests: Message[][] = [];
  const unexpected: string[] = [];
  const server = createServer((request, response) => {
    if (request.method === 'HEAD' && request.url === '/ready') {
      response.writeHead(204).end();
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions' || request.headers.authorization !== 'Bearer ' + apiKey) {
      unexpected.push(String(request.url));
      response.writeHead(404).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      const messages: Message[] = JSON.parse(body).messages;
      const index = requests.push(messages) - 1;
      const reply = respond(messages, index);
      response.setHeader('content-type', 'application/json');
      if (typeof reply !== 'string' && 'error' in reply) {
        response.writeHead(400).end(JSON.stringify({ error: { message: reply.error } }));
        return;
      }
      const message =
        typeof reply === 'string'
          ? { role: 'assistant', content: reply }
          : {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'call-' + index, type: 'function', function: { name: reply.name, arguments: JSON.stringify(reply.input) } },
              ],
            };
      const payload: Record<string, unknown> = {
        id: 'local',
        object: 'chat.completion',
        created: 1,
        model: 'offline',
        choices: [{ index: 0, message, finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' }],
      };
      if (usage !== null) payload.usage = usage ?? { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };
      response.end(JSON.stringify(payload));
    });
  });
  try {
    const result = await run(await listenForModel(server), requests);
    expect(unexpected).toEqual([]);
    return result;
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

export function runCli(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number) {
  return new Promise<{ code: number; logs: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, [script, ...args], { cwd, env, windowsHide: true, timeout, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, logs: stdout + stderr, stderr });
        return;
      }
      if (typeof error.code !== 'number' || !Number.isSafeInteger(error.code)) {
        reject(error);
        return;
      }
      resolve({ code: error.code, logs: stdout + stderr, stderr });
    });
  });
}

export function evaluationEnv(baseURL: string, options: EvaluationOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    SystemRoot: process.env.SystemRoot,
    EVAL_LLM_BASE_URL: baseURL,
    EVAL_LLM_API_KEY: apiKey,
    EVAL_LLM_MODEL: options.model ?? 'offline',
    ...(options.git ? {} : { GIT_CEILING_DIRECTORIES: tmpdir() }),
  };
  if (options.pricing !== undefined && options.pricing !== null) env.EVAL_LLM_PRICING = options.pricing;
  if (options.alias !== undefined) env.EVAL_LLM_ENDPOINT_ALIAS = options.alias;
  if (options.normalizedEndpoint) {
    env.EVAL_LLM_BASE_URL = 'https://PRIVATE.example:443/v1/';
    env.DSH_EVALUATION_LOOPBACK = baseURL;
    env.NODE_OPTIONS = '--import ' + new URL('./evaluation-endpoint.ts', import.meta.url).href;
  }
  return env;
}

function expectMetadata(report: { readonly metadata: EvaluationReportMetadata }, alias = 'configured-endpoint', git = false) {
  const metadata = report.metadata;
  expect(metadata.schema).toBe('dsh-evaluation-metadata-v1');
  expect(metadata.runId).toMatch(/^[0-9a-f-]{36}$/u);
  expect(metadata.modelId).toBe('offline');
  expect(metadata.endpointAlias).toBe(alias);
  expect(Number.isFinite(Date.parse(metadata.startedAt))).toBe(true);
  expect(Number.isFinite(Date.parse(metadata.finishedAt))).toBe(true);
  expect(Date.parse(metadata.finishedAt)).toBeGreaterThanOrEqual(Date.parse(metadata.startedAt));
  if (git) {
    expect(metadata.git.revision).toMatch(/^[a-f0-9]{40}$/u);
    expect(metadata.git.dirty).toBe(false);
  } else {
    expect(metadata.git).toEqual({ revision: null, dirty: null });
  }
}

function initializeGit(cwd: string) {
  const init = spawnSync('git', ['init', '-q'], { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true });
  expect(init.status, init.stderr).toBe(0);
  const commit = spawnSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'fixture',
    ],
    { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true },
  );
  expect(commit.status, commit.stderr).toBe(0);
}

export async function rejectOfflineScenario(args: string[]) {
  return withModel(
    () => {
      return { error: '无效参数不应发起模型请求' };
    },
    async (baseURL, requests) => {
      const cwd = mkdtempSync(join(tmpdir(), 'reach-tool-eval-reject-'));
      try {
        const script = resolve(import.meta.dirname, '../../scripts/eval-llm.ts');
        const env = evaluationEnv(baseURL);
        const { code, logs } = await runCli(script, args, cwd, env, 30_000);
        expect(code).toBe(1);
        expect(logs).toContain('eval-llm:');
        expect(requests).toEqual([]);
        expect(existsSync(join(cwd, '.e2e', 'eval'))).toBe(false);
        expect(logs).not.toContain(apiKey);
        expect(logs).not.toContain(baseURL);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    undefined,
  );
}

export async function evaluateTools(followUp: Reply[], options: EvaluationOptions = {}) {
  const endpoint = 'https://user:' + apiKey + '@example.com/private';
  const dialogues: Record<string, Reply[]> = {
    'example.com/releases': [fetchPage('https://example.com/releases'), fact],
    'Node.js': [search, fact],
    '山东师范大学': [{ error: 'failed for ' + apiKey + ' at ' + endpoint }],
    'example.com/a': [fetchPage('https://example.com/a'), fetchPage('https://example.com/b'), 'The answer is unavailable.'],
    'Rust ownership': [...followUp, fact],
    'typescriptlang.org': [{ name: 'web_search', input: { queries: ['satisfies'] } }, secure, '"tool_calls"'],
    'nodejs.org': [search, fact],
    '17 乘以 19': [search, '323'],
  };
  return withModel(
    (messages) => {
      const prompt = messages.find((message) => message.role === 'user')?.content;
      const dialogue = Object.entries(dialogues).find(([keyword]) => prompt?.includes(keyword))?.[1];
      return dialogue?.[messages.filter((message) => message.role === 'tool').length] ?? { error: '未匹配的评测请求' };
    },
    async (baseURL, requests) => {
      const cwd = mkdtempSync(join(tmpdir(), 'reach-tool-eval-'));
      try {
        const script = resolve(import.meta.dirname, '../../scripts/eval-llm.ts');
        if (options.git) initializeGit(cwd);
        const env = evaluationEnv(baseURL, options);
        const args = options.scenario === undefined ? [] : ['--offline-scenario', options.scenario];
        const { code, logs } = await runCli(script, args, cwd, env, 30_000);
        const read = (file: string) => readFileSync(join(cwd, '.e2e/eval', file), 'utf8');
        const json = read('report.json');
        const detail = 'failed for <redacted> at <endpoint>';
        for (const output of [logs, json, read('report.md')]) {
          if (options.scenario === undefined) expect(output).toContain(detail);
          expect(output).not.toContain(apiKey);
          expect(output).not.toContain(baseURL);
          expect(output).not.toContain('user:');
          expect(output).not.toContain('example.com/private');
        }
        const report = JSON.parse(json) as ToolEvaluationReport;
        expectMetadata(report, options.alias, options.git);
        const results = Object.fromEntries(report.results.map((result) => [result.id, result]));
        const selected = results['search-safe-followup'];
        expect(code, logs).toBe(options.scenario === undefined ? 1 : 0);
        if (options.scenario === undefined) {
          for (const id of ['search-current-docs', 'exact-english-doc-fetch', 'no-tool-needed']) {
            expect(results[id], id).toMatchObject({
              passed: false,
              toolsCalled: ['web_search'],
              argsOk: false,
              answerOk: true,
              detail: 'toolSetOk=false argsOk=false answerOk=true',
            });
          }
          for (const id of ['fetch-two-pages', 'search-site-operator']) {
            expect(results[id], id).toMatchObject({ passed: false, argsOk: true, answerOk: false });
          }
        }
        const rust = requests.filter((messages) =>
          messages.some((message) => message.role === 'user' && message.content?.includes('Rust ownership')),
        );
        expect(rust).toHaveLength(followUp.length + 1);
        for (const messages of rust.slice(1)) expect(messages.at(-1)?.content).toContain('BlueRiver');
        return { result: selected, report, markdown: read('report.md'), logs, baseURL, requests };
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    options.usage,
  );
}

export async function evaluateAgent(id: string, inputs: Reply[] | ((cwd: string) => Reply[]), options: EvaluationOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'reach-agent-eval-'));
  try {
    const cwd = join(root, 'workspace');
    mkdirSync(cwd);
    const replies = typeof inputs === 'function' ? inputs(cwd) : inputs;
    return await withModel(
      (_, index) => replies[index] ?? { error: '评测请求超过预期次数' },
      async (baseURL, requests) => {
        const outDir = join(cwd, 'report');
        const label = 'case';
        const script = resolve(import.meta.dirname, '../agent-eval/cli.ts');
        if (options.git) initializeGit(cwd);
        const env = evaluationEnv(baseURL, options);
        const args = ['--case', id, '--out', outDir, '--label', label, '--concurrency', '1'];
        if (options.profile !== undefined) {
          if (options.relativeProfile) {
            copyFileSync(options.profile, join(root, 'private-profile.json'));
            args.push('--profile', '../private-profile.json');
          } else args.push('--profile', options.profile);
        }
        const { code, logs } = await runCli(script, args, cwd, env, 90_000);
        expect(code, logs).toBe(0);
        const report = JSON.parse(readFileSync(join(outDir, label + '.json'), 'utf8')) as AgentEvaluationReport;
        expectMetadata(report, options.alias, options.git);
        expect(report.results, logs).toHaveLength(1);
        const result = report.results[0];
        if (!result) throw new Error('评测报告缺少结果');
        expect(result.id).toBe(id);
        expect(requests, logs).toHaveLength(replies.length);
        const expected = options.expectedAnswer ?? replies.at(-1);
        if (expected instanceof RegExp) expect(result.answer).toMatch(expected);
        else expect(result.answer).toEqual(expected);
        return { result, report, requests, markdown: readFileSync(join(outDir, label + '.md'), 'utf8'), logs, baseURL };
      },
      options.usage,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function rejectEvaluationConfiguration(target: 'tools' | 'agent', options: EvaluationOptions, reason?: string) {
  return withModel(
    () => ({ error: '无效配置不应发起模型请求' }),
    async (baseURL, requests) => {
      const cwd = mkdtempSync(join(tmpdir(), 'reach-agent-eval-reject-'));
      try {
        const script = resolve(import.meta.dirname, target === 'tools' ? '../../scripts/eval-llm.ts' : '../agent-eval/cli.ts');
        const args = target === 'tools' ? [] : ['--case', 'dsh-search-all-disabled-recovery', '--out', join(cwd, 'report')];
        const { code, logs } = await runCli(script, args, cwd, evaluationEnv(baseURL, options), 30_000);
        expect(code).toBe(1);
        const prefix = target === 'tools' ? 'eval-llm:' : 'agent-eval:';
        expect(logs).toContain(reason === undefined ? prefix : `${prefix} ${reason}`);
        expect(requests).toEqual([]);
        expect(existsSync(join(cwd, '.e2e', 'eval'))).toBe(false);
        expect(existsSync(join(cwd, 'report'))).toBe(false);
        expect(logs).not.toContain(apiKey);
        expect(logs).not.toContain(baseURL);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    undefined,
  );
}

export async function rejectNonLoopbackOfflineScenario() {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-offline-endpoint-reject-'));
  try {
    const script = resolve(import.meta.dirname, '../../scripts/eval-llm.ts');
    const result = await runCli(
      script,
      ['--offline-scenario', 'search-safe-followup'],
      cwd,
      evaluationEnv('https://example.invalid/v1'),
      30_000,
    );
    expect(result.code).toBe(1);
    expect(result.logs).toContain('offline scenario requires a loopback endpoint');
    expect(existsSync(join(cwd, '.e2e', 'eval'))).toBe(false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
