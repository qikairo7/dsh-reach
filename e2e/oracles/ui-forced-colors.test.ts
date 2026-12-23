import { describe, expect, it } from 'vitest';
import { cssColorAlpha, hasVisibleCssColor, isTransparentCssColor } from '../ui-settings-behavior.ts';

describe('forced-colors alpha', () => {
  it('does not infer visibility or transparency from unresolved colors', () => {
    for (const color of [null, undefined, '', '  ', '#xyz', 'rgb(1,2)', 'rgb(1 2 3 / 2x)', 'Highlight', 'CanvasText']) {
      expect(cssColorAlpha(color), String(color)).toBeNull();
      expect(isTransparentCssColor(color), String(color)).toBe(false);
      expect(hasVisibleCssColor(color), String(color)).toBe(false);
    }
  });

  it('treats black, white and other zero-alpha colors as transparent', () => {
    const colors: readonly string[] = [
      'transparent',
      'rgba(0, 0, 0, 0)',
      'rgba(255, 255, 255, 0)',
      'rgba(12, 34, 56, 0)',
      'rgb(255 255 255 / 0)',
      '#ffffff00',
    ];
    for (const color of colors) {
      expect(cssColorAlpha(color), color).toBe(0);
      expect(isTransparentCssColor(color), color).toBe(true);
      expect(hasVisibleCssColor(color), color).toBe(false);
    }
  });

  it('keeps black, white and other opaque colors visible and rejects them as transparent', () => {
    const colors: readonly (readonly [string, number])[] = [
      ['rgb(0, 0, 0)', 1],
      ['rgb(255, 255, 255)', 1],
      ['rgb(12, 34, 56)', 1],
      ['#0c2238', 1],
      ['rgba(12, 34, 56, 0.5)', 0.5],
      ['rgb(12 34 56 / 50%)', 0.5],
    ];
    for (const [color, alpha] of colors) {
      expect(cssColorAlpha(color), color).toBe(alpha);
      expect(isTransparentCssColor(color), color).toBe(false);
      expect(hasVisibleCssColor(color), color).toBe(true);
    }
  });
});
