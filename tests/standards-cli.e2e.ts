import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');
const pluginEntry = 'export const name = "demo", inject = []; export function apply() {}';
const moduleLoader = 'window.__ModuleLoader__.load({});';

function put(cwd: string, path: string, contents: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function runCli(cwd: string, script: string, status: 0 | 1) {
  const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (result.error) throw result.error;
  expect(result.status, [script, result.stdout, result.stderr].join('\n')).toBe(status);
  return status === 0 ? result.stdout.trim() : result.stderr.trim();
}

function clientAtGzipSize(loader: string, targetGzip: number, rawSize: number) {
  const bytes = Buffer.alloc(110_000);
  let state = 12345;
  for (let index = 0; index < bytes.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[index] = state >>> 24;
  }
  const data = bytes.toString('base64');
  const suffix = '";';
  for (let padding = 0; padding < 64; padding += 1) {
    const prefix = loader + ' '.repeat(padding) + '"';
    const available = rawSize - prefix.length - suffix.length;
    if (available < 0) continue;
    let lo = 0;
    let hi = Math.min(data.length, available);
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const client = (prefix + data.slice(0, mid) + suffix).padEnd(rawSize);
      const size = gzipSync(client, { level: 9 }).length;
      if (size === targetGzip) return client;
      if (size < targetGzip) lo = mid + 1;
      else hi = mid - 1;
    }
  }
  throw new Error(`无法生成 ${rawSize} raw、${targetGzip} gzip 字节的客户端产物`);
}

function writeBuildArtifacts(
  cwd: string,
  input: { readonly client: string; readonly indexRaw: number; readonly moduleRaw: readonly number[] },
) {
  put(cwd, 'package.json', '{"type":"module"}');
  put(cwd, 'src/index.ts', pluginEntry);
  put(cwd, 'dist/index.js', pluginEntry.padEnd(input.indexRaw));
  put(cwd, 'dist/client.js', input.client);
  for (const [index, size] of input.moduleRaw.entries()) {
    put(cwd, `src/module-${index}.ts`, 'export {};');
    put(cwd, `dist/module-${index}.js`, 'export {};'.padEnd(size));
  }
}

