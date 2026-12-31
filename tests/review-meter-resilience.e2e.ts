import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const METRICS_CLI = join(ROOT, 'scripts/pr-review/metrics.ts');
const MODEL_CLI = join(ROOT, 'scripts/pr-review/cloud-model.ts');

function write(root: string, path: string, content: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

test.describe('审查请求重试与计量展示', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('部分请求未返回 Token 时仍展示已知 Token 并标明缺失次数，全部缺失时保持未知', () => {
    const root = mkdtempSync(join(tmpdir(), 'meter-usage-'));
    try {
      const head = 'a'.repeat(40);
      const payload = {
        merged: [],
        labels: [],
        calls: [
          { id: '10.1.1', pr: 1, head, role: 'ocr-total', input: 1000, output: 200, usd: null },
          { id: '10.1.2', pr: 1, head, role: 'regression', input: 300, output: 50, usd: null },
          { id: '10.1.3', pr: 1, head, role: 'acceptance', input: null, output: null, usd: null },
        ],
      };
      write(root, 'input.json', JSON.stringify(payload));
      const result = spawnSync(process.execPath, [METRICS_CLI, join(root, 'input.json')], {
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('- 输入 Token：1300（另有 1 次未返回）');
      expect(result.stdout).toContain('- 输出 Token：250（另有 1 次未返回）');
      expect(result.stdout).toContain('- 合计 Token：1550（另有 2 次未返回）');
      expect(result.stdout).toContain('- 费用（USD）：未知');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('模型请求遇到 503 时有限重试并计入全部尝试用量，非法重试参数直接拒绝', () => {
    const root = mkdtempSync(join(tmpdir(), 'model-retry-'));
    try {
      const preload = join(root, 'fake-fetch.mjs');
      write(
        root,
        'fake-fetch.mjs',
        [
          'import { appendFileSync } from "node:fs";',
          'globalThis.fetch = async () => {',
          '  appendFileSync(process.env.LOG_PATH, "call\\n");',
          '  if (!process.env.TRY_COUNT) process.env.TRY_COUNT = "0";',
          '  const n = Number(process.env.TRY_COUNT) + 1;',
          '  process.env.TRY_COUNT = String(n);',
          '  if (n === 1) return new Response("busy", { status: 503 });',
          '  return Response.json({ choices: [{ finish_reason: "stop", message: { content: "{\\"ok\\":true}" } }], usage: { prompt_tokens: 12, completion_tokens: 4 } });',
          '};',
        ].join('\n'),
      );
      const script = [
        'import { session } from ' + JSON.stringify(pathToFileURL(MODEL_CLI).href) + ';',
        "const s = session({ pr: 7, head: 'a'.repeat(40) });",
        "const r = await s.assess('regression', 'prompt', {});",
        's.record();',
        'console.log(JSON.stringify(r));',
      ].join('\n');
      const logPath = join(root, 'calls.log');
      const outputPath = join(root, 'out');
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, '--input-type=module', '-e', script], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          PATH: process.env.PATH ?? '',
          SystemRoot: process.env.SystemRoot,
          LOG_PATH: logPath,
          MODEL_RETRY_BASE_DELAY_MS: '1',
          GITHUB_OUTPUT: outputPath,
          MODEL_KEY: 'test-key',
          GITHUB_RUN_ID: '77',
          GITHUB_RUN_ATTEMPT: '1',
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual({ ok: true });
      expect(readFileSync(logPath, 'utf8').trim().split(/\r?\n/u)).toHaveLength(2);
      expect(existsSync(outputPath)).toBe(true);
      const meterLine = readFileSync(outputPath, 'utf8').match(/^meter=(.+)$/mu)?.[1];
      const calls = JSON.parse(Buffer.from(meterLine ?? '', 'base64url').toString('utf8'));
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({ role: 'regression', input: null, output: null });
      expect(calls[1]).toMatchObject({ role: 'regression', input: 12, output: 4 });

      const badEnv = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          PATH: process.env.PATH ?? '',
          SystemRoot: process.env.SystemRoot,
          MODEL_RETRY_BASE_DELAY_MS: 'abc',
          MODEL_KEY: 'test-key',
          GITHUB_RUN_ID: '77',
          GITHUB_RUN_ATTEMPT: '1',
        },
      });
      expect(badEnv.status).not.toBe(0);
      expect(badEnv.stderr).toContain('Invalid MODEL_RETRY_BASE_DELAY_MS');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('并发组按 PR 号隔离且新提交可取消同 PR 旧审查', () => {
    const workflow = readFileSync(join(ROOT, '.github/workflows/cloud-review.yml'), 'utf8');
    expect(workflow).toContain('group: cloud-review-ocr-pr-${{ needs.resolve.outputs.pr }}');
    expect(workflow).toContain('group: cloud-review-review-pr-${{ needs.ocr.outputs.pr || inputs.recover_run || github.run_id }}');
    expect(workflow).not.toContain('github.event.workflow_run.pull_requests[0].number');
  });
});
