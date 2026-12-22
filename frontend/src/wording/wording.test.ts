import { describe, expect, it } from 'vitest';
import { activityWords, errorText, needsYouWords, pushWords, reasonText, signInText, sourceHealthText } from './index';
import type { ActivityEntry, NeedsYouItem } from '../api/types';

const now = new Date(2026, 11, 21, 14, 30).getTime();
const ctx = { now, sourceName: (id: string) => ({ src_luma: 'Luma', src_kiez: 'Kiez Kino' } as Record<string, string>)[id] };
const item = (kind: string, params: NeedsYouItem['params'] = {}): NeedsYouItem => ({ id: 'n1', kind, params, created_at: now - 3600_000 });
const entry = (kind: string, counts: Record<string, number> = {}, params: ActivityEntry['params'] = {}): ActivityEntry => ({ id: 1, at: now, kind, counts, refs: [], params });

describe('needs you (UI-SPEC 8)', () => {
  it('words every backend kind with its actions', () => {
    expect(needsYouWords(item('maybe_has_guests', { source_id: 's', event_id: 'e' }), ctx).buttons.map((b) => b.label)).toEqual(['Convert anyway', 'Dismiss']);
    expect(needsYouWords(item('job_failed', { job_id: 1, job_kind: 'invitations.relay', code: 'budget_exhausted' }), ctx).title)
      .toBe('A background task kept running out of time and was stopped.');
    expect(needsYouWords(item('job_failed', { job_id: 1, job_kind: 'x', code: 'google_error' }), ctx).buttons[0]!.label).toBe('Retry');
    expect(needsYouWords(item('connection_broken', { role: 'main' }), ctx).title).toBe('The main account needs to be reconnected.');
    expect(needsYouWords(item('travel_time_not_found', { reason: 'no_route', event_start: new Date(now + 2 * 86400_000).toISOString() }), ctx).title)
      .toMatch(/^No route found to your \w{3} \d\d:\d\d event\.$/);
    expect(needsYouWords(item('travel_time_not_found', { reason: 'no_route' }), ctx).title).toBe('No route found to an event.');
    expect(needsYouWords(item('travel_time_not_found', { reason: 'geocode_failed' }), ctx).title).toBe('Couldn’t find the place of an event on the map.');
    expect(needsYouWords(item('travel_time_not_found', { reason: 'geocode_failed', which: 'origin' }), ctx).title)
      .toBe('Couldn’t find your home address on the map. Check it in Travel.');
    expect(needsYouWords(item('travel_failed', { reason: 'google_error', http: 403 }), ctx).title)
      .toBe('Couldn’t make a travel block for one event: Google refused (403).');
    expect(needsYouWords(item('travel_calendar_unreadable', { http: 404 }), ctx).buttons[0]).toMatchObject({ kind: 'reconnect', role: 'main' });
    expect(needsYouWords(item('source_stale', { source_id: 'src_kiez' }), ctx).title).toBe('Kiez Kino hasn’t updated in 2 days.');
    expect(needsYouWords(item('source_error', { source_id: 'src_kiez', code: 'ical_invalid' }), ctx).title)
      .toBe('Kiez Kino has a problem: the link doesn’t return a calendar file.');
    expect(needsYouWords(item('source_error', { source_id: 'src_kiez', code: 'x' }), ctx).buttons[0]).toMatchObject({ kind: 'open', href: '/sources/src_kiez' });
  });
  it('uses event_start and since when the backend sends them', () => {
    const sat = new Date(2026, 11, 26, 14, 0).toISOString(); // Saturday, five days on
    expect(needsYouWords(item('maybe_has_guests', { source_id: 's', event_id: 'e', event_start: sat }), ctx).meta).toBe('Maybe calendar · Sat 14:00');
    expect(needsYouWords(item('maybe_has_guests', { source_id: 's', event_id: 'e' }), ctx).meta).toBe('Maybe calendar');
    const dec17 = new Date(2026, 11, 17, 9, 12).toISOString();
    expect(needsYouWords(item('source_stale', { source_id: 'src_kiez', since: dec17 }), ctx)).toMatchObject({ title: 'Kiez Kino hasn’t updated in 4 days.', meta: 'Source · since Dec 17' });
    expect(needsYouWords(item('source_error', { source_id: 'src_kiez', code: 'ical_invalid', since: dec17 }), ctx).meta).toBe('Source · since Dec 17');
  });
  it('is honest about kinds it doesn’t know', () => {
    expect(needsYouWords(item('brand_new_kind'), ctx).title).toBe('Something needs a look (brand_new_kind).');
  });
});

