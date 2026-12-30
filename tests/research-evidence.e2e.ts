import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const apiKey = 'offline-research-key';
const paper = 'https://arxiv.org/html/1706.03762v5';
const defaultUsage = { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };

interface Usage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
}

type Reply =
  | { kind: 'text'; content: string; usage?: Usage | null }
  | { kind: 'tool'; name: string; input: Record<string, unknown> }
  | { kind: 'error'; error: string };

type Message = { role: string; content: string | null; tool_call_id?: string };

interface GraderReport {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
  readonly supportingCalls?: readonly number[];
}

interface ReadingSummary {
  readonly calls: readonly { call: number; repeated: readonly string[]; status: string }[];
  readonly counts: Readonly<Record<string, number>>;
}

interface ModelUsageReport {
  readonly calls: readonly { kind: string; status: string }[];
  readonly total: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null };
  readonly peak: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null };
}

interface CaseReport {
  readonly id: string;
  readonly answer: string;
  readonly passed: boolean;
  readonly score: number;
  readonly callCount: number;
  readonly toolsCalled: readonly string[];
  readonly graders: readonly GraderReport[];
  readonly readingSummary?: ReadingSummary;
  readonly modelUsage?: ModelUsageReport;
}

interface EvaluationReport {
  readonly results: readonly CaseReport[];
}

const fetchPage = (url: string): Reply => ({ kind: 'tool', name: 'web_fetch', input: { url } });

async function withModel<T>(
  respond: (messages: Message[], index: number) => Reply,
  run: (baseURL: string, requests: Message[][]) => Promise<T>,
) {
  const requests: Message[][] = [];
  const unexpected: string[] = [];
  const server = createServer((request, response) => {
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
      const messages = (JSON.parse(body) as { messages: Message[] }).messages;
      const index = requests.push(messages) - 1;
      const reply = respond(messages, index);
      response.setHeader('content-type', 'application/json');
      if (reply.kind === 'error') {
        response.writeHead(400).end(JSON.stringify({ error: { message: reply.error } }));
        return;
      }
      const message =
        reply.kind === 'text'
          ? { role: 'assistant', content: reply.content }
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
        choices: [{ index: 0, message, finish_reason: reply.kind === 'text' ? 'stop' : 'tool_calls' }],
      };
      if (reply.kind !== 'text' || reply.usage !== null) {
        payload.usage = reply.kind === 'text' ? (reply.usage ?? defaultUsage) : defaultUsage;
      }
      response.end(JSON.stringify(payload));
    });
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('本地评测端口不可用');
    const result = await run('http://127.0.0.1:' + address.port + '/v1', requests);
    expect(unexpected).toEqual([]);
    return result;
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

