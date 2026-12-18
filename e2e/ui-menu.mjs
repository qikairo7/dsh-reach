import assert from 'node:assert/strict';

export async function checkSettingsMenuOverflow(page) {
  const failures = [];
  const nextFrame = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
  try {
    await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const toggle = '[aria-controls="dsh-reach-advanced"]';
    await page.snapshot({ scope: 'full_page' });
    if ((await page.evaluate((selector) => document.querySelector(selector).getAttribute('aria-expanded'), toggle)) !== 'true') {
      await page.click(toggle);
      await page.waitForFunction(() => document.querySelector('#dsh-reach-advanced')?.dataset.open === 'true');
    }
    await page.click('#dsh-reach-advanced-tab-fetch');
    await page.click('[data-field="fetchMode"] .dshws-field-control button');
    await page.waitForSelector('[role="menuitem"]');
    await nextFrame();
    const menu = await page.evaluate(() => {
      const trigger = document.querySelector('[data-field="fetchMode"] .dshws-field-control button');
      const current = trigger.textContent.trim();
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent.trim() !== current);
      const rect = item.getBoundingClientRect();
      const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const hit = document.elementFromPoint(center.x, center.y);
      const clippers = [];
      for (let node = item.parentElement; node !== null; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (['visible', 'clip'].includes(style.overflowX) && ['visible', 'clip'].includes(style.overflowY)) continue;
        const bounds = node.getBoundingClientRect();
        if (rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom) {
          clippers.push({
            className: node.className,
            overflow: `${style.overflowX}/${style.overflowY}`,
            bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
          });
        }
      }
      return {
        current,
        label: item.textContent.trim(),
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        center,
        hitOwn: hit === item || item.contains(hit),
        hit: hit === null ? null : `${hit.tagName}.${hit.className}`,
        clippers,
      };
    });
    console.log(JSON.stringify(menu));
    if (!menu.hitOwn) failures.push(`Menu center hit ${menu.hit}, clipped by ${JSON.stringify(menu.clippers)}`);
    await page.mouse.click(menu.center.x, menu.center.y, { label: 'Choose the other fetch mode' });
    await nextFrame();
    const selected = await page.evaluate(() => ({
      label: document.querySelector('[data-field="fetchMode"] .dshws-field-control button').textContent.trim(),
      open: document.querySelectorAll('[role="menuitem"]').length,
    }));
    if (selected.label !== menu.label || selected.open !== 0)
      failures.push(`Pointer selection did not choose ${menu.label}: ${JSON.stringify(selected)}`);
    if (selected.open > 0) {
      await page.keyboard.press('Escape');
      await nextFrame();
    }
    if ((await page.evaluate((selector) => document.querySelector(selector).getAttribute('aria-expanded'), toggle)) === 'true') {
      await page.click(toggle);
      await page.waitForFunction(() => document.querySelector('#dsh-reach-advanced')?.dataset.open === 'false');
      await nextFrame();
    }
    const collapsed = await page.evaluate(() => {
      const body = document.querySelector('#dsh-reach-advanced');
      const inner = body.querySelector('.dshws-global-advanced-inner');
      const style = getComputedStyle(body);
      return {
        height: body.getBoundingClientRect().height,
        visibility: style.visibility,
        overflow: getComputedStyle(inner).overflowX,
        menu: document.querySelectorAll('[role="menuitem"]').length,
      };
    });
    console.log(JSON.stringify({ selected, collapsed }));
    if (collapsed.height !== 0 || collapsed.visibility !== 'hidden' || collapsed.overflow !== 'hidden' || collapsed.menu !== 0) {
      failures.push(`Collapsed container still exposes content: ${JSON.stringify(collapsed)}`);
    }
    assert.deepEqual(failures, []);
  } finally {
    await page.cdp('Emulation.setEmulatedMedia', { features: [] });
  }
}