describe('log', () => {
  it('phrases counts and sources', () => {
    expect(activityWords(entry('invitations_sent', { created: 3, updated: 0, cancelled: 0 }, { source_id: 'src_luma' }), ctx).text).toBe('Sent 3 invitations from Luma');
    expect(activityWords(entry('invitations_sent', { created: 0, updated: 2, cancelled: 1 }, { source_id: 'src_kiez' }), ctx).text).toBe('Updated 2 invitations from Kiez Kino, withdrew 1');
    expect(activityWords(entry('maybe_converted', { events: 1 }), ctx).text).toBe('Turned 1 Maybe event into an invitation');
    expect(activityWords(entry('duplicate_withdrawn', { events: 2 }, { source_id: 'src_luma' }), ctx)).toEqual({ text: 'Withdrew 2 duplicates from Luma: the organiser invited you directly', icon: 'copy-x' });
    expect(activityWords(entry('travel_blocks', { skipped_online: 1 }), ctx)).toEqual({ text: 'Skipped travel for 1 event with an online location', icon: 'skip-forward' });
    expect(activityWords(entry('travel_blocks', { created: 4, removed: 1 }), ctx).text).toBe('Made 4 travel blocks, removed 1');
    expect(activityWords(entry('source_added', {}, { auto: true, kind: 'calendar', source_id: 'src_luma' }), ctx).text).toBe('Added Luma: new in the sender account');
    expect(activityWords(entry('connection_linked', {}, { role: 'sender' }), ctx).text).toBe('Linked the sender account');
  });
  it('names the event when an entry covers exactly one', () => {
    const fri = new Date(2026, 11, 25, 19, 0).toISOString();
    expect(activityWords(entry('travel_blocks', { updated: 1 }, { event_start: fri }), ctx).text).toBe('Moved a travel block for Fri 19:00');
    expect(activityWords(entry('travel_blocks', { created: 2 }, { event_start: fri }), ctx).text).toBe('Made 2 travel blocks for Fri 19:00');
    expect(activityWords(entry('maybe_converted', { events: 1 }, { source_id: 's', event_start: fri }), ctx).text).toBe('Turned the Maybe event for Fri 19:00 into an invitation');
    expect(activityWords(entry('invitations_sent', { created: 1, updated: 0, cancelled: 0 }, { source_id: 'src_luma', event_start: fri }), ctx).text).toBe('Sent an invitation for Fri 19:00 from Luma');
    expect(activityWords(entry('invitations_sent', { created: 0, updated: 0, cancelled: 1 }, { source_id: 'src_luma', event_start: fri }), ctx).text).toBe('Withdrew an invitation for Fri 19:00 from Luma');
    expect(activityWords(entry('duplicate_withdrawn', { events: 1 }, { source_id: 'src_luma', event_start: fri }), ctx).text).toBe('Withdrew the duplicate for Fri 19:00 from Luma: the organiser invited you directly');
  });
});

describe('reasons, health, errors, push', () => {
  it('covers the reason codes with params', () => {
    expect(reasonText('muted_word', { word: 'webinar' })).toBe('Mentions “webinar”');
    expect(reasonText('google_error', { http: 400 })).toBe('Google refused it (400)');
    expect(reasonText('duplicate_withdrawn')).toBe('Withdrawn: you got the organiser’s own invitation.');
    // Travel: leg reasons from GET /travel/upcoming
    for (const c of ['chained', 'stay', 'trip', 'one_way', 'return_off', 'skipped_by_you', 'no_travel_keyword', 'round_trip']) expect(reasonText(c)).not.toMatch(/^Unknown/);
  });
  it('words source health', () => {
    expect(sourceHealthText({ status: 'error', code: 'google_error', params: { http: 500 }, since: null })).toBe('Google refused the last read (500).');
    expect(sourceHealthText({ status: 'ok', code: null, params: {}, since: null })).toBe('Working');
  });
  it('words API errors', () => {
    expect(errorText({ code: 'conflict', params: { count: 3 } })).toBe('Still used by 3 sources.');
    expect(errorText({ code: 'network_error' })).toMatch(/Couldn’t reach/);
    expect(errorText({ code: 'in_demo' })).toMatch(/demo can’t open Google/);
  });
  it('words push payloads and picks where a tap goes', () => {
    expect(pushWords({ kind: 'health', problem: 'source_error', needs_you_id: 'n', source_id: 'src_1', code: 'ical_invalid' }, now).url).toBe('/sources/src_1');
    expect(pushWords({ kind: 'health', problem: 'connection_broken', needs_you_id: 'n', role: 'main' }, now).body).toBe('The main account needs reconnecting.');
    expect(pushWords({ kind: 'test' }, now).url).toBe('/settings');
  });
});

describe('landing page line', () => {
  it('words each reason, unknown codes generically', () => {
    expect(signInText({ kind: 'auth_error', code: 'not_allowed' })).toEqual({
      text: 'This Calendula is private: it belongs to one person.', hint: 'You can look around the demo with sample data.' });
    expect(signInText({ kind: 'auth_error', code: 'denied' }).text).toBe('Google sign-in was cancelled.');
    expect(signInText({ kind: 'auth_error', code: 'state_expired' }).hint).toBe('Try again.');
    expect(signInText({ kind: 'auth_error', code: 'token_exchange_failed' }).text).toBe('Google sign-in didn’t finish.');
    expect(signInText({ kind: 'signed_out' }).text).toBe('Signed out.');
    expect(signInText({ kind: 'not_signed_in' }).text).toBe('You’re not signed in.');
  });
});
