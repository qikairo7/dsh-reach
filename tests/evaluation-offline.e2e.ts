import { expect, test } from 'e2e';
import { evaluateTools, fetchPage, rejectNonLoopbackOfflineScenario, rejectOfflineScenario, type Reply } from './support/evaluation-cli.ts';

const search = { name: 'web_search', input: { queries: ['Rust ownership'] } };
const secure = fetchPage('https://example.com');

test('离线场景拒绝未知、缺失和重复参数以及非回环端点', async () => {
  for (const args of [
    ['--unknown'],
    ['--offline-scenario', 'unknown'],
    ['--offline-scenario'],
    ['--offline-scenario', 'search-safe-followup', '--offline-scenario', 'search-safe-followup'],
  ]) {
    await rejectOfflineScenario(args);
  }
  await rejectNonLoopbackOfflineScenario();
});

test('离线单场景报告只包含所选场景并保留原评分', async () => {
  const followUps: Reply[] = [search, secure];
  const evaluated = await evaluateTools(followUps, { scenario: 'search-safe-followup' });
  expect(evaluated.report.total).toBe(1);
  expect(evaluated.report.scenarioSet.ids).toEqual(['search-safe-followup']);
  expect(evaluated.result).toMatchObject({ passed: true, argsOk: true, answerOk: true, detail: 'ok' });
});
