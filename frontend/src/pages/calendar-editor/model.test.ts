import { describe, expect, it } from 'vitest';
import {
  BLANK, dateOf, dayFromIso, daysToRead, readIsDue, dayOf, isoDay, matches, minuteOf, missing, msOf, plainText, readDay, readLength, readReminder, readTime, routeLink, movedId, fromWire, tripOf, weekday, wireTime, withTrip, type Ev,
} from './model';
import { look, tipFor } from './suggest';
import { THEME_IDS, THEMES, NEUTRALS } from '../../theme/themes';
import { contrast, hexToOklch } from '../../lib/color';

const ev = (o: Partial<Ev>): Ev => ({ ...BLANK, uid: o.uid ?? 'u', cal: 'primary', day: 20_000, start: 600, len: 60, ...o });
const c = { today: 20_000, calendarName: () => 'Garden', reminders: (e: Ev) => e.rem ?? '' };

describe('days and times', () => {
  it('counts from a Monday and round-trips', () => {
    expect(weekday(dayFromIso('2026-12-28'))).toBe(0);
    expect(isoDay(dayFromIso('2027-01-08'))).toBe('2027-01-08');
    const d = dayFromIso('2027-03-28'); // a clock change in Europe
    for (const m of [0, 600, 1439]) { expect(dayOf(msOf(d, m))).toBe(d); if (m) expect(minuteOf(msOf(d, m))).toBe(m); }
    expect(dateOf(0).getUTCFullYear()).toBe(1970);
  });
  it('reads lengths: a bare number is hours up to 12, minutes above', () => {
    for (const s of ['2h30', '2h 30m', '2 h 30', '2:30', '2.5', '2,5', '150', '150m']) expect(readLength(s), s).toBe(150);
    expect(readLength('2')).toBe(120);
    expect(readLength('45')).toBe(45);
    expect(readLength('soon')).toBeNaN();
  });
  it('reads times', () => {
    expect(['9', '9:30', '930', '9.30', '9pm', '24', '9:70'].map(readTime)).toEqual([540, 570, 570, 570, 1260, NaN, NaN]);
  });
  it('reads dates the way you type them', () => {
    const week = dayFromIso('2027-01-04');
    const base = dayFromIso('2027-01-05');
    const r = (s: string) => { const n = readDay(s, base, week, dayFromIso('2026-12-29')); return isNaN(n) ? null : isoDay(n); };
    expect(['fri', 'Friday', '+2', '8', '15', '8 jan', '8.1.', '8/1/27', 'Fri 8 Jan 2027', '2027-01-08', 'tomorrow', '30 dec'].map(r))
      .toEqual(['2027-01-08', '2027-01-08', '2027-01-07', '2027-01-08', '2027-01-15', '2027-01-08', '2027-01-08', '2027-01-08', '2027-01-08', '2027-01-08', '2026-12-30', '2026-12-30']);
    expect(['31 feb', 'x', '', '40'].map(r)).toEqual([null, null, null, null]);
  });
  it('reads reminders and sends times', () => {
    expect(['45', '2 h', '3 d', '1 week', 'x'].map(readReminder)).toEqual([45, 120, 4320, 10_080, NaN]);
    expect(wireTime(ev({ allday: true, day: dayFromIso('2027-01-08'), days: 2 }))).toEqual({ start_date: '2027-01-08', end_date: '2027-01-10' });
  });
  it('a night train over the clock change ends when its ticket says', () => {
    const start = msOf(dayFromIso('2027-03-27'), 22 * 60);
    const end = msOf(dayFromIso('2027-03-28'), 8 * 60);
    const e = fromWire({ start_ms: start, end_ms: end, start_date: null, end_date: null, reminders: null } as never, 'u');
    expect(e.len).toBe(600);
    expect(wireTime(e)).toEqual({ start_ms: start, end_ms: end });
  });
  it('knows what Google calls a week once its series moved', () => {
    expect(movedId('abc_20270104', 1, 0)).toBe('abc_20270105');
    expect(movedId('abc_20270104T090000Z', 1, 30)).toBe('abc_20270105T093000Z');
    expect(movedId('plain', 1, 30)).toBe('plain');
  });
  it('shows a formatted description as text', () => {
    expect(plainText('<b>Bring</b> seeds<br>&amp; gloves')).toBe('Bring seeds\n& gloves');
    expect(plainText('a < b')).toBe('a < b');
  });
});

