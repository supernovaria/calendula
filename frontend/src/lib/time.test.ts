import { describe, expect, it } from 'vitest';
import { hhmm, whenEvent, whenPast } from './time';

const now = new Date(2026, 11, 21, 14, 5).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 11, 21 + d, h, m).getTime();

describe('time words', () => {
  it('writes the log times like the mockup', () => {
    expect(whenPast(at(0, 10, 12), now)).toBe('10:12');
    expect(whenPast(at(-1, 18), now)).toBe('Yesterday');
    expect(whenPast(at(-2, 9), now)).toBe('Dec 19');
    expect(whenPast(new Date(2025, 11, 1).getTime(), now)).toBe('Dec 1, 2025');
  });
  it('writes event times', () => {
    expect(hhmm(at(0, 9, 5))).toBe('09:05');
    expect(whenEvent(at(1, 19), now)).toBe('tomorrow 19:00');
    expect(whenEvent(at(5, 14), now)).toBe('Sat 14:00');
  });
});