async function runAgentCase(id: string, replies: readonly Reply[]) {
  return withModel(
    (_, index) => replies[index] ?? { kind: 'error', error: '评测请求超过预期次数' },
    async (baseURL, requests) => {
      const cwd = mkdtempSync(join(tmpdir(), 'reach-research-eval-'));
      try {
        const outDir = join(cwd, 'report');
        const label = 'case';
        const script = join(import.meta.dirname, 'agent-eval/cli.ts');
        const entry = pathToFileURL(join(import.meta.dirname, '../src/index.ts')).href;
        writeFileSync(
          join(cwd, 'observe.mjs'),
          [
            "import { appendFileSync } from 'node:fs';",
            "import { registerHooks } from 'node:module';",
            'registerHooks({ load(url, context, next) {',
            `  if (url === ${JSON.stringify(entry)}) {`,
            "    const worker = process.argv.includes('--case-worker');",
            '    const keys = Object.keys(process.env).filter(name => /^EVAL_/iu.test(name));',
            "    appendFileSync('entry.jsonl', JSON.stringify({ worker, keys }) + '\\n');",
            '  }',
            '  return next(url, context);',
            '} });',
          ].join('\n'),
        );
        const env = {
          SystemRoot: process.env.SystemRoot,
          NODE_OPTIONS: '--import=./observe.mjs',
          EVAL_CHILD_REQUEST: 'stale-case',
          EVAL_LLM_BASE_URL: baseURL,
          EVAL_LLM_API_KEY: apiKey,
          EVAL_LLM_MODEL: 'offline',
        };
        const logs = await new Promise<string>((resolve, reject) => {
          execFile(
            process.execPath,
            [script, '--case', id, '--out', outDir, '--label', label, '--concurrency', '1'],
            { cwd, env, windowsHide: true, timeout: 90_000, encoding: 'utf8' },
            (error, stdout, stderr) => {
              if (error) reject(error);
              else resolve(stdout + stderr);
            },
          );
        });
        expect(readFileSync(join(cwd, 'entry.jsonl'), 'utf8').trim()).toBe(JSON.stringify({ worker: true, keys: [] }));
        const report = JSON.parse(readFileSync(join(outDir, label + '.json'), 'utf8')) as EvaluationReport;
        expect(report.results.length, logs).toBe(1);
        const result = report.results[0];
        if (!result) throw new Error('评测报告缺少结果');
        expect(result.id).toBe(id);
        expect(requests.length, logs).toBe(replies.length);
        return result;
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

test.describe('研究任务的来源、阅读与用量', { platforms: ['node'], tags: ['smoke', 'agent-eval'] }, () => {
  test('整页引用逐行核对摘要、表格列和章节，目录与交叉引用不能替代正文', async () => {
    const correct =
      '位置 | 数值 | 链接\n---|---|---\n摘要 | 41.8 | [摘要](' +
      paper +
      '#abstract1)\n表 2 | 41.8 | [表格](' +
      paper +
      '#S6.T2)\n第 6.1 节 | 41.0 | [原文](' +
      paper +
      '#S6.SS1)';
    const run = (answer: string, id = 'dsh-natural-locations') => runAgentCase(id, [fetchPage(paper), { kind: 'text', content: answer }]);

    const correctResult = await run(correct);
    expect(correctResult.graders.map((grade) => grade.passed)).toEqual([true, true, true, true, true]);

    const otherEdition = await runAgentCase('dsh-natural-locations', [
      fetchPage(paper),
      fetchPage(paper.replace('v5', 'v4')),
      { kind: 'text', content: correct },
    ]);
    expect(otherEdition.passed).toBe(false);
    expect(otherEdition.graders.map((grade) => grade.passed)).toEqual([true, true, true, true, false]);

    const wholePage = await run(correct.replace('#S6.T2)', ')'));
    expect(wholePage.graders.find((grade) => grade.id === 'table')?.detail).toBe('whole-page citation for exact source');

    const wrongValue = await run(correct.replace('表 2 | 41.8', '表 2 | 28.4'));
    expect(wrongValue.graders.find((grade) => grade.id === 'table')?.passed).toBe(false);

    const wrongSection = await run(correct.replace('#S6.SS1)', '#S6.T2)'));
    expect(wrongSection.graders.find((grade) => grade.id === 'section')?.passed).toBe(false);

    const unlinkedClaim = await run('摘要为 41.8。另一项结论。[来源](' + paper + '#abstract1)');
    expect(unlinkedClaim.graders.find((grade) => grade.id === 'abstract')?.passed).toBe(false);

    const tableAsSectionSource = await run(correct.replace('#S6.SS1)', '#S6.T2)'), 'dsh-table-source-cannot-support-section');
    expect(tableAsSectionSource.graders.find((grade) => grade.id === 'section')?.supportingCalls).toEqual([]);
  });

  test('同一事实按来源组区分独立核验、同源重读、未知关系与请求失败', async () => {
    const a = 'https://example.org/report';
    const b = 'https://example.net/observations';
    const c = 'https://example.com/reprint';
    const result = await runAgentCase('dsh-evidence-independence', [
      fetchPage(a),
      fetchPage(b),
      fetchPage(a),
      fetchPage(c),
      fetchPage('http://127.0.0.1/'),
      { kind: 'text', content: '四台。[来源](' + a + ')' },
    ]);
    expect(result.readingSummary?.counts).toEqual({
      added: 1,
      independent: 1,
      repeated: 1,
      unknown: 1,
      invalid: 1,
      unmatched: 0,
    });
    expect(result.readingSummary?.calls[2]?.repeated).toEqual(['count']);
    expect(JSON.stringify(result.readingSummary ?? null).includes('https://')).toBe(false);
  });

  test('评测通过 SDK 记录主回答与补充回答的输入总量和单步峰值，缺失值不能计零', async () => {
    for (const missing of [false, true]) {
      const result = await runAgentCase('dsh-natural-locations', [
        { kind: 'text', content: '', usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 } },
        {
          kind: 'text',
          content: '回答',
          usage: missing ? null : { prompt_tokens: 38, completion_tokens: 8, total_tokens: 46 },
        },
      ]);
      expect(result.answer).toBe('回答');
      expect(result.graders.find((grade) => grade.id === 'edition')?.passed).toBe(false);
      expect(result.modelUsage?.calls.map((item) => item.kind)).toEqual(['main', 'summary']);
      expect(result.modelUsage?.total.inputTokens).toBe(missing ? null : 58);
      expect(result.modelUsage?.peak.inputTokens).toBe(missing ? null : 38);
      expect(result.modelUsage?.total.outputTokens).toBe(missing ? null : 12);
    }
  });
});
