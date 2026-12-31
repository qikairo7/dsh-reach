import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, test } from 'e2e';

test('一个评测 worker 依赖失败时停止其他 worker，且不再领取后续用例', { platforms: ['node'] }, async () => {
  test.setTimeout(45_000);
  const parent = join(import.meta.dirname, '../.e2e');
  mkdirSync(parent, { recursive: true });
  const cwd = mkdtempSync(join(parent, 'agent-eval-cancel-'));
  const fixture = join(cwd, 'tests', 'agent-eval');
  const state = join(cwd, 'state.jsonl');
  const report = join(cwd, 'report');
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'offline',
          choices: [{ index: 0, message: { role: 'assistant', content: 'fixture answer' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  let child: ReturnType<typeof spawn> | undefined;
  try {
    cpSync(join(import.meta.dirname, 'agent-eval'), fixture, { recursive: true });
    cpSync(join(import.meta.dirname, '../src'), join(cwd, 'src'), { recursive: true });
    mkdirSync(join(cwd, 'config'), { recursive: true });
    cpSync(join(import.meta.dirname, '../config/evaluation-metadata.ts'), join(cwd, 'config/evaluation-metadata.ts'));
    const runnerPath = join(fixture, 'runner.ts');
    const runner = readFileSync(runnerPath, 'utf8');
    writeFileSync(
      runnerPath,
      runner.replace(
        'const { scenario, profile } = jobs[cursor++];',
        "const { scenario, profile } = jobs[cursor++]; (await import('node:fs')).appendFileSync(process.env.FIXTURE_STATE, JSON.stringify({ event: 'claim', id: scenario.id }) + '\\n');",
      ),
    );
    writeFileSync(
      join(fixture, 'runtime.ts'),
      "import { writeFileSync } from 'node:fs';\n" +
        "writeFileSync(process.env.FIXTURE_RUNTIME_OWNER, String(process.pid), { flag: 'wx' });\n" +
        'throw new Error("fixture dependency initialization failed");\n',
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Fixture server has no port');
    child = spawn(process.execPath, [join(fixture, 'cli.ts'), '--out', report, '--label', 'case', '--concurrency', '2'], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FIXTURE_STATE: state,
        FIXTURE_RUNTIME_OWNER: join(cwd, 'runtime-owner'),
        EVAL_LLM_BASE_URL: 'http://127.0.0.1:' + address.port + '/v1',
        EVAL_LLM_API_KEY: 'fixture-key',
        EVAL_LLM_MODEL: 'offline',
      },
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const [code] = await once(child, 'close');
    expect(code).toBe(1);
    expect(stderr).toContain('Cannot load evaluation dependencies (runtime.ts, initialization failed)');
    const claims = readFileSync(state, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { event: string; id: string });
    expect(claims).toHaveLength(2);
    expect(new Set(claims.map((row) => row.id)).size).toBe(2);
    expect(requests).toBeLessThanOrEqual(1);
    expect(existsSync(join(report, 'case.json'))).toBe(false);
    expect(existsSync(join(report, 'case.md'))).toBe(false);
  } finally {
    child?.kill('SIGKILL');
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    rmSync(cwd, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});
