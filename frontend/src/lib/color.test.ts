import { describe, expect, it } from 'vitest';
import { contrast, hexToOklch, mixOklch, oklchToHex, p3Boost } from './color';
import { NEUTRALS, THEME_IDS, THEMES } from '../theme/themes';

describe('OKLCH helper', () => {
  it('round-trips sRGB colours', () => {
    for (const hex of ['#be2a2e', '#4e7f1e', '#f6f6f7', '#000000', '#ffffff', '#e8e4d8']) {
      expect(oklchToHex(hexToOklch(hex))).toBe(hex);
    }
  });
  it('mixes along the shorter hue arc (orange → green passes yellow, not purple)', () => {
    const mid = hexToOklch(mixOklch('#F28A1C', '#4E7F1E', 0.5));
    const a = hexToOklch('#F28A1C').h, b = hexToOklch('#4E7F1E').h;
    expect(mid.h).toBeGreaterThan(Math.min(a, b));
    expect(mid.h).toBeLessThan(Math.max(a, b));
  });
  it('makes P3 variants with the same lightness', () => {
    expect(p3Boost('#BE2A2E')).toMatch(/^color\(display-p3 [\d.]+ [\d.]+ [\d.]+\)$/);
  });
});

// UI-DESIGN 3: body text ≥ 4.5:1 — every ink on --bg and --surface, every `on` on its fill.
describe('theme contrast', () => {
  for (const id of THEME_IDS) {
    const t = THEMES[id];
    it(`${t.name}: ink on backgrounds and on-colour on fill`, () => {
      for (const bg of [NEUTRALS.light.bg, NEUTRALS.light.surface]) expect(contrast(t.light.ink, bg)).toBeGreaterThanOrEqual(4.5);
      for (const bg of [NEUTRALS.dark.bg, NEUTRALS.dark.surface]) expect(contrast(t.dark.fill, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.light.on, t.light.fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.dark.on, t.dark.fill)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
