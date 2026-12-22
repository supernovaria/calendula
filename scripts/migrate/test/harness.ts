import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppContext } from '../src/app';
import { parseConfig } from '../src/config';
import { CalendarClient } from '../src/google';
import { StateFile } from '../src/state';
import { FakeGoogle, fakeClock } from './fake-google';

export const OLD = 'old@example.com';
export const NEW = 'new@example.com';
export const SPECIAL = 'special@group.calendar.google.com';
export const EVENTS = 'events@group.calendar.google.com';
export const TRAVEL = 'travel@group.calendar.google.com';
export const NOW = Date.parse('2026-12-21T12:00:00Z');

export const config = parseConfig({
  timeZone: 'Europe/Berlin',
  excludeSeriesTitles: ['old book club', 'monthly choir'],
  calendars: [
    { key: 'daily-agenda', oldId: 'primary', target: 'primary', rule: 'window', month: '2026-12' },
    { key: 'special-events', oldId: SPECIAL, target: 'SPECIAL EVENTS', rule: 'all' },
    { key: 'events', oldId: EVENTS, target: 'Events', rule: 'all' },
    { key: 'travel', oldId: TRAVEL, target: 'Travel (🤖)', rule: 'endedOnly' },
  ],
  writesPerSecond: 2,
  verifySampleSize: 20,
  hugeDescriptionChars: 8000,
});

const t = (iso: string, tz = 'Europe/Berlin') => ({ dateTime: iso, timeZone: tz });
const me = { email: OLD, self: true };

/** Titles used in the fixture; tests check none of them reach the console. */
export const TITLES = ['Dentist', 'November thing', 'Edge allday', 'New Year allday', 'Late night', 'Friend party', 'Planning', 'Piano Lessons', 'Old course', 'Old Book Club Monday', 'Old trip', 'Past train', 'Future train', 'Gift for x'];

export function seed(): FakeGoogle {
  const g = new FakeGoogle();
  g.addAccount('old', OLD);
  g.addAccount('new', NEW);
  g.addCalendar('old', SPECIAL, 'SPECIAL EVENTS');
  g.addCalendar('old', EVENTS, 'Events');
  g.addCalendar('old', TRAVEL, 'Travel (🤖)');
  // Daily Agenda
  g.put('old', OLD, { id: 'd1', summary: 'Dentist', start: t('2026-12-10T09:00:00+01:00'), end: t('2026-12-10T10:00:00+01:00'), organizer: me, colorId: '5', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] }, transparency: 'transparent', visibility: 'private', location: 'Praxis' });
  g.put('old', OLD, { id: 'd2', summary: 'November thing', start: t('2026-11-10T09:00:00+01:00'), end: t('2026-11-10T10:00:00+01:00'), organizer: me });
  g.put('old', OLD, { id: 'd3', summary: 'Edge allday', start: { date: '2026-11-30' }, end: { date: '2026-12-01' }, organizer: me });
  g.put('old', OLD, { id: 'd4', summary: 'New Year allday', start: { date: '2026-12-31' }, end: { date: '2027-01-01' }, organizer: me });
  g.put('old', OLD, { id: 'd5', summary: 'Late night', start: t('2026-11-30T23:30:00Z', 'UTC'), end: t('2026-12-01T00:30:00Z', 'UTC'), organizer: me });
  g.put('old', OLD, { id: 'd6', summary: 'Friend party', iCalUID: 'party@other', start: t('2026-12-12T19:00:00+01:00'), end: t('2026-12-12T23:00:00+01:00'), organizer: { email: 'friend@example.org' }, attendees: [{ email: 'friend@example.org', organizer: true }, { email: OLD, self: true, responseStatus: 'accepted' }] });
  g.put('old', OLD, { id: 'd7', summary: 'Planning', start: t('2026-12-15T14:00:00+01:00'), end: t('2026-12-15T15:00:00+01:00'), organizer: me, attendees: [{ email: OLD, self: true, organizer: true }, { email: 'colleague@example.org' }] });
  g.put('old', OLD, { id: 'd8', summary: 'Gift for x', start: t('2026-12-02T10:00:00+01:00'), end: t('2026-12-02T11:00:00+01:00'), organizer: me, status: 'cancelled' });
  // Events: an ongoing series with one changed and one cancelled week, an ended series, an excluded series, an old one-off.
  g.put('old', EVENTS, { id: 's1', summary: 'Piano Lessons', recurrence: ['RRULE:FREQ=WEEKLY'], start: t('2026-10-05T18:00:00+02:00'), end: t('2026-10-05T19:00:00+02:00'), organizer: { email: EVENTS, self: true } });
  g.put('old', EVENTS, { id: 's1_20261012T160000Z', recurringEventId: 's1', originalStartTime: t('2026-10-12T18:00:00+02:00'), summary: 'Piano Lessons (moved)', start: t('2026-10-13T18:00:00+02:00'), end: t('2026-10-13T19:00:00+02:00'), organizer: { email: EVENTS, self: true } });
  g.put('old', EVENTS, { id: 's1_20261019T160000Z', recurringEventId: 's1', originalStartTime: t('2026-10-19T18:00:00+02:00'), status: 'cancelled' });
  g.put('old', EVENTS, { id: 's2', summary: 'Old course', recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'], start: t('2025-03-03T10:00:00+01:00'), end: t('2025-03-03T11:00:00+01:00'), organizer: { email: EVENTS, self: true } });
  g.put('old', EVENTS, { id: 's3', summary: 'Old Book Club Monday', recurrence: ['RRULE:FREQ=WEEKLY'], start: t('2026-01-05T20:00:00+01:00'), end: t('2026-01-05T23:00:00+01:00'), organizer: me });
  g.put('old', EVENTS, { id: 'e1', summary: 'Old trip', start: { date: '2019-05-01' }, end: { date: '2019-05-04' }, organizer: { email: EVENTS, self: true } });
  // Travel: one past block, one future block.
  g.put('old', TRAVEL, { id: 't1', summary: 'Past train', start: t('2026-12-01T08:00:00+01:00'), end: t('2026-12-01T10:00:00+01:00'), organizer: { email: TRAVEL, self: true } });
  g.put('old', TRAVEL, { id: 't2', summary: 'Future train', start: t('2026-12-28T08:00:00+01:00'), end: t('2026-12-28T10:00:00+01:00'), organizer: { email: TRAVEL, self: true } });
  return g;
}

export function makeCtx(g: FakeGoogle, dir = mkdtempSync(join(tmpdir(), 'migrate-test-'))): AppContext & { lines: string[]; dir: string; clock: ReturnType<typeof fakeClock> } {
  const clock = fakeClock(NOW);
  const client = (token: string, readOnly: boolean) => new CalendarClient({ fetch: g.fetch, tokens: { get: async () => token }, clock, readOnly, retry: { maxAttempts: 4, baseMs: 10, capMs: 100 } });
  const lines: string[] = [];
  let seedN = 0;
  return {
    config,
    old: client('old', true),
    new: client('new', false),
    oldEmail: OLD,
    newEmail: NEW,
    stateFile: new StateFile(join(dir, 'state.json')),
    reportsDir: join(dir, 'reports'),
    now: () => NOW,
    random: () => ((seedN = (seedN * 9301 + 49297) % 233280) / 233280),
    out: (l) => lines.push(l),
    lines,
    dir,
    clock,
  };
}

export const read = (p: string) => readFileSync(p, 'utf8');
