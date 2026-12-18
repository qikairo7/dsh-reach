import assert from 'node:assert/strict';

export async function checkSettingsMotionAndVisibility(page) {
  const failures = [];
  const motion = async (preference) => {
    await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: preference }] });
    const result = await page.evaluate(() => {
      const root = document.querySelector('[data-page="settings"]');
      const durations = (node) => {
        const style = getComputedStyle(node);
        return [style.transitionDuration, style.animationDuration].flatMap((value) => value.split(',').map(parseFloat));
      };
      return {
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        row: durations(root.querySelector('[data-service-row]'))[0],
        detail: durations(root.querySelector('[data-service-detail]')).at(-1),
        moving: [...root.querySelectorAll('*')].filter((node) => durations(node).some((duration) => duration > 0)).length,
      };
    });
    console.log(preference, result);
    assert.equal(result.reduced, preference === 'reduce');
    if (result.reduced && result.moving) failures.push(`${result.moving} elements still have motion`);
    if (!result.reduced && !(result.row > 0 && result.detail > 0)) failures.push('Missing normal service motion');
  };

  const fields = async (mode) => {
    await page.waitForSelector(`#dsh-reach-search-mode-${mode}[aria-selected="true"]`);
    const states = await page.evaluate(() =>
      ['officialDocsEnabled', 'newsFreshnessEnabled', 'qualityMaxEngines', 'qualityExcludedProviders', 'fastMaxFallbacks'].map((key) => {
        const field = document.querySelector(`[data-page="settings"] [data-field="${key}"]`);
        const control = field.querySelector('[role="switch"], input');
        control.focus({ preventScroll: true });
        return { key, hidden: field.hidden, layout: field.getClientRects().length > 0, focus: document.activeElement === control };
      }),
    );
    for (const { key, hidden, layout, focus } of states) {
      const visible = key === 'fastMaxFallbacks' ? mode === 'auto' : mode === 'quality';
      if (hidden === visible || layout !== visible || focus !== visible)
        failures.push(`${mode} ${key}: hidden=${hidden}, layout=${layout}, focus=${focus}`);
    }
  };

  try {
    await motion('no-preference');
    await page.snapshot({ scope: 'full_page' });
    await page.click('[aria-controls="dsh-reach-advanced"][aria-expanded="false"]');
    await page.waitForSelector('#dsh-reach-advanced[data-open="true"] input');
    await motion('reduce');
    await fields('auto');
    await page.click('#dsh-reach-search-mode-quality');
    await fields('quality');
    await page.click('#dsh-reach-search-mode-auto');
    await fields('auto');
    await page.click('[aria-controls="dsh-reach-advanced"][aria-expanded="true"]');
    assert.deepEqual(failures, []);
  } finally {
    await page.cdp('Emulation.setEmulatedMedia', { features: [] });
  }
}
