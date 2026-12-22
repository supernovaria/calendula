import { describe, expect, it } from 'vitest';
import { sliderValue } from './ui';

describe('sliderValue (what a slider commits)', () => {
  it('snaps to the step and keeps within min–max', () => {
    expect(sliderValue('37', 15, 0, 120, 5)).toBe(35);
    expect(sliderValue('500', 15, 0, 120, 5)).toBe(120);
    expect(sliderValue(-3, 15, 0, 120, 5)).toBe(0);
    expect(sliderValue('1.47', 1, 0, 3, 0.1)).toBe(1.5);
  });
  it('commits nothing for a blank, unreadable or unchanged value (never min by accident)', () => {
    expect(sliderValue('', 15, 1, 120)).toBe(null);
    expect(sliderValue('  ', 15, 1, 120)).toBe(null);
    expect(sliderValue('abc', 15, 1, 120)).toBe(null);
    expect(sliderValue('15', 15, 1, 120)).toBe(null);
  });
});
