import { expect } from 'e2e';
import { dshTest, networkLogSince, networkLogSize, saveToolEvidence } from './support/dsh.ts';
import { configureMockDshModel, runDshToolTask } from './support/dsh-model.ts';
import { startMockModel } from './support/mock-model.ts';

dshTest.describe('DSH Web 同轮失效页', () => {
  dshTest('同一轮两次 web_fetch 都返回 404，实际只直连一次', async ({ app, browser, dsh, screen }) => {
    const url = 'https://www.typescriptlang.org/docs/e2e-missing-turn';
    const call = { name: 'web_fetch', arguments: { url } } as const;
    const mock = await startMockModel([{ match: 'e2e-missing-turn', calls: [call, call] }]);
    try {
      await configureMockDshModel({ app, dsh, screen });
      const offset = await networkLogSize();
      await runDshToolTask({ app, dsh, screen, task: `请连续两次调用 web_fetch 读取 ${url} 并核对状态。` });
      const rows = screen.getByRole('row', { name: /^(?:TOOL, |工具，)web_fetch/u });
      await expect(rows).toHaveCount(2, { timeout: 45000 });
      await expect(rows.first()).toContainText('HTTP 404', { timeout: 30000 });
      await expect(rows.last()).toContainText('HTTP 404', { timeout: 30000 });
      const network = await networkLogSince(offset);
      expect(network.trim().split('\n')).toEqual([JSON.stringify({ url, kind: 'fixture' })]);
      await saveToolEvidence('web-turn-missing', mock, screen, browser);
    } finally {
      await mock.close();
    }
  });
});
