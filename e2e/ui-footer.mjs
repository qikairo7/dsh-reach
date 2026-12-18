import assert from 'node:assert/strict';

export async function checkSettingsFooterOcclusion(page) {
  const failures = [];
  const nextFrame = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
  const targetState = (label) =>
    page.evaluate((switchLabel) => {
      const node = [...document.querySelectorAll('.dshws-page [role="switch"]')].find(
        (candidate) => candidate.getAttribute('aria-label') === switchLabel,
      );
      return node?.getAttribute('aria-checked') ?? null;
    }, label);
  try {
    await page.waitForFunction(
      () => {
        const root = document.querySelector('[data-page="settings"]');
        return root !== null && root.getAttribute('aria-busy') !== 'true';
      },
      undefined,
      { timeout: 15000 },
    );
    await page.waitForFunction(() => document.getAnimations().length === 0, undefined, { timeout: 5000 });
    const setup = await page.evaluate(() => {
      const root = document.querySelector('[data-page="settings"]');
      let container = root?.parentElement ?? null;
      while (container !== null && !['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) {
        container = container.parentElement;
      }
      const footer = document.querySelector('.dshws-page > div > :last-child:has(> button)');
      if (root === null || container === null || footer === null) return null;
      const containerRect = container.getBoundingClientRect();
      const footerRect = footer.getBoundingClientRect();
      const buttonRect = footer.querySelector('button')?.getBoundingClientRect() ?? footerRect;
      const footerHeight = footerRect.height;
      const bandCenter = containerRect.top + container.clientHeight - footerHeight / 2;
      const visible = [...root.querySelectorAll('[role="switch"]')]
        .filter((node) => {
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          return (
            style.visibility !== 'hidden' && style.display !== 'none' && node.closest('[inert]') === null && box.width > 0 && box.height > 0
          );
        })
        .map((node) => {
          const box = node.getBoundingClientRect();
          const documentCenter = box.top + box.height / 2 + container.scrollTop - containerRect.top;
          const centerX = box.left + box.width / 2;
          return {
            label: node.getAttribute('aria-label'),
            checked: node.getAttribute('aria-checked'),
            scrollTop: documentCenter - bandCenter,
            underSaveButton: centerX >= buttonRect.left && centerX <= buttonRect.right,
          };
        })
        .filter((candidate) => candidate.scrollTop >= 0 && candidate.scrollTop <= container.scrollHeight - container.clientHeight);
      const underSaveButton = visible.filter((candidate) => candidate.underSaveButton);
      const target = (underSaveButton.length > 0 ? underSaveButton : visible).sort((left, right) => right.scrollTop - left.scrollTop)[0];
      if (target === undefined) return null;
      container.scrollTop = target.scrollTop;
      return { label: target.label, checked: target.checked, scrollTop: container.scrollTop };
    });
    if (setup === null) {
      failures.push('No visible switch can be positioned in the save bar band');
      assert.deepEqual(failures, []);
    }
    await nextFrame();
    const sample = await page.evaluate((switchLabel) => {
      const root = document.querySelector('[data-page="settings"]');
      let container = root.parentElement;
      while (container !== null && !['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) {
        container = container.parentElement;
      }
      const footer = document.querySelector('.dshws-page > div > :last-child:has(> button)');
      const target = [...root.querySelectorAll('[role="switch"]')].find((node) => node.getAttribute('aria-label') === switchLabel);
      const box = (node) => {
        const value = node.getBoundingClientRect();
        return { left: value.left, top: value.top, right: value.right, bottom: value.bottom, width: value.width, height: value.height };
      };
      const footerRect = box(footer);
      const targetRect = box(target);
      const center = { x: targetRect.left + targetRect.width / 2, y: targetRect.top + targetRect.height / 2 };
      const stack = document.elementsFromPoint(center.x, center.y).slice(0, 6);
      const hit = stack[0] ?? null;
      const overlap =
        targetRect.left < footerRect.right &&
        targetRect.right > footerRect.left &&
        targetRect.top < footerRect.bottom &&
        targetRect.bottom > footerRect.top;
      return {
        scrollTop: container.scrollTop,
        footer: {
          rect: footerRect,
          position: getComputedStyle(footer).position,
          zIndex: getComputedStyle(footer).zIndex,
        },
        target: { label: switchLabel, rect: targetRect, center, checked: target.getAttribute('aria-checked') },
        overlap,
        hitOwn: hit !== null && (target === hit || target.contains(hit)),
        stack: stack.map((node) => `${node.tagName}.${String(node.className)}`),
      };
    }, setup.label);
    console.log(JSON.stringify(sample));
    if (sample.overlap)
      failures.push(`Save bar overlaps the switch: ${JSON.stringify(sample.footer.rect)} vs ${JSON.stringify(sample.target.rect)}`);
    if (!sample.hitOwn) failures.push(`Switch center hit ${sample.stack[0] ?? 'nothing'} instead of the switch`);
    await page.mouse.click(sample.target.center.x, sample.target.center.y, { label: 'Toggle the unobstructed switch' });
    const expected = setup.checked === 'true' ? 'false' : 'true';
    await page
      .waitForFunction(
        ({ label, value }) => {
          const node = [...document.querySelectorAll('.dshws-page [role="switch"]')].find(
            (candidate) => candidate.getAttribute('aria-label') === label,
          );
          return node?.getAttribute('aria-checked') === value;
        },
        { label: setup.label, value: expected },
        { timeout: 2000 },
      )
      .catch(() => undefined);
    const afterClick = await targetState(setup.label);
    if (afterClick !== expected) failures.push(`Pointer click left the switch at ${afterClick}, expected ${expected}`);
    if (afterClick === expected) {
      await page.mouse.click(sample.target.center.x, sample.target.center.y, { label: 'Restore the switch state' });
      await page
        .waitForFunction(
          ({ label, value }) => {
            const node = [...document.querySelectorAll('.dshws-page [role="switch"]')].find(
              (candidate) => candidate.getAttribute('aria-label') === label,
            );
            return node?.getAttribute('aria-checked') === value;
          },
          { label: setup.label, value: setup.checked },
          { timeout: 2000 },
        )
        .catch(() => undefined);
      const restored = await targetState(setup.label);
      if (restored !== setup.checked) failures.push(`Second pointer click left the switch at ${restored}, expected ${setup.checked}`);
    }
    const bottom = await page.evaluate(() => {
      const root = document.querySelector('[data-page="settings"]');
      let container = root.parentElement;
      while (container !== null && !['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) {
        container = container.parentElement;
      }
      container.scrollTop = container.scrollHeight;
      return true;
    });
    if (bottom) await nextFrame();
    const footerReach = await page.evaluate(() => {
      const footer = document.querySelector('.dshws-page > div > :last-child:has(> button)');
      const button = footer?.querySelector('button');
      if (button === undefined || button === null) return null;
      const rect = button.getBoundingClientRect();
      const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const hit = document.elementFromPoint(center.x, center.y);
      return {
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        center,
        visible: rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight,
        hitOwn: hit !== null && (button === hit || button.contains(hit)),
      };
    });
    console.log(JSON.stringify({ afterClick, footerReach }));
    if (footerReach === null) failures.push('Save button is missing');
    else {
      if (!footerReach.visible) failures.push(`Save button is not visible at the document end: ${JSON.stringify(footerReach.rect)}`);
      if (!footerReach.hitOwn) failures.push('Save button center is not hit-testable at the document end');
    }
    assert.deepEqual(failures, []);
  } finally {
    await page.cdp('Emulation.setEmulatedMedia', { features: [] }).catch(() => undefined);
  }
}
