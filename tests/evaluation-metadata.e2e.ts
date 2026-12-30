import { expect, test } from 'e2e';
import { sanitizeJsonReport } from '../config/evaluation-metadata.ts';
import { rejectEvaluationConfiguration } from './support/evaluation-cli.ts';

test('报告脱敏覆盖对象键并拒绝脱敏后的键冲突', () => {
  const text = JSON.stringify({ 'C:/private/key': 'value', nested: { 'owner@example.com': 'fixture-key' } });
  const sanitized = sanitizeJsonReport(text, process.cwd(), ['fixture-key']);
  expect(sanitized).not.toContain('C:/private');
  expect(sanitized).not.toContain('owner@example.com');
  expect(sanitized).not.toContain('fixture-key');
  let rejected = false;
  try {
    sanitizeJsonReport('{"C:/private":"a","<private-path>":"b"}', process.cwd());
  } catch (error) {
    rejected = error instanceof Error && error.message.includes('collide');
  }
  expect(rejected).toBe(true);
});

test('工具与 Agent 评测在模型请求前拒绝不安全模型标识', async () => {
  for (const target of ['tools', 'agent'] as const) {
    await rejectEvaluationConfiguration(target, { model: 'https://private.example/model' });
    await rejectEvaluationConfiguration(target, { model: 'C:/private/model' });
  }
});
