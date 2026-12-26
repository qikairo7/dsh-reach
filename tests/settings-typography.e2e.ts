import { expect } from 'e2e';
import { dshTest, openDshSettings } from './support/dsh.ts';

dshTest.describe('设置页排版', () => {
  dshTest('宽屏和窄屏都能区分选项与说明，文字不会横向溢出', { tags: ['smoke'] }, async ({ app, browser, dsh, screen }) => {
    await openDshSettings(app, screen, dsh);
    const settings = browser.locator('[data-page="settings"]:not([aria-busy="true"])');
    await settings.waitFor();
    const results = [];
    for (const width of [1710, 1024, 640, 390]) {
      await browser.setViewport({ width, height: 1360 });
      await browser.locator('[data-fetch-policy]').waitFor();
      const layout = await browser.evaluate(() => {
        type Box = { clientWidth: number; scrollWidth: number; getBoundingClientRect(): { width: number } };
        const page = globalThis as unknown as {
          document: { querySelector(selector: string): Box; querySelectorAll(selector: string): Box[] };
          getComputedStyle(node: Box): { fontSize: string; fontWeight: string; lineHeight: string };
        };
        const style = (selector: string) => page.getComputedStyle(page.document.querySelector(selector));
        const title = style('.dshws-section-title');
        const label = style('.dshws-primary .dshws-field-label');
        const note = style('[data-fetch-policy]');
        const boxes = page.document.querySelectorAll(
          '[data-page="settings"], .dshws-primary-note, .dshws-service-nameblock, .dshws-service-description',
        );
        return {
          hierarchy: parseFloat(title.fontSize) > parseFloat(label.fontSize) && Number(label.fontWeight) > Number(note.fontWeight),
          readable: parseFloat(note.lineHeight) >= parseFloat(note.fontSize) * 1.5,
          fits: [...boxes].every((box) => box.getBoundingClientRect().width === 0 || box.scrollWidth <= box.clientWidth + 1),
        };
      });
      await settings.screenshot(`settings-type-${width}`);
      results.push({ width, ...layout });
    }

    for (const row of results) expect(row, String(row.width)).toMatchObject({ hierarchy: true, readable: true, fits: true });
  });
});
