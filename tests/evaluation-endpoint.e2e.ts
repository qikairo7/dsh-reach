import { test } from 'e2e';
import { rejectNonLoopbackOfflineScenario } from './support/evaluation-cli.ts';

test('离线场景参数拒绝非回环模型端点', { platforms: ['node'] }, async () => {
  await rejectNonLoopbackOfflineScenario();
});
