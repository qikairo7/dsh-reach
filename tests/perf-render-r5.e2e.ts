import { expect } from 'e2e';
import { dshTest, openDshSettings, selectService } from './support/dsh.ts';

dshTest.describe('设置页真实渲染性能', () => {
  dshTest('探测按钮同帧重复点击只发送一个请求并保持结果可见', { tags: ['smoke', 'good'] }, async ({ app, browser, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    await selectService(screen, 'Keenable');

    const probe = browser.locator('[data-probe="keenable:search"]');
    await expect(probe).toBeVisible();
    await expect(probe.getByRole('button')).toBeEnabled();
    const measurements = await browser.evaluate(async () => {
      type ProbeWindow = {
        fetch: typeof fetch;
        __probeCalls: number;
        document: { querySelector(selector: string): { click(): void; getAttribute(name: string): string | null } | null };
      };
      const state = globalThis as unknown as ProbeWindow;
      const originalFetch = state.fetch.bind(globalThis);
      const calls: number[] = [];
      state.__probeCalls = 0;
      state.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.endsWith('/dsh-reach/health')) return originalFetch(input, init);
        state.__probeCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return new Response(JSON.stringify({ ok: true, latencyMs: 7, keySlot: 1, count: 2, statusCode: 200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };
      const button = state.document.querySelector('[data-probe="keenable:search"] button');
      if (button === null) throw new Error('probe button is absent');
      for (let round = 0; round < 7; round += 1) {
        state.__probeCalls = 0;
        for (let index = 0; index < 20; index += 1) button.click();
        const startedCalls = state.__probeCalls;
        if (startedCalls === 0) throw new Error('probe did not start synchronously');
        while (button.getAttribute('aria-busy') !== 'true') await new Promise((resolve) => setTimeout(resolve, 0));
        while (button.getAttribute('aria-busy') !== 'false') await new Promise((resolve) => setTimeout(resolve, 0));
        calls.push(state.__probeCalls);
      }
      state.fetch = originalFetch;
      return calls;
    });

    expect(measurements).toEqual([1, 1, 1, 1, 1, 1, 1]);
    await expect(probe.getByRole('button')).toHaveAttribute('aria-busy', 'false');
    await expect(probe.getByRole('status')).not.toBeEmpty();
  });
});
