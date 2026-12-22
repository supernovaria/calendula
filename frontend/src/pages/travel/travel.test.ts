import { describe, expect, it } from 'vitest';
import type { Period } from '../../api/types';
import { GOOGLE_PALETTE, normalizeHex, presetName, readableOn } from './colours';
import { checkDraft, draftOf, isPlainDate, periodName, rangeText, splitPeriods, todayPlain, whenOf } from './periods';
import { toggleCalendar, MAX_CALENDARS } from './calendars';
import { colourStatusText, travelProblemText } from '../../wording';

const today = '2026-12-21';
const p = (id: string, start_date: string, end_date: string, extra: Partial<Period> = {}): Period => ({
  id, kind: 'pause', start_date, end_date, start_time: null, end_time: null, address: null, label: null, deleted_at: null, ...extra,
});

describe('plain dates', () => {
  it('accepts real days only', () => {
    expect(isPlainDate('2026-02-28')).toBe(true);
    expect(isPlainDate('2026-02-30')).toBe(false);
    expect(isPlainDate('2026-2-3')).toBe(false);
    expect(todayPlain(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05');
  });

  it('writes ranges plainly, end inclusive, years only when needed', () => {
    expect(rangeText(p('a', '2026-12-30', '2026-12-30'), today)).toBe('Dec 30');
    expect(rangeText(p('a', '2026-12-22', '2026-12-28'), today)).toBe('Dec 22 – Dec 28');
    expect(rangeText(p('a', '2026-12-30', '2027-01-03'), today)).toBe('Dec 30, 2026 – Jan 3, 2027');
    expect(rangeText(p('a', '2027-03-01', '2027-03-04'), today)).toBe('Mar 1, 2027 – Mar 4, 2027');
    expect(rangeText(p('a', '2026-12-22', '2026-12-24', { start_time: '14:00' }), today)).toBe('Dec 22 14:00 – Dec 24');
    expect(rangeText(p('a', '2026-12-22', '2026-12-22', { start_time: '14:00', end_time: '18:30' }), today)).toBe('Dec 22 14:00 – 18:30');
  });
});

describe('trips and pauses list', () => {
  it('puts current and upcoming first, past apart (most recent first)', () => {
    const list = [p('old', '2026-11-01', '2026-11-03'), p('next', '2026-12-28', '2026-12-30'), p('now', '2026-12-20', '2026-12-21'), p('older', '2026-10-01', '2026-10-02')];
    const { active, past } = splitPeriods(list, today);
    expect(active.map((x) => x.id)).toEqual(['now', 'next']);
    expect(past.map((x) => x.id)).toEqual(['old', 'older']);
    expect(whenOf(list[2]!, today)).toBe('now');
    expect(whenOf(p('x', '2026-12-21', '2026-12-21'), today)).toBe('now');
  });

  it('names a row by label, then address', () => {
    expect(periodName({ kind: 'trip', label: null, address: 'Hauptbahnhof, Hamburg' })).toBe('Hauptbahnhof, Hamburg');
    expect(periodName({ kind: 'trip', label: 'Hamburg', address: 'x' })).toBe('Hamburg');
    expect(periodName({ kind: 'pause', label: null, address: null })).toBe('Pause');
  });

  it('checks a draft like the backend does', () => {
    const trip = draftOf(null, 'trip', today);
    expect(checkDraft(trip)).toEqual({ field: 'address' });
    expect(checkDraft({ ...trip, address: '  Hamburg ', end_date: '2026-12-20' })).toEqual({ field: 'end_date' });
    expect(checkDraft({ ...trip, address: 'Hamburg', start_time: '9:30' })).toEqual({ field: 'start_time' });
    expect(checkDraft({ ...trip, address: '  Hamburg ', label: ' ' })).toEqual({
      input: { kind: 'trip', start_date: today, end_date: today, start_time: null, end_time: null, address: 'Hamburg', label: null },
    });
    const pause = { ...draftOf(null, 'pause', today), address: 'ignored' };
    expect(checkDraft(pause)).toMatchObject({ input: { kind: 'pause', address: null } });
  });
});

describe('colours', () => {
  it('normalizes hex input', () => {
    expect(normalizeHex(' #ABC ')).toBe('#aabbcc');
    expect(normalizeHex('7986CB')).toBe('#7986cb');
    expect(normalizeHex('#12345')).toBeNull();
    expect(normalizeHex('red')).toBeNull();
  });

  it('knows the Google presets and picks readable text', () => {
    expect(GOOGLE_PALETTE).toHaveLength(24);
    expect(new Set(GOOGLE_PALETTE.map((c) => c.hex)).size).toBe(24);
    expect(presetName('#7986CB')).toBe('Lavender');
    expect(presetName('#123456')).toBeNull();
    expect(readableOn('#f6bf26')).toBe('#000000');
    expect(readableOn('#3f51b5')).toBe('#ffffff');
  });
});

describe('travel calendars', () => {
  it('toggles within 1..8', () => {
    expect(toggleCalendar(['primary'], 'work')).toEqual(['primary', 'work']);
    expect(toggleCalendar(['primary', 'work'], 'primary')).toEqual(['work']);
    expect(toggleCalendar(['primary'], 'primary')).toEqual(['primary']);
    const full = Array.from({ length: MAX_CALENDARS }, (_, i) => `c${i}`);
    expect(toggleCalendar(full, 'extra')).toEqual(full);
  });
});

describe('travel wording (wording/index.ts, Travel group)', () => {
  it('words problems and colour states', () => {
    expect(travelProblemText('home_missing')).toBe('Add your home address to start making travel blocks.');
    expect(travelProblemText('something_new')).toBe('Travel blocks need a look (something_new).');
    expect(colourStatusText('applied')).toBeNull();
    expect(colourStatusText('pending')).toBe('Setting the colour in Google…');
    expect(colourStatusText('pending', { waiting: true })).toBe('Set once the Travel calendar is made.');
    expect(colourStatusText('missing_scope')).toMatch(/Reconnect the main account/);
  });
});
