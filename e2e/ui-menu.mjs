import assert from 'node:assert/strict';

export async function checkSettingsMenuOverflow(page) {
  const failures = [];
  let emulatedNarrow = false;
  const nextFrame = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
  const openServiceAdvanced = async () => {
    const toggle = '[data-service-advanced-toggle="firecrawl"]';
    if ((await page.evaluate((selector) => document.querySelector(selector)?.getAttribute('aria-expanded'), toggle)) !== 'true') {
      await page.click(toggle);
      await page.waitForFunction(
        () => document.querySelector('[data-service-advanced-panel="firecrawl"]')?.getAttribute('data-open') === 'true',
      );
    }
    await nextFrame();
  };
  const collapseServiceAdvanced = async () => {
    const toggle = '[data-service-advanced-toggle="firecrawl"]';
    if ((await page.evaluate((selector) => document.querySelector(selector)?.getAttribute('aria-expanded'), toggle)) === 'true') {
      await page.click(toggle);
      await page.waitForFunction(
        () => document.querySelector('[data-service-advanced-panel="firecrawl"]')?.getAttribute('data-open') === 'false',
      );
    }
    await nextFrame();
  };
  const networkTrigger = '[data-field="firecrawlNetworkMode"] .dshws-field-control button';
  const openNetworkMenu = async () => {
    await page.click(networkTrigger);
    await page.waitForFunction(() => document.querySelectorAll('[role="menuitem"]').length === 3);
    await nextFrame();
  };
  const inspectNetworkMenu = (wanted) =>
    page.evaluate((label) => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent.trim() === label);
      if (item === undefined)
        return { missing: true, labels: [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent.trim()) };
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
        label: item.textContent.trim(),
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        center,
        viewport: { width: innerWidth, height: innerHeight },
        withinViewport: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
        hitOwn: hit === item || item.contains(hit),
        hit: hit === null ? null : `${hit.tagName}.${hit.className}`,
        clippers,
      };
    }, wanted);
  const exerciseNetworkMenu = async (scope) => {
    const original = await page.evaluate((selector) => document.querySelector(selector).textContent.trim(), networkTrigger);
    const target = original === '自动' ? '应用直连' : '自动';
    await openNetworkMenu();
    const menu = await inspectNetworkMenu(target);
    console.log(JSON.stringify({ scope, menu }));
    if (menu.missing === true) {
      failures.push(`${scope} network menu option missing: ${JSON.stringify(menu.labels)}`);
      return;
    }
    if (!menu.hitOwn) failures.push(`${scope} network menu center hit ${menu.hit}, clipped by ${JSON.stringify(menu.clippers)}`);
    if (!menu.withinViewport)
      failures.push(`${scope} network menu overflows the viewport: ${JSON.stringify(menu.rect)} in ${JSON.stringify(menu.viewport)}`);
    await page.mouse.click(menu.center.x, menu.center.y, { label: `Choose ${menu.label} network mode` });
    await nextFrame();
    const selected = await page.evaluate(
      (selector) => ({
        label: document.querySelector(selector).textContent.trim(),
        open: document.querySelectorAll('[role="menuitem"]').length,
      }),
      networkTrigger,
    );
    if (selected.label !== menu.label || selected.open !== 0)
      failures.push(`${scope} pointer selection did not choose ${menu.label}: ${JSON.stringify(selected)}`);
    if (selected.open > 0) {
      await page.keyboard.press('Escape');
      await nextFrame();
    }
    if (selected.label === menu.label) {
      await openNetworkMenu();
      const restore = await inspectNetworkMenu(original);
      console.log(JSON.stringify({ scope: `${scope}-restore`, menu: restore }));
      if (restore.missing !== true) {
        if (!restore.hitOwn) failures.push(`${scope} restore center hit ${restore.hit}, clipped by ${JSON.stringify(restore.clippers)}`);
        if (!restore.withinViewport)
          failures.push(
            `${scope} restore menu overflows the viewport: ${JSON.stringify(restore.rect)} in ${JSON.stringify(restore.viewport)}`,
          );
        await page.mouse.click(restore.center.x, restore.center.y, { label: `Restore ${original} network mode` });
        await nextFrame();
      }
      const restored = await page.evaluate(
        (selector) => ({
          label: document.querySelector(selector).textContent.trim(),
          open: document.querySelectorAll('[role="menuitem"]').length,
        }),
        networkTrigger,
      );
      if (restored.label !== original || restored.open !== 0)
        failures.push(`${scope} restore pointer selection did not choose ${original}: ${JSON.stringify(restored)}`);
      if (restored.open > 0) {
        await page.keyboard.press('Escape');
        await nextFrame();
      }
    }
  };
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
    await page.click('[data-service-choice="firecrawl"]');
    await page.waitForFunction(() => document.querySelector('[data-service-detail="firecrawl"]') !== null);
    await nextFrame();
    await openServiceAdvanced();
    await exerciseNetworkMenu('desktop');
    await collapseServiceAdvanced();
    const serviceCollapsed = await page.evaluate(() => {
      const panel = document.querySelector('[data-service-advanced-panel="firecrawl"]');
      const inner = panel?.querySelector('.dshws-subgroup-inner');
      return {
        open: panel?.getAttribute('data-open'),
        inert: panel?.hasAttribute('inert'),
        height: panel?.getBoundingClientRect().height ?? null,
        visibility: panel === null || panel === undefined ? null : getComputedStyle(panel).visibility,
        overflow: inner === null || inner === undefined ? null : getComputedStyle(inner).overflowX,
        menu: document.querySelectorAll('[role="menuitem"]').length,
      };
    });
    console.log(JSON.stringify({ serviceCollapsed }));
    if (
      serviceCollapsed.open !== 'false' ||
      serviceCollapsed.inert !== true ||
      serviceCollapsed.height !== 0 ||
      serviceCollapsed.visibility !== 'hidden' ||
      serviceCollapsed.overflow !== 'hidden' ||
      serviceCollapsed.menu !== 0
    ) {
      failures.push(`Collapsed service advanced container still exposes content: ${JSON.stringify(serviceCollapsed)}`);
    }
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    emulatedNarrow = true;
    await nextFrame();
    await nextFrame();
    await openServiceAdvanced();
    await exerciseNetworkMenu('narrow-390');
    const narrowOverflow = await page.evaluate(() => {
      const root = document.querySelector('[data-page="settings"]');
      const scroller = document.querySelector('.X_2TxG_pageBody');
      return {
        viewport: innerWidth,
        rootRight: root?.getBoundingClientRect().right ?? null,
        bodyScrollWidth: document.body.scrollWidth,
        scrollerScrollWidth: scroller?.scrollWidth ?? null,
        scrollerClientWidth: scroller?.clientWidth ?? null,
      };
    });
    console.log(JSON.stringify({ narrowOverflow }));
    if (
      narrowOverflow.rootRight === null ||
      narrowOverflow.rootRight > narrowOverflow.viewport ||
      narrowOverflow.bodyScrollWidth > narrowOverflow.viewport ||
      narrowOverflow.scrollerScrollWidth === null ||
      narrowOverflow.scrollerClientWidth === null ||
      narrowOverflow.scrollerScrollWidth > narrowOverflow.scrollerClientWidth
    ) {
      failures.push(`Narrow layout overflows: ${JSON.stringify(narrowOverflow)}`);
    }
    await collapseServiceAdvanced();
    assert.deepEqual(failures, []);
  } finally {
    await page.cdp('Emulation.setEmulatedMedia', { features: [] });
    if (emulatedNarrow) await page.cdp('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
  }
}