test.describe('覆盖率报告命令', { platforms: ['node'], tags: ['standards'] }, () => {
  test('只统计运行时源码，跨运行时按源码位置合并乱序分支且分母保持不变', { tags: ['good'] }, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-coverage-'));
    try {
      const lines = Array.from({ length: 24 }, (_, i) => 'flag && handleConditionalBranch' + String(i).padStart(2, '0') + '();\n');
      const source = lines.join('');
      const prelude = 'void 0;\n';
      for (const path of ['src/officialDocs.ts', 'src/host.ts', 'src/index.ts', 'src/client/page.ts']) put(cwd, path, source);
      put(cwd, 'src/notLoaded.ts', 'export function unused(value:boolean){return value ? 1 : 0;}');
      put(cwd, 'src/client/types.ts', 'export type ClientFlag = boolean;');
      put(cwd, 'dist/officialDocs.js', prelude + source);
      put(
        cwd,
        'dist/officialDocs.js.map',
        JSON.stringify({
          version: 3,
          sources: ['../src/officialDocs.ts'],
          names: [],
          mappings: ';QAAQ' + ';QACA'.repeat(lines.length - 1),
        }),
      );
      const branches = lines.map((_, i) => i);
      function sample(path: string, indices: number[], count: number) {
        const offset = path.startsWith('dist/') ? prelude.length : 0;
        const ranges = indices.map((index) => {
          const startOffset = offset + index * lines[0].length + 'flag && '.length;
          return { startOffset, endOffset: startOffset + 12, count };
        });
        return {
          url: pathToFileURL(join(cwd, path)).href,
          functions: [
            { functionName: 'scenario', ranges: [{ startOffset: offset + 8, endOffset: offset + source.length, count: 1 }, ...ranges] },
          ],
        };
      }
      function report(scripts: unknown[], total: number, covered: number) {
        const dir = join(cwd, '.e2e/coverage');
        put(
          dir,
          'coverage.json',
          JSON.stringify({
            result: [...scripts, sample('src/host.ts', [0], 1), sample('src/index.ts', [0], 1), sample('src/client/page.ts', [0], 1)],
          }),
        );
        const result = spawnSync(process.execPath, [join(root, 'scripts/check-coverage.ts')], {
          cwd,
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
        });
        if (result.error) throw result.error;
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain('关键安全模块 src/cloudPolicy.ts 没有出现在覆盖率报告中');
        const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
        expect(Object.keys(summary.files).sort()).toEqual(['src/host.ts', 'src/notLoaded.ts', 'src/officialDocs.ts']);
        expect(summary.files['src/notLoaded.ts'].lines.total).toBeGreaterThan(0);
        expect(summary.files['src/notLoaded.ts'].lines.covered).toBe(0);
        expect(summary.files['src/notLoaded.ts'].functions).toMatchObject({ covered: 0, total: 1 });
        expect(Object.keys(summary.scopes.entry.files)).toEqual(['src/index.ts']);
        expect(Object.keys(summary.scopes.client.files).sort()).toEqual(['src/client/page.ts', 'src/client/types.ts']);
        expect(summary.scopes.client.files['src/client/types.ts'].functions).toMatchObject({ covered: 0, total: 0, pct: 0 });
        expect(summary.files['src/officialDocs.ts'].branches).toMatchObject({ total, covered });
      }
      const ts = 'src/officialDocs.ts';
      const js = 'dist/officialDocs.js';
      const partial = [sample(ts, branches.slice(0, 6), 1), sample(ts, branches.slice(6, 12), 0)];
      const dist = sample(js, [...branches.slice(6, 12).reverse(), ...branches.slice(12, 16)], 1);
      report([sample(ts, branches.slice(0, 12), 1)], 12, 12);
      report(partial, 12, 6);
      report([...partial, dist], 12, 12);
      report([dist], 10, 10);
      report([sample(ts, branches, 0), sample(js, [...branches].reverse(), 1)], 24, 24);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

test.describe('构建检查命令', { platforms: ['node'], tags: ['standards'] }, () => {
  test('检查插件入口、浏览器加载器和产物对应关系', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-build-'));
    try {
      const script = join(root, 'scripts/check-build.ts');
      put(cwd, 'package.json', '{"type":"module"}');
      put(cwd, 'src/index.ts', pluginEntry);
      put(cwd, 'dist/index.js', pluginEntry.padEnd(20_000));
      put(cwd, 'dist/client.js', moduleLoader);
      expect(runCli(cwd, script, 0)).toBe('check-build: passed');
      put(cwd, 'dist/client.js', 'console.log(1)');
      const browser = runCli(cwd, script, 1);
      expect(browser).toContain('client.js 没有调到 window.__ModuleLoader__.load');
      expect(browser).toContain('client.js 没有执行 .load(...)');
      put(cwd, 'dist/client.js', moduleLoader);
      put(cwd, 'dist/stale.js', 'export {};');
      expect(runCli(cwd, script, 1)).toBe('check-build failed:\ndist/stale.js 没有对应 src 源码');
      put(cwd, 'src/missing.ts', 'export {};');
      expect(runCli(cwd, script, 1)).toContain('src/missing.ts 缺少对应 dist 产物');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('客户端 gzip、单模块 raw 和总 raw 预算分别独立拦截', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-budget-'));
    try {
      const script = join(root, 'scripts/check-build.ts');
      const unitRaw = 200_000;
      const eightModules = Array.from({ length: 8 }, () => unitRaw);
      const clientAtBudget = clientAtGzipSize(moduleLoader, 100_000, 200_000);
      const clientGzipOver = clientAtGzipSize(moduleLoader, 100_001, 200_000);
      const clientModuleAtBudget = clientAtGzipSize(moduleLoader, 100_000, 250_000);
      const clientModuleOver = clientAtGzipSize(moduleLoader, 100_000, 250_001);
      writeBuildArtifacts(cwd, { client: clientAtBudget, indexRaw: unitRaw, moduleRaw: eightModules });
      expect(runCli(cwd, script, 0)).toBe('check-build: passed');
      writeBuildArtifacts(cwd, { client: clientGzipOver, indexRaw: unitRaw, moduleRaw: eightModules });
      expect(runCli(cwd, script, 1)).toBe('check-build failed:\ndist/client.js gzip is 100001 bytes, above the 100000-byte client budget');
      const moduleAtBudget = [unitRaw - 50_000, ...eightModules.slice(1)];
      writeBuildArtifacts(cwd, { client: clientModuleAtBudget, indexRaw: unitRaw, moduleRaw: moduleAtBudget });
      expect(runCli(cwd, script, 0)).toBe('check-build: passed');
      const moduleOverBudget = [unitRaw - 50_001, ...eightModules.slice(1)];
      writeBuildArtifacts(cwd, { client: clientModuleOver, indexRaw: unitRaw, moduleRaw: moduleOverBudget });
      expect(runCli(cwd, script, 1)).toBe('check-build failed:\ndist/client.js is 250001 bytes, above the 250000-byte module budget');
      const moduleFileOver = [...eightModules];
      moduleFileOver[0] = 250_001;
      moduleFileOver[7] = 149_999;
      writeBuildArtifacts(cwd, { client: clientAtBudget, indexRaw: unitRaw, moduleRaw: moduleFileOver });
      expect(runCli(cwd, script, 1)).toBe('check-build failed:\ndist/module-0.js is 250001 bytes, above the 250000-byte module budget');
      const totalOver = [...eightModules];
      totalOver[0] = 200_001;
      writeBuildArtifacts(cwd, { client: clientAtBudget, indexRaw: unitRaw, moduleRaw: totalOver });
      expect(runCli(cwd, script, 1)).toBe('check-build failed:\ndist total is 2000001 bytes, above the 2000000-byte output budget');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

test.describe('离线评测命令', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('指令或技能缺失、路径越界和同名技能冲突时，在请求模型前停止评测', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-profile-'));
    try {
      const file = join(cwd, 'profile.json');
      const args = [join(root, 'tests/agent-eval/cli.ts'), '--profile', file, '--case', 'invalid-profile-probe'];
      for (const override of [
        { agentsFile: 'absent.md' },
        { agentsFileByEnv: { dsh: 'absent.md' } },
        { agentsFileByEnv: { dsg: 'dsh-workspace.md' } },
        { includeHostToolGuidance: 'false' },
        { agentsText: ' ' },
        { agentText: 'typo' },
        { toolDescriptionOverrides: ['invalid'] },
        { toolDescriptionOverrides: { web_search: false } },
        { toolDescriptionOverrides: { web_fetch: '  ' } },
        { toolParamDescriptionOverrides: { web_fetch: { url: 2 } } },
        { toolParamDescriptionOverrides: { web_fetch: 'url' } },
        { systemPromptExtra: 2 },
        { agentsFile: 'dsh-workspace.md', agentsText: 'mix' },
        { agentsFile: '../codex-baseline.md' },
        { skillNames: [['ego-browser']] },
        { skillNames: ['absent'] },
        { skillFiles: ['absent.json'] },
        { skills: [{ name: 'no-content' }] },
        { skills: ['a', 'b'].map((name) => ({ id: 'same', name, description: 'probe', content: name })) },
        { skillNames: ['ego-browser'], skillFiles: ['ego-browser-v1.json'] },
      ]) {
        writeFileSync(file, JSON.stringify({ id: 'probe', description: 'probe', ...override }));
        const result = spawnSync(process.execPath, args, {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
          env: { ...process.env, EVAL_LLM_BASE_URL: 'http://127.0.0.1:1/v1', EVAL_LLM_API_KEY: 'offline', EVAL_LLM_MODEL: 'offline' },
        });
        expect(result.status, JSON.stringify(override)).toBe(1);
        expect(result.stderr).toContain('Invalid evaluation material');
        expect(result.stdout).not.toContain('SUMMARY');
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('缺参、重复参数、空样本或无效并发数不会产生空评测报告', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-empty-plan-'));
    try {
      const script = join(root, 'tests/agent-eval/cli.ts');
      const scenario = 'codex-firecrawl-objective-param';
      const invalidValue = 'Each evaluation option requires a single non-empty value';
      for (const { args, reason } of [
        { args: ['--case', 'absent-case-id'], reason: 'No matching evaluation cases' },
        { args: ['--case', scenario, '--profile'], reason: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' },
        { args: ['--case', scenario, '--profile', ''], reason: invalidValue },
        { args: ['--case', scenario, '--case', 'absent-case-id'], reason: invalidValue },
        { args: ['--case', scenario, '--concurrency', 'invalid'], reason: 'Invalid evaluation concurrency' },
      ]) {
        const result = spawnSync(process.execPath, [script, ...args], {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
          env: { ...process.env, EVAL_LLM_BASE_URL: 'http://127.0.0.1:1/v1', EVAL_LLM_API_KEY: 'offline', EVAL_LLM_MODEL: 'offline' },
        });
        expect(result.status, JSON.stringify(args)).toBe(1);
        expect(result.stderr, JSON.stringify(args)).toContain(reason);
        expect(result.stdout).not.toContain('SUMMARY');
        expect(existsSync(join(cwd, '.e2e'))).toBe(false);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('历史指令按环境隔离，只有显式调用 skill 后模型才能读到正文', async () => {
    const dir = join(root, 'tests/agent-eval');
    const requests: string[] = [];
    const server = createServer((request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        requests.push(body);
        const invoke = requests.length === 1 && requestedName;
        const call = { id: 'read', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ name: requestedName }) } };
        const message = invoke ? { role: 'assistant', content: null, tool_calls: [call] } : { role: 'assistant', content: 'done' };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'local',
            object: 'chat.completion',
            created: 1,
            model: 'offline',
            choices: [{ index: 0, message, finish_reason: invoke ? 'tool_calls' : 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
          }),
        );
      });
    });
    let requestedName = '';
    const cwd = mkdtempSync(join(tmpdir(), 'reach-agent-context-'));
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('本地评测端口不可用');
      for (const [environment, profile, agent, skillId, caseId, name] of [
        ['codex', 'baseline', null, null],
        ['dsh', 'baseline', null, null],
        ['codex', 'baseline-codex-agents', 'codex-baseline', null],
        ['codex', 'baseline-codex-agents', 'codex-baseline', null, 'codex-ego-newtab-recovery'],
        ['codex', 'baseline-codex-ego-skill', 'codex-baseline', 'ego-browser'],
        ['codex', 'baseline-codex-ego-skill', 'codex-baseline', 'ego-browser', undefined, ''],
        ['codex', 'baseline-codex-ego-skill', 'codex-baseline', 'ego-browser', undefined, 'missing-skill'],
        ['dsh', 'baseline-dsh-agents', 'dsh-workspace', null],
        ['codex', 'improved-v1', 'codex-baseline-v1', 'ego-browser-v1'],
        ['dsh', 'improved-v1', 'dsh-workspace-v1', 'ego-browser-v1'],
      ] as const) {
        requests.length = 0;
        requestedName = name ?? (skillId ? 'ego-browser' : '');
        const scenario = caseId ?? (environment === 'codex' ? 'codex-firecrawl-objective-param' : 'dsh-claim-citation');
        const args = [
          join(dir, 'cli.ts'),
          '--case',
          scenario,
          '--profile',
          join(dir, 'profiles', profile + '.json'),
          '--out',
          cwd,
          '--label',
          scenario + '-' + profile,
          '--concurrency',
          '1',
        ];
        await promisify(execFile)(process.execPath, args, {
          cwd,
          windowsHide: true,
          timeout: 45_000,
          env: {
            ...process.env,
            EVAL_LLM_BASE_URL: 'http://127.0.0.1:' + address.port + '/v1',
            EVAL_LLM_API_KEY: 'offline',
            EVAL_LLM_MODEL: 'offline',
          },
        });
        const report = JSON.parse(readFileSync(join(cwd, scenario + '-' + profile + '.json'), 'utf8'));
        expect(report.profileId).toBe(profile);
        expect(report.results, profile).toMatchObject([
          { id: scenario, environment, answer: 'done', toolsCalled: requestedName ? ['skill'] : [] },
        ]);
        expect(requests, profile).toHaveLength(requestedName ? 2 : 1);
        const first = JSON.parse(requests[0]);
        const system = first.messages.find((message: { role: string }) => message.role === 'system')?.content;
        expect(typeof system).toBe('string');
        expect(report.results[0].context).toEqual({
          profileId: profile,
          promptBytes: Buffer.byteLength(system),
          promptHash: createHash('sha256').update(system).digest('hex'),
          workspaceBytes: agent ? readFileSync(join(dir, 'agents', agent + '.md')).length : 0,
          availableSkills: skillId ? [skillId] : [],
          openedSkills: requestedName === 'ego-browser' ? [skillId] : [],
        });
        if (agent) {
          expect(system).toContain(readFileSync(join(dir, 'agents', agent + '.md'), 'utf8'));
          const other = environment === 'codex' ? 'dsh-workspace' : 'codex-baseline';
          for (const suffix of ['', '-v1']) expect(system).not.toContain(readFileSync(join(dir, 'agents', other + suffix + '.md'), 'utf8'));
        } else {
          expect(system).not.toContain('# Workspace instructions');
        }
        const tools = first.tools.map((tool: { function: { name: string } }) => tool.function.name);
        expect(tools.includes('skill')).toBe(skillId !== null);
        if (profile === 'improved-v1') {
          const overrides = JSON.parse(readFileSync(join(dir, 'profiles', profile + '.json'), 'utf8'));
          const search = first.tools[tools.indexOf('web_search')].function;
          expect(search.description).toBe(overrides.toolDescriptionOverrides.web_search);
          expect(search.parameters.properties.queries.description).toBe(overrides.toolParamDescriptionOverrides.web_search.queries);
          expect(first.tools[tools.indexOf('web_fetch')].function.description).toBe(overrides.toolDescriptionOverrides.web_fetch);
        }
        if (skillId) {
          const skill = JSON.parse(readFileSync(join(dir, 'skills', skillId + '.json'), 'utf8'));
          expect(skill.id).toBe(skillId);
          expect(system).toContain(skill.description);
          expect(system).not.toContain(skill.content);
          if (!requestedName) continue;
          const followUp = JSON.parse(requests[1]);
          const result = followUp.messages.find(
            (message: { role: string; tool_call_id?: string }) => message.role === 'tool' && message.tool_call_id === 'read',
          );
          if (requestedName === 'ego-browser') expect(result.content).toContain(skill.content);
          else expect(result.content).not.toContain(skill.content);
        }
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