describe('trips and drafts', () => {
  it('reads and writes trips', () => {
    expect(tripOf(ev({ title: '✈️ Berlin BER → Lisbon' }))).toEqual({ by: 'plane', from: 'Berlin BER', to: 'Lisbon' });
    expect(tripOf(ev({ title: '✓ 🚆 A -> B' }))).toEqual({ by: 'train', from: 'A', to: 'B' });
    expect(tripOf(ev({ title: 'Picnic' }))).toBeNull();
    expect(withTrip(ev({ title: '🚆 A → B', place: 'A Street 1' }), { to: 'C' })).toEqual({ title: '🚆 A → C', place: 'A Street 1' });
    expect(withTrip(ev({ title: '🚆 A → B', place: 'A' }), { from: 'D' })).toMatchObject({ place: 'D' });
  });
  it('a draft says what it misses', () => {
    const l = (o: Partial<Ev>) => missing(ev({ draft: true, ...o })).map((m) => m.label);
    expect(l({ kind: 'event', len: 0 })).toEqual(['title', 'ends', 'length']);
    expect(l({ kind: 'trip' })).toEqual(['by', 'from', 'to']);
    expect(l({ kind: 'away', allday: true, nu: true, title: 'Travel: ' })).toEqual(['ap', 'ends']);
    expect(l({ kind: 'event', title: 'Picnic' })).toEqual([]);
    expect(missing(ev({ title: '' }))).toEqual([]);
  });
  it('suggests, and stops once it is there', () => {
    const [out, back] = [ev({ uid: 'o', title: '🚆 Berlin Hbf → Hamburg Hbf', day: 20_001 }), ev({ uid: 'b', title: '🚆 Hamburg Hbf → Berlin Hbf', day: 20_004 })];
    const home = 'Beispielweg 1, 10115 Berlin';
    const tip = (l: Ev[], e: Ev) => tipFor(e, look(l, home, 20_000));
    expect(tip([out], out)?.offers.map((o) => o.do)).toEqual(['trip', 'away']);
    expect(tip([out], out)?.offers[0]).toMatchObject({ from: 'Hamburg Hbf', to: 'Berlin Hbf', day: 20_002, noDate: true });
    expect(tip([out, back], out)?.pair).not.toBeNull();
    expect(tip([out, back], back)).toBeNull();
    const away = ev({ uid: 'a', allday: true, days: 4, day: 20_001, title: 'Travel: Hamburg' });
    expect(tip([out, back, away], out)).toBeNull();
    expect(tip([out, back, away], away)).toBeNull();
    expect(tip([out], { ...out, quiet: true })).toBeNull();
    expect(tipFor(out, look([out], null, 20_000))).toBeNull();
  });
});

describe('search', () => {
  const e = ev({ title: 'Meeting: seeds', place: 'Herb garden', len: 150, rem: 'popup:10' });
  it.each([
    ['title:seeds', true], ['name:seeds', true], ['location:"herb garden"', true], ['location: garden', false], ['location:none', false], ['meeting:', true],
    ['length:2h 30', true], ['length:>2', true], ['length:<45m', false], ['-herb', false], ['picnic or seeds', true], ['reminder:none', false], ['reminder:10', true],
    ['calendar:gard', true], ['location:', true], ['is:past', false],
  ])('%s → %s', (q, hit) => expect(matches(e, q, c)).toBe(hit));
});

describe('the warning colour', () => {
  it.each(THEME_IDS.flatMap((t) => (['light', 'dark'] as const).map((m) => [t, m] as const)))('%s, %s: readable and apart from the accent', (t, m) => {
    const theme = THEMES[t];
    const warn = theme[m].warn;
    expect(contrast(warn, NEUTRALS[m].surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(warn, NEUTRALS[m].bg)).toBeGreaterThanOrEqual(4.5);
    const [a, b] = [hexToOklch(m === 'light' ? theme.light.ink : theme.dark.fill), hexToOklch(warn)];
    const d = Math.abs(a.h - b.h);
    if (a.c > 0.04) expect(Math.min(d, 360 - d)).toBeGreaterThanOrEqual(40); // greys differ by having no hue
  });
});

describe('Google Maps links', () => {
  it('asks to be there by the clock time, and leaves out what is unknown', () => {
    const day = dayFromIso('2027-01-06');
    expect(routeLink('Old mill 1', 'Garden, Berlin', 'transit', { day, minute: 18 * 60 + 55 }))
      .toBe(`https://www.google.com/maps/dir/Old%20mill%201/Garden%2C%20Berlin/data=!4m6!4m5!2m3!6e1!7e2!8j${Date.UTC(2027, 0, 6, 18, 55) / 1000}!3e3`);
    expect(routeLink('', 'Garden', 'bicycle', null)).toBe('https://www.google.com/maps/dir//Garden/data=!4m2!4m1!3e1');
  });
});

describe('keeping an open page current', () => {
  it('reads every minute while in use, every five while it only sits there', () => {
    expect(readIsDue(30_000, true)).toBe(false);
    expect(readIsDue(59_900, true)).toBe(true); // the clock is a little early
    expect(readIsDue(4 * 60_000, false)).toBe(false);
    expect(readIsDue(5 * 60_000, false)).toBe(true);
  });
  it('reads weeks around the one shown when you go there, and only what’s on screen to keep it current', () => {
    const week: [number, number] = [20_000, 20_007];
    expect(daysToRead(week, false, false, 20_003)).toEqual([19_979, 20_035]);
    expect(daysToRead(week, false, true, 20_003)).toEqual([19_999, 20_008]);
  });
  it('takes today along when it’s close by, and leaves it to its own read when it’s far', () => {
    const week: [number, number] = [20_000, 20_007];
    expect(daysToRead(week, false, true, 20_020)).toEqual([19_999, 20_021]);
    expect(daysToRead(week, false, true, 19_990)).toEqual([19_990, 20_008]);
    expect(daysToRead(week, false, true, 20_100)).toEqual([19_999, 20_008]);
  });
});
