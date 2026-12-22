import { describe, expect, it } from 'vitest';
import { markColours, markGeometry } from './mark-geometry';
import { THEMES } from './themes';

describe('mark geometry (port of gen_mark.py M1s, side view)', () => {
  const g = markGeometry();
  it('has 16 petals, the ring closure and the centre', () => {
    expect(g.petals).toHaveLength(16);
    expect(g.half.startsWith('M')).toBe(true);
    expect(g.centre.endsWith('Z')).toBe(true);
  });
  it('matches the Python output exactly (petal 4, gradient)', () => {
    // From: python gen_mark.py design('M1s') → fit → poly, run 2026-12-22.
    expect(g.petals[3]).toBe('M51.2 43.1L52 40.3L52.8 37.2L53.8 34L54.8 30.7L55.9 27.3L57.1 23.9L58.4 20.4L59.9 16.8L62.1 13.5L63.9 11.5L65.6 10.9L67 11.7L69.1 10.5L70.6 10.9L71.5 12.9L71.7 16.8L70.4 21.1L68.4 25.2L66 29.1L63.3 32.7L60.3 35.8L57.2 38.7L54.1 41.1Z');
    expect(g.gradient).toEqual({ cx: 48.1, cy: 47.1, r: 48.4, transform: 'translate(48.1 47.1) rotate(-35) scale(1 0.74) translate(-48.1 -47.1)' });
  });
});

describe('mark colours (UI-DESIGN 4)', () => {
  it('goes from the base at 0.20 to the theme fill at 0.56 and holds it', () => {
    const c = markColours(THEMES['geisha-girl'], 'light');
    expect(c.stops[0]).toEqual({ offset: 0.2, color: '#e4471b' });
    expect(c.stops.find((s) => s.offset === 0.56)?.color).toBe('#be2a2e');
    expect(c.stops.at(-1)).toEqual({ offset: 1, color: '#be2a2e' });
    expect(markColours(THEMES['geisha-girl'], 'dark').stops.at(-1)!.color).toBe('#f0542f');
  });
  it('Greenheart holds orange to 0.45 and reaches green at 0.85', () => {
    const c = markColours(THEMES['greenheart-orange'], 'light');
    expect(c.stops.find((s) => s.offset === 0.45)?.color).toBe('#f28a1c');
    expect(c.stops.find((s) => s.offset === 0.85)?.color).toBe('#4e7f1e');
  });
  it('Snow Princess is ivory in both modes, with a petal edge on light only', () => {
    expect(markColours(THEMES['snow-princess-slate'], 'light').stops.at(-1)!.color).toBe('#f8f4e8');
    expect(markColours(THEMES['snow-princess-slate'], 'dark').stops.at(-1)!.color).toBe('#f8f4e8');
    expect(markColours(THEMES['snow-princess-slate'], 'light').edge).toBe('#d8d0b4');
    expect(markColours(THEMES['snow-princess-slate'], 'dark').edge).toBeNull();
  });
});
