import { describe, expect, it } from 'vitest';
import {
  addMuteWord, buildRegularRequest, checkIcalUrl, daysText, DEFAULT_RULES, filterCounts, groupSources, hoursText,
  matchesFilter, nthWeekday, originOf, originText, repeatSentence, rulesSummary, validateRegular, type RegularDraft,
} from './logic';
import type * as T from '../../api/types';

describe('rule summaries', () => {
  it('words the days', () => {
    expect(daysText(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])).toBe('Every day');
    expect(daysText(['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('Weekdays');
    expect(daysText(['sun', 'sat'])).toBe('Weekends');
    expect(daysText(['mon', 'tue', 'wed', 'thu'])).toBe('Mon–Thu');
    expect(daysText(['mon', 'wed', 'fri'])).toBe('Mon, Wed, Fri');
    expect(daysText(['tue', 'wed', 'thu', 'sun'])).toBe('Tue–Thu, Sun');
    expect(daysText([])).toBe('No days');
  });

  it('words the hours', () => {
    expect(hoursText({ weekday: null, weekend: null })).toBe('');
    expect(hoursText({ weekday: { from: '18:00', to: '23:00' }, weekend: { from: '18:00', to: '23:00' } })).toBe('18:00–23:00');
    expect(hoursText({ weekday: { from: '17:30', to: '23:59' }, weekend: null })).toBe('weekdays 17:30–23:59, weekends any time');
  });

  it('makes one line', () => {
    expect(rulesSummary(DEFAULT_RULES)).toBe('Every day · 60 days ahead');
    expect(rulesSummary({ ...DEFAULT_RULES, weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'], skip_online: true, mute_words: ['webinar'], horizon_days: 30 }))
      .toBe('Weekdays · no online events · mutes “webinar” · 30 days ahead');
    expect(rulesSummary({ ...DEFAULT_RULES, mute_words: ['a', 'b', 'c'], horizon_days: 1 })).toBe('Every day · mutes 3 words · 1 day ahead');
  });
});

describe('where a rule comes from', () => {
  const templates = [{ id: 'tpl_default', name: 'Default' }, { id: 'tpl_eve', name: 'Evenings only' }];
  it('names the template', () => {
    expect(originText(originOf('template:tpl_eve', templates))).toBe('from Evenings only');
    expect(originText(originOf('template:gone', templates))).toBe('from the template');
    expect(originOf('source', templates)).toEqual({ kind: 'source' });
    expect(originText(originOf('default', templates))).toBe('built-in default');
  });
});

describe('mute words', () => {
  it('cleans like the backend', () => {
    expect(addMuteWord(['webinar'], '  talk ')).toEqual({ words: ['webinar', 'talk'], error: null });
    expect(addMuteWord(['webinar'], 'WEBINAR').error).toMatch(/already/);
    expect(addMuteWord(['webinar'], '   ')).toEqual({ words: ['webinar'], error: null });
    expect(addMuteWord([], 'x'.repeat(61)).error).toMatch(/60/);
  });
});

describe('iCal links', () => {
  it('accepts https and webcal', () => {
    expect(checkIcalUrl(' webcal://cal.example.org/feed.ics#x ')).toEqual({ url: 'https://cal.example.org/feed.ics' });
    expect(checkIcalUrl('https://cal.example.org:443/a.ics')).toEqual({ url: 'https://cal.example.org/a.ics' });
  });
  it('refuses what the backend refuses', () => {
    for (const bad of ['', 'not a link', 'http://cal.example.org/a.ics', 'https://user:pw@cal.example.org/a', 'https://cal.example.org:8443/a',
      'https://localhost/a', 'https://printer.local/a', 'https://10.0.0.1/a', 'ftp://cal.example.org/a']) {
      expect('error' in checkIcalUrl(bad), bad).toBe(true);
    }
  });
});

describe('grouping and filters', () => {
  const src = (id: string, kind: T.SourceKind, name: string | null): T.Source => ({
    id, kind, name, enabled: true, auto_added: false, seen_at: null, template_id: null, summary: DEFAULT_RULES,
    upcoming_count: 0, health: { status: 'ok', since: null, code: null, params: {} }, pending: null, created_at: 0,
  });
  it('groups by kind, sorted by name', () => {
    const g = groupSources([src('b', 'calendar', 'Zoo'), src('a', 'calendar', 'Art'), src('c', 'ical', null), src('m', 'maybe', 'Maybe')]);
    expect(g.calendar.map((s) => s.id)).toEqual(['a', 'b']);
    expect(g.ical.map((s) => s.id)).toEqual(['c']);
    expect(g.maybe.map((s) => s.id)).toEqual(['m']);
  });
  it('filters: withdrawn counts as filtered, waiting and maybe as invited', () => {
    expect(matchesFilter('withdrawn_duplicate', 'filtered')).toBe(true);
    expect(matchesFilter('waiting', 'invited')).toBe(true);
    expect(matchesFilter('going', 'invited')).toBe(false);
    expect(filterCounts([{ state: 'going' }, { state: 'filtered' }, { state: 'withdrawn_duplicate' }, { state: 'deleting' }]))
      .toEqual({ all: 4, invited: 0, going: 1, declined: 0, filtered: 2 });
  });
});

describe('regular events', () => {
  const draft: RegularDraft = {
    title: ' Bar night ', place: '', firstDate: '2027-01-12', startTime: '20:00', durationMinutes: 180,
    repeat: 'weekly', everyN: 2, hasEnd: false, endDate: '',
  };
  it('counts the weekday in the month like the backend', () => {
    expect(nthWeekday('2027-01-12')).toEqual({ weekday: 'Tuesday', nth: '2nd' });
    expect(nthWeekday('2027-01-29')).toEqual({ weekday: 'Friday', nth: 'last' });
    expect(nthWeekday('2027-02-30')).toBeNull();
  });
  it('builds the request', () => {
    expect(buildRegularRequest(draft)).toEqual({
      title: 'Bar night', place: null, first_date: '2027-01-12', start_time: '20:00', duration_minutes: 180, repeat: { kind: 'weekly' }, end_date: null,
    });
    expect(buildRegularRequest({ ...draft, repeat: 'every_n_weeks', everyN: 3, hasEnd: true, endDate: '2027-06-01' }))
      .toMatchObject({ repeat: { kind: 'every_n_weeks', n: 3 }, end_date: '2027-06-01' });
  });
  it('says it in a sentence', () => {
    const now = new Date(2027, 0, 1).getTime();
    expect(repeatSentence(draft, now)).toBe('Every Tuesday, 20:00–23:00, from Jan 12.');
    expect(repeatSentence({ ...draft, repeat: 'monthly_nth_weekday', hasEnd: true, endDate: '2027-05-30', startTime: '22:30' }, now))
      .toBe('The 2nd Tuesday of every month, 22:30–01:30, from Jan 12 until May 30.');
    expect(repeatSentence({ ...draft, repeat: 'every_n_weeks', everyN: 2 }, now)).toBe('Every 2 weeks on Tuesday, 20:00–23:00, from Jan 12.');
  });
  it('validates', () => {
    expect(validateRegular(draft)).toEqual({});
    expect(Object.keys(validateRegular({ ...draft, title: ' ', durationMinutes: 2, hasEnd: true, endDate: '2027-01-01' })).sort())
      .toEqual(['duration_minutes', 'end_date', 'title']);
  });
});
