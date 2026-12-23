import { createInvariantRegistry, equal, runChecks } from '../../scripts/gates-lib.ts';
import { cssColorAlpha, hasVisibleCssColor, isTransparentCssColor } from '../ui-settings-behavior.ts';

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

await runChecks(asEntries());
