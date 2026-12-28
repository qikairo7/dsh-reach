import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');

function put(cwd: string, path: string, contents: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

test.describe('覆盖率报告命令', { platforms: ['node'], tags: ['standards'] }, () => {
  test('只统计运行时源码，跨运行时按源码位置合并乱序分支且分母保持不变', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-coverage-'));
    try {
      const lines = Array.from({ length: 24 }, (_, i) => 'flag && handleConditionalBranch' + String(i).padStart(2, '0') + '();\n');
      const source = lines.join('');
      const prelude = 'void 0;\n';
      for (const path of ['src/officialDocs.ts', 'src/host.ts', 'src/index.ts', 'src/client/page.ts']) put(cwd, path, source);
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
        expect(Object.keys(summary.files).sort()).toEqual(['src/host.ts', 'src/officialDocs.ts']);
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

test.describe('离线评测命令', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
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
        const invoke = requests.length === 1 && requestSkill;
        const call = { id: 'read', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ name: 'ego-browser' }) } };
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
    let requestSkill = false;
    const cwd = mkdtempSync(join(tmpdir(), 'reach-agent-context-'));
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('本地评测端口不可用');
      for (const [environment, profile, agent, skillId] of [
        ['codex', 'baseline', null, null],
        ['dsh', 'baseline', null, null],
        ['codex', 'baseline-codex-agents', 'codex-baseline', null],
        ['codex', 'baseline-codex-ego-skill', 'codex-baseline', 'ego-browser'],
        ['dsh', 'baseline-dsh-agents', 'dsh-workspace', null],
        ['codex', 'improved-v1', 'codex-baseline-v1', 'ego-browser-v1'],
        ['dsh', 'improved-v1', 'dsh-workspace-v1', 'ego-browser-v1'],
      ] as const) {
        requests.length = 0;
        requestSkill = skillId !== null;
        const scenario = environment === 'codex' ? 'codex-firecrawl-objective-param' : 'dsh-claim-citation';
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
        expect(report.results, profile).toMatchObject([
          { id: scenario, environment, answer: 'done', toolsCalled: skillId ? ['skill'] : [] },
        ]);
        expect(requests, profile).toHaveLength(skillId ? 2 : 1);
        const first = JSON.parse(requests[0]);
        const system = first.messages.find((message: { role: string }) => message.role === 'system')?.content;
        expect(typeof system).toBe('string');
        if (agent) {
          expect(system).toContain(readFileSync(join(dir, 'agents', agent + '.md'), 'utf8'));
          const other = environment === 'codex' ? 'dsh-workspace' : 'codex-baseline';
          for (const suffix of ['', '-v1']) expect(system).not.toContain(readFileSync(join(dir, 'agents', other + suffix + '.md'), 'utf8'));
        } else {
          expect(system).not.toContain('# Workspace instructions');
        }
        const tools = first.tools.map((tool: { function: { name: string } }) => tool.function.name);
        expect(tools.includes('skill')).toBe(requestSkill);
        if (skillId) {
          const skill = JSON.parse(readFileSync(join(dir, 'skills', skillId + '.json'), 'utf8'));
          expect(skill.id).toBe(skillId);
          expect(system).toContain(skill.description);
          expect(system).not.toContain(skill.content);
          const followUp = JSON.parse(requests[1]);
          const result = followUp.messages.find(
            (message: { role: string; tool_call_id?: string }) => message.role === 'tool' && message.tool_call_id === 'read',
          );
          expect(result.content).toContain(skill.content);
        }
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
