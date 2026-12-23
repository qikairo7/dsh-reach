import { chromium } from 'playwright';
import { createInvariantRegistry, equal, ok, runChecks } from '../../scripts/gates-lib.ts';
import { cssColorAlpha, hasVisibleCssColor, isTransparentCssColor } from '../ui-settings-behavior.ts';

interface ProbeElement {
  readonly backgroundColor: string;
  readonly color: string;
  readonly borderTopColor: string;
}

interface ProbeDocument {
  querySelector(selector: string): ProbeElement | null;
}

declare const document: ProbeDocument;
declare const window: { matchMedia(query: string): { readonly matches: boolean } };
declare function getComputedStyle(element: ProbeElement): ProbeElement;

const { invariant, asEntries } = createInvariantRegistry();

invariant('quality:forced-colors-alpha-unresolved-and-transparent', () => {
  for (const color of [null, undefined, '', '  ', '#xyz', 'rgb(1,2)', 'rgb(1 2 3 / 2x)', 'Highlight', 'CanvasText']) {
    equal(cssColorAlpha(color), null, `unresolved color ${String(color)} must have no alpha`);
    equal(isTransparentCssColor(color), false, `unresolved color ${String(color)} must not be transparent`);
    equal(hasVisibleCssColor(color), false, `unresolved color ${String(color)} must not be visible`);
  }
  for (const color of [
    'transparent',
    'rgba(0, 0, 0, 0)',
    'rgba(255, 255, 255, 0)',
    'rgba(12, 34, 56, 0)',
    'rgb(255 255 255 / 0)',
    '#ffffff00',
  ]) {
    equal(cssColorAlpha(color), 0, `${color} has zero alpha`);
    equal(isTransparentCssColor(color), true, `${color} is transparent`);
    equal(hasVisibleCssColor(color), false, `${color} is not visible`);
  }
});

invariant('quality:forced-colors-alpha-visible-colors', () => {
  const visibleCases: readonly (readonly [string, number])[] = [
    ['rgb(0, 0, 0)', 1],
    ['rgb(255, 255, 255)', 1],
    ['rgb(12, 34, 56)', 1],
    ['#0c2238', 1],
    ['rgba(12, 34, 56, 0.5)', 0.5],
    ['rgb(12 34 56 / 50%)', 0.5],
  ];
  for (const [color, alpha] of visibleCases) {
    equal(cssColorAlpha(color), alpha, `${color} alpha`);
    equal(isTransparentCssColor(color), false, `${color} is not transparent`);
    equal(hasVisibleCssColor(color), true, `${color} is visible`);
  }
});

invariant('quality:forced-colors-browser-resolved-colors', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ forcedColors: 'active', colorScheme: 'dark' });
    const page = await context.newPage();
    await page.setContent(
      '<style>' +
        '.probe{border:2px solid CanvasText}' +
        '.overridden{background-color:rgb(255, 0, 0);color:rgb(1, 2, 3)}' +
        '.kept{forced-color-adjust:none;background-color:rgba(12, 34, 56, 0);color:Highlight}' +
        '.white-zero{forced-color-adjust:none;background-color:#ffffff00}' +
        '.opaque{forced-color-adjust:none;background-color:rgb(12, 34, 56);color:rgb(255, 255, 255)}' +
        '</style>' +
        '<div class="probe overridden" id="overridden">a</div>' +
        '<div class="kept" id="kept">b</div>' +
        '<div class="white-zero" id="white-zero">c</div>' +
        '<div class="opaque" id="opaque">d</div>',
    );
    const observed = await page.evaluate(() => {
      const pick = document.querySelector('#overridden');
      const kept = document.querySelector('#kept');
      const whiteZero = document.querySelector('#white-zero');
      const opaque = document.querySelector('#opaque');
      if (!pick || !kept || !whiteZero || !opaque) throw new Error('missing probe elements');
      const pickStyle = getComputedStyle(pick);
      const keptStyle = getComputedStyle(kept);
      const whiteZeroStyle = getComputedStyle(whiteZero);
      const opaqueStyle = getComputedStyle(opaque);
      return {
        media: window.matchMedia('(forced-colors: active)').matches,
        overridden: { backgroundColor: pickStyle.backgroundColor, color: pickStyle.color, borderTopColor: pickStyle.borderTopColor },
        kept: { backgroundColor: keptStyle.backgroundColor, color: keptStyle.color, borderTopColor: keptStyle.borderTopColor },
        whiteZero: {
          backgroundColor: whiteZeroStyle.backgroundColor,
          color: whiteZeroStyle.color,
          borderTopColor: whiteZeroStyle.borderTopColor,
        },
        opaque: { backgroundColor: opaqueStyle.backgroundColor, color: opaqueStyle.color, borderTopColor: opaqueStyle.borderTopColor },
      };
    });
    equal(observed.media, true, 'forced-colors media query is active in the browser');
    equal(observed.overridden.backgroundColor, 'rgb(0, 0, 0)', 'forced colors override author red background to system Canvas');
    equal(cssColorAlpha(observed.overridden.backgroundColor), 1, 'overridden system background is opaque');
    equal(hasVisibleCssColor(observed.overridden.backgroundColor), true, 'overridden system background is visible');
    ok(observed.overridden.backgroundColor !== 'rgb(255, 0, 0)', 'author red background must not survive forced colors');
    equal(cssColorAlpha(observed.overridden.color), 1, 'overridden text color resolves opaque');
    equal(cssColorAlpha(observed.overridden.borderTopColor), 1, 'CanvasText border resolves opaque');
    equal(hasVisibleCssColor(observed.overridden.borderTopColor), true, 'CanvasText border is visible');
    equal(observed.kept.backgroundColor, 'rgba(12, 34, 56, 0)', 'forced-color-adjust none preserves zero-alpha background');
    equal(cssColorAlpha(observed.kept.backgroundColor), 0, 'preserved zero-alpha background has alpha zero');
    equal(isTransparentCssColor(observed.kept.backgroundColor), true, 'preserved zero-alpha background is transparent');
    equal(hasVisibleCssColor(observed.kept.backgroundColor), false, 'preserved zero-alpha background is not visible');
    ok(cssColorAlpha(observed.kept.color) !== null, 'resolved Highlight keyword parses as a concrete color');
    equal(hasVisibleCssColor(observed.kept.color), true, 'resolved Highlight color is visible');
    equal(observed.whiteZero.backgroundColor, 'rgba(255, 255, 255, 0)', 'white zero-alpha resolves to rgba with zero alpha');
    equal(cssColorAlpha(observed.whiteZero.backgroundColor), 0, 'white zero-alpha alpha');
    equal(isTransparentCssColor(observed.whiteZero.backgroundColor), true, 'white zero-alpha is transparent');
    equal(hasVisibleCssColor(observed.whiteZero.backgroundColor), false, 'white zero-alpha is not visible');
    equal(cssColorAlpha(observed.opaque.backgroundColor), 1, 'opaque preserved background alpha');
    equal(hasVisibleCssColor(observed.opaque.backgroundColor), true, 'opaque preserved background visible');
    equal(cssColorAlpha(observed.opaque.color), 1, 'opaque preserved text color alpha');
    equal(isTransparentCssColor(observed.opaque.color), false, 'opaque preserved text color is not transparent');
    await context.close();
  } finally {
    await browser.close();
  }
});

await runChecks(asEntries());
