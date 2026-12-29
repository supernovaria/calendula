/**
 * Every code the backend sends, in words (UI-SPEC 3 and 8; backend/src/api/reasons.ts).
 * The backend never sends text: reasons, needs-you kinds, activity kinds, health codes,
 * push kinds and error codes all become sentences here. Add to this module;
 * keep one function per family so a code is worded in exactly one place.
 *
 * Plain, sentence case, typographic apostrophes, times as "14:05" / "Yesterday" / "Dec 19".
 */
import type * as T from '../api/types';
import type { SignInReason } from '../lib/signin';
import { daysBetween, hhmm, since, whenEvent, whenPast } from '../lib/time';

/** Icon names this module may ask for (see components/icons.tsx). */
export type WordIcon = 'send' | 'calendar-plus' | 'copy-x' | 'skip-forward' | 'tram' | 'check' | 'refresh-cw' | 'plus';

export interface WordContext {
  now?: number;
  /** A source's display name, if known. */
  sourceName?: (id: string) => string | null | undefined;
  /** A source's health, if known (for "hasn't updated in N days"). */
  source?: (id: string) => T.Source | undefined;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0) || 0);

/** An ISO time param (the backend's `event_start`, `since`) in ms; null when absent or unreadable. */
function isoParam(v: unknown): number | null {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return isNaN(t) ? null : t;
}

function srcName(ctx: WordContext, id: unknown, fallback = 'a source'): string {
  const name = ctx.sourceName?.(str(id));
  return name && name.trim() ? name : fallback;
}

export const ROLE_NAME: Record<T.ConnectionRole, string> = { main: 'main account', sender: 'sender account' };
const roleName = (r: unknown) => (r === 'main' || r === 'sender' ? ROLE_NAME[r] : 'Google account');

// ---- Reasons (filtered, skipped, failed) ---------------------------------------------

export function reasonText(code: string, params: T.Params = {}): string {
  switch (code) {
    case 'online': return 'Online event';
    case 'muted_word': return params.word ? `Mentions “${params.word}”` : 'Mentions a muted word';
    case 'outside_days': return 'Not on one of your days';
    case 'outside_hours': return 'Outside your hours';
    case 'beyond_horizon': return 'Further ahead than this source looks';
    case 'past': return 'Already over';
    case 'duplicate_withdrawn': return 'Withdrawn: you got the organiser’s own invitation.';
    case 'has_other_guests': return 'Has other guests, so it was left alone';
    case 'no_route': return 'No route found';
    case 'geocode_failed': return params.which === 'origin' ? 'Couldn’t find the starting point on the map' : 'Couldn’t find the place on the map';
    case 'same_place': return 'Same place as the event before';
    case 'too_short': return 'Too short to travel for';
    case 'no_location': return 'No place given';
    case 'not_going': return 'You’re not going';
    case 'not_busy': return 'Shown as free';
    case 'all_day': return 'All-day event';
    case 'paused': return 'During a pause';
    case 'travel_off': return 'Travel blocks are off';
    case 'source_cancelled': return 'Cancelled at the source';
    case 'ical_fetch_failed': return 'The link didn’t answer';
    case 'ical_too_large': return 'The link’s file is too large to read';
    case 'ical_invalid': return 'The link doesn’t return a calendar file';
    case 'source_unavailable': return 'Can’t read this calendar any more';
    case 'maybe_not_confirmed': return 'Waiting for the invitation to arrive';
    case 'google_error': return params.http ? `Google refused it (${params.http})` : 'Google refused it';
    case 'token_revoked': return 'Access to the Google account was revoked';
    case 'missing_scopes': return 'Some permissions weren’t granted';
    case 'budget_exhausted': return 'Kept running out of time';
    case 'internal_error': return 'Something went wrong on our side';
    case 'maps_key_missing': return 'The maps key isn’t set up';
    case 'home_missing': return 'No home address yet';
    case 'missing_scope': return 'A permission is missing';
    // Travel: why one leg of an event got no block (GET /travel/upcoming)
    case 'chained': return 'Straight on to the next event';
    case 'stay': return 'Staying there for the next event';
    case 'trip': return 'No way back after a trip';
    case 'one_way': return 'One way';
    case 'return_off': return 'Going home between events is off';
    case 'skipped_by_you': return 'Skipped by you';
    case 'no_travel_keyword': return '“no travel” in the notes';
    case 'round_trip': return 'Way back of a round trip: already there';
    default: return `Unknown reason (${code})`;
  }
}

// ---- Source health (UI-SPEC 8) -------------------------------------------------------

export function sourceHealthText(h: Pick<T.SourceHealth, 'status' | 'code' | 'params' | 'since'>, now = Date.now()): string {
  if (h.status === 'ok') return 'Working';
  if (h.status === 'stale') return h.since ? `No update ${since(h.since, now)}` : 'No update yet';
  switch (h.code) {
    case 'source_unavailable': return 'Can’t read this calendar any more.';
    case 'ical_fetch_failed': return h.since ? `The link didn’t answer. Last update ${whenPast(h.since, now)}.` : 'The link didn’t answer.';
    case 'ical_too_large': return 'The link’s file is too large to read.';
    case 'ical_invalid': return 'The link doesn’t return a calendar file.';
    case 'google_error': return h.params.http ? `Google refused the last read (${h.params.http}).` : 'Google refused the last read.';
    default: return h.code ? `Can’t read this source (${h.code}).` : 'Can’t read this source.';
  }
}

// ---- Source event states -------------------------------------------------------------

export const EVENT_STATE: Record<T.SourceEventState, string> = {
  invited: 'Invited',
  going: 'Going',
  maybe: 'Maybe',
  declined: 'Declined',
  filtered: 'Filtered',
  waiting: 'Waiting to send',
  withdrawn_duplicate: 'Withdrawn',
  deleting: 'Removing the original…',
};

export const EVENT_ACTION: Record<T.SourceEventAction, string> = {
  'invite-anyway': 'Invite anyway',
  'undo-decline': 'Undo decline',
};


// ---- Needs you ------------------------------------------------------------------------

/** What a needs-you button does. `api` actions go to POST /needs-you/:id/:action. */
export type NeedsYouButton =
  | { kind: 'api'; action: T.NeedsYouAction; label: string; primary: boolean }
  | { kind: 'open'; href: string; label: string; primary: boolean }
  | { kind: 'reconnect'; role: T.ConnectionRole; label: string; primary: boolean };

export interface NeedsYouWords {
  title: string;
  meta: string;
  buttons: NeedsYouButton[];
  /** Dismiss can be undone (the UI holds the request for the undo window). */
  dismissable: boolean;
}

const DISMISS: NeedsYouButton = { kind: 'api', action: 'dismiss', label: 'Dismiss', primary: false };

export function needsYouWords(item: T.NeedsYouItem, ctx: WordContext = {}): NeedsYouWords {
  const now = ctx.now ?? Date.now();
  const p = item.params;
  const raised = whenPast(item.created_at, now);
  const words = (title: string, meta: string, ...buttons: NeedsYouButton[]): NeedsYouWords => ({
    title, meta, buttons: [...buttons, DISMISS], dismissable: true,
  });
  const openSource = (id: unknown): NeedsYouButton => ({ kind: 'open', href: `/sources/${encodeURIComponent(str(id))}`, label: 'Open source', primary: true });

  switch (item.kind) {
    case 'connection_broken':
      return words(`The ${roleName(p.role)} needs to be reconnected.`, `Google account · ${since(item.created_at, now)}`,
        { kind: 'api', action: 'reconnect', label: 'Reconnect', primary: true });
    case 'maybe_has_guests': {
      const start = isoParam(p.event_start);
      return words('A Maybe event has other guests, so it was left alone.', start === null ? 'Maybe calendar' : `Maybe calendar · ${cap(whenEvent(start, now))}`,
        { kind: 'api', action: 'convert-anyway', label: 'Convert anyway', primary: true });
    }
    case 'job_failed':
      return words(
        p.code === 'budget_exhausted'
          ? 'A background task kept running out of time and was stopped.'
          : 'A background task failed after several tries.',
        `${jobKindName(str(p.job_kind))} · ${raised}`,
        { kind: 'api', action: 'retry', label: 'Retry', primary: true });
    case 'source_stale': {
      const src = ctx.source?.(str(p.source_id));
      const from = isoParam(p.since) ?? src?.health.since ?? item.created_at - 2 * 24 * 3600_000;
      const days = Math.max(2, daysBetween(from, now));
      return words(`${cap(srcName(ctx, p.source_id))} hasn’t updated in ${days} days.`, `Source · ${since(from, now)}`, openSource(p.source_id));
    }
    case 'source_error': {
      const src = ctx.source?.(str(p.source_id));
      const began = isoParam(p.since) ?? src?.health.since ?? null;
      const health = sourceHealthText({ status: 'error', code: str(p.code), params: src?.health.params ?? {}, since: began }, now);
      return words(`${cap(srcName(ctx, p.source_id))} has a problem: ${lowerFirst(health)}`, `Source · ${since(began ?? item.created_at, now)}`, openSource(p.source_id));
    }
    case 'travel_time_not_found': {
      const start = isoParam(p.event_start);
      if (p.which === 'origin') {
        return words('Couldn’t find your home address on the map. Check it in Travel.', `Travel · ${raised}`,
          { kind: 'open', href: '/travel', label: 'Open Travel', primary: true });
      }
      const ev = start !== null ? `your ${whenEvent(start, now)} event` : 'an event';
      return words(
        p.reason === 'geocode_failed' ? `Couldn’t find the place of ${ev} on the map.` : `No route found to ${ev}.`,
        `Travel · ${raised}`);
    }
    case 'trip_away_unconfirmed': {
      const [out, back] = [isoParam(p.event_start), isoParam(p.event_back)];
      return words(out !== null && back !== null ? `Are you away between your trips on ${dayMonth(out)} and ${dayMonth(back)}?` : 'Are you away between two of your trips?',
        'Travel · until you confirm, travel blocks in between start from home',
        { kind: 'open', href: out !== null ? `/calendar/${new Date(out).toISOString().slice(0, 16)}Z` : '/calendar', label: 'Open in Calendar', primary: true });
    }
    case 'travel_failed':
      return words(
        p.http ? `Couldn’t make a travel block for one event: Google refused (${p.http}).` : 'Couldn’t make a travel block for one event: Google refused.',
        `Travel · ${raised}`);
    case 'travel_calendar_unreadable':
      return words(
        p.http ? `Can’t read a calendar used for travel blocks (${p.http}). Reconnect the main account.` : 'Can’t read a calendar used for travel blocks. Reconnect the main account.',
        `Travel · ${raised}`,
        { kind: 'reconnect', role: 'main', label: 'Reconnect', primary: true });
    default:
      return words(`Something needs a look (${item.kind}).`, raised);
  }
}

const dayMonth = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** Background job kinds in words (backend job names). */
export function jobKindName(kind: string): string {
  const k = kind.replace(/^[a-z]+\./, '');
  const names: Record<string, string> = {
    relay: 'Sending invitations', sync_source: 'Reading a source', sync: 'Reading a source', scan: 'Reading the sender’s calendars',
    readback: 'Reading answers', maybe_confirm: 'Converting a Maybe event', cancel_source: 'Removing a source’s invitations',
    answer: 'Undoing a decline', regular_event: 'Creating a regular event', daily: 'Daily check', travel_info: 'Travel line in invitations',
    replan: 'Planning travel blocks', recheck: 'Re-checking a travel time', colour: 'Setting the travel colour', calendars: 'Reading your calendars',
    flush: 'Sending notifications', health: 'Health notification', check: 'Checking a calendar', reconcile: 'Watching calendars',
    maintenance: 'Maintenance', linked: 'Linking an account',
  };
  return names[k] ?? 'Background task';
}

// ---- Log ("What it did") ----------------------------------------------------------------

export interface ActivityWords { text: string; icon: WordIcon }

export function activityWords(e: T.ActivityEntry, ctx: WordContext = {}): ActivityWords {
  const c = e.counts;
  const p = e.params;
  // Entries about exactly one event carry its start: " for Fri 19:00".
  const start = isoParam(p.event_start);
  const forEvent = start === null ? '' : ` for ${whenEvent(start, ctx.now ?? Date.now())}`;
  switch (e.kind) {
    case 'invitations_sent': {
      const from = ` from ${srcName(ctx, p.source_id, 'a source')}`;
      if (forEvent) {
        const verb = num(c.created) ? 'Sent' : num(c.updated) ? 'Updated' : num(c.cancelled) ? 'Withdrew' : null;
        if (verb) return { text: `${verb} an invitation${forEvent}${from}`, icon: 'send' };
      }
      const parts: string[] = [];
      if (num(c.created)) parts.push(`sent ${plural(num(c.created), 'invitation')}`);
      if (num(c.updated)) parts.push(parts.length ? `updated ${num(c.updated)}` : `updated ${plural(num(c.updated), 'invitation')}`);
      if (num(c.cancelled)) parts.push(parts.length ? `withdrew ${num(c.cancelled)}` : `withdrew ${plural(num(c.cancelled), 'invitation')}`);
      if (!parts.length) return { text: `Checked invitations${from}`, icon: 'send' };
      parts[0] += from;
      return { text: cap(parts.join(', ')), icon: 'send' };
    }
    case 'maybe_converted': {
      const n = num(c.events) || 1;
      if (forEvent) return { text: `Turned the Maybe event${forEvent} into an invitation`, icon: 'calendar-plus' };
      return { text: n === 1 ? 'Turned 1 Maybe event into an invitation' : `Turned ${n} Maybe events into invitations`, icon: 'calendar-plus' };
    }
    case 'duplicate_withdrawn': {
      const n = num(c.events) || 1;
      if (forEvent) return { text: `Withdrew the duplicate${forEvent} from ${srcName(ctx, p.source_id)}: the organiser invited you directly`, icon: 'copy-x' };
      return { text: `Withdrew ${plural(n, 'duplicate')} from ${srcName(ctx, p.source_id)}: the organiser invited you directly`, icon: 'copy-x' };
    }
    case 'source_added': {
      if (p.kind === 'maybe') return { text: 'Set up the Maybe calendar as a source', icon: 'plus' };
      const name = srcName(ctx, p.source_id, p.kind === 'ical' ? 'a link' : 'a calendar');
      return { text: p.auto ? `Added ${name}: new in the sender account` : `Added ${name} as a source`, icon: 'plus' };
    }
    case 'regular_event_created':
      return { text: 'Created a regular event in Optional', icon: 'calendar-plus' };
    case 'travel_blocks':
      return travelBlocksWords(c, forEvent);
    case 'travel_calendar_created':
      return { text: p.slot === 'maybe' ? 'Made the Travel (maybe) calendar' : 'Made the Travel calendar', icon: 'calendar-plus' };
    case 'connection_linked':
      return { text: `Linked the ${roleName(p.role)}`, icon: 'check' };
    default:
      return { text: `Unlisted entry (${e.kind})`, icon: 'refresh-cw' };
  }
}

function travelBlocksWords(c: Record<string, number>, forEvent = ''): ActivityWords {
  const parts: string[] = [];
  const first = (n: number) => (forEvent && n === 1 ? 'a travel block' : plural(n, 'travel block'));
  const blocks = (n: number, verb: string) => parts.push(parts.length ? `${verb} ${n}` : `${verb} ${first(n)}`);
  if (num(c.created)) blocks(num(c.created), 'made');
  if (num(c.updated)) blocks(num(c.updated), 'moved');
  if (num(c.removed)) blocks(num(c.removed), 'removed');
  if (num(c.errors)) parts.push(`${num(c.errors)} failed`);
  const skipped: string[] = [];
  if (num(c.skipped_online)) skipped.push(`${plural(num(c.skipped_online), 'event')} with an online location`);
  if (num(c.skipped_paused)) skipped.push(`${plural(num(c.skipped_paused), 'event')} during a pause`);
  if (num(c.skipped_too_short)) skipped.push(`${plural(num(c.skipped_too_short), 'trip')} too short to count`);
  if (num(c.skipped_same_place)) skipped.push(`${plural(num(c.skipped_same_place), 'event')} at the same place`);
  if (parts.length) {
    const text = cap(parts.join(', ')) + forEvent + (skipped.length ? `; skipped ${skipped.join(', ')}` : '');
    return { text, icon: 'tram' };
  }
  if (skipped.length) return { text: `Skipped travel for ${skipped.join(', ')}`, icon: 'skip-forward' };
  return { text: 'Checked travel blocks', icon: 'tram' };
}

// ---- Connections and status tiles -------------------------------------------------------

export function connectionText(c: Pick<T.Connection, 'status' | 'pending'>): string {
  if (c.pending?.kind === 'reconnect') return 'Reconnecting…';
  switch (c.status) {
    case 'ok': return 'Connected';
    case 'needs_reconnect': return 'Needs reconnecting';
    case 'not_connected': return 'Not connected';
  }
}

export function queueText(depth: number, nextRunAt: number | null): string {
  if (depth === 0) return 'Empty';
  const jobs = plural(depth, 'job');
  return nextRunAt ? `${jobs} · next ${hhmm(nextRunAt)}` : jobs;
}

export function problemsText(n: number): string {
  return n === 0 ? 'All working' : plural(n, 'problem');
}

// ---- Travel (GET /travel: problems, colour status) --------------------------------------------

/** Why travel blocks aren't being made (Travel.problems). */
export function travelProblemText(code: string): string {
  switch (code) {
    case 'home_missing': return 'Add your home address to start making travel blocks.';
    case 'maps_key_missing': return 'The server has no Google Maps key, so travel times can’t be looked up.';
    case 'main_not_connected': return 'Connect the main account in Settings to make travel blocks.';
    default: return `Travel blocks need a look (${code}).`;
  }
}

/** The Travel calendar's colour, as Google has it (Travel.colour.status). Null when there's nothing to say. */
export function colourStatusText(status: string | null, opts: { waiting?: boolean } = {}): string | null {
  switch (status) {
    case null: case 'applied': return null;
    case 'pending': return opts.waiting ? 'Set once the Travel calendar is made.' : 'Setting the colour in Google…';
    case 'missing_scope': return 'Google didn’t allow the colour change. Reconnect the main account in Settings.';
    case 'error': return 'Google refused the colour. Try again or pick another.';
    default: return `The colour needs a look (${status}).`;
  }
}

// ---- Pending (UI-SPEC 3) -------------------------------------------------------------------

export function pendingText(p: T.Pending): string {
  switch (p.kind) {
    case 'backfill': return 'Filling: sending in batches';
    case 'reconnect': return 'Waiting for Google…';
    case 'apply_rules': return 'Applying rules…';
    case 'refresh': return 'Loading…';
    case 'scan': return 'Reading the sender’s calendars…';
    case 'create': return 'Creating…';
    case 'answer': return 'Sending your answer…';
    case 'replan': return 'Planning travel blocks…';
    case 'check': return 'Checking…';
    default: return 'Working…';
  }
}

// ---- Errors from the API ----------------------------------------------------------------

/** One sentence for a failed request, shown next to what failed. */
export function errorText(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  const params = (e as { params?: T.Params } | null)?.params ?? {};
  switch (code) {
    case 'network_error': return 'Couldn’t reach Calendula. Check the connection and try again.';
    case 'in_demo': return 'The demo can’t open Google: linking accounts needs a real sign-in.';
    case 'bad_response': return 'Calendula answered with something unreadable. Try again.';
    case 'forbidden': return 'Not allowed for this account.';
    case 'not_found': return 'This isn’t there any more.';
    case 'invalid': return 'That value isn’t accepted.';
    case 'conflict':
      if (params.reason === 'is_default') return 'The default template can’t be deleted.';
      if (params.reason === 'readded') return 'It was added again meanwhile, so it can’t be restored.';
      if (typeof params.count === 'number' && params.count > 0) return `Still used by ${plural(params.count, 'source')}.`;
      return 'That clashes with something that already exists.';
    case 'google_error': return 'Google Calendar didn’t answer. Try again.';
    case 'not_connected': return params.role === 'sender'
      ? 'The sender account isn’t connected. Connect it in Settings.' : 'Your Google account isn’t connected. Connect it in Settings.';
    case 'rate_limited': return 'Too many tries in a row. Wait a minute and try again.';
    case 'not_implemented': return 'Not available yet.';
    case 'unauthorized': return 'Signed out. Sign in again.';
    default: return 'Something went wrong on the server. Try again.';
  }
}

// ---- Push (the service worker has its own copy: public/sw.js) ------------------------------

export interface PushWords { title: string; body: string; url: string }

/** What a payload this app doesn't know (or can't read) shows: something, never nothing. */
const PUSH_FALLBACK: PushWords = { title: 'Calendula', body: 'Something changed. Open Calendula to see it.', url: '/overview' };

export function pushWords(p: T.PushPayload, now = Date.now()): PushWords {
  if (!p || typeof p !== 'object') return PUSH_FALLBACK;
  switch (p.kind) {
    case 'leave_time_changed': {
      const [next, old, start] = [isoParam(p.new_leave), isoParam(p.old_leave), isoParam(p.event_start)];
      if (next === null || old === null || start === null) return PUSH_FALLBACK;
      return {
        title: 'Leave time changed',
        body: `Leave at ${hhmm(next)} now (was ${hhmm(old)}) for your ${hhmm(start)} event.`,
        url: '/travel',
      };
    }
    case 'going_changed': {
      const start = isoParam(p.event_start);
      return {
        title: 'An event changed',
        body: p.change === 'moved' && start !== null
          ? `An event you’re going to moved to ${whenEvent(start, now)}.`
          : p.change === 'place_changed' ? 'An event you’re going to changed place.' : 'An event you’re going to was cancelled.',
        url: '/overview',
      };
    }
    case 'health': {
      const problems: Record<string, string> = {
        connection_broken: `the ${roleName(p.role)} needs reconnecting`,
        source_stale: 'a source hasn’t updated in 2 days',
        source_error: `a source can’t be read${p.code ? ` (${lowerFirst(reasonText(p.code)).replace(/\.$/, '')})` : ''}`,
        job_failed: 'a background task failed',
      };
      const problem = problems[p.problem] ?? 'something needs a look';
      const url = p.problem === 'connection_broken' ? '/settings'
        : (p.problem === 'source_stale' || p.problem === 'source_error') && p.source_id ? `/sources/${encodeURIComponent(p.source_id)}`
        : '/overview';
      // The title already says "Calendula needs you": the body names the problem only.
      return { title: 'Calendula needs you', body: `${cap(problem)}.`, url };
    }
    case 'test':
      return { title: 'Calendula', body: 'Test notification: alerts reach this device.', url: '/settings' };
    default:
      return PUSH_FALLBACK;
  }
}

// ---- Sign-in screen (lib/signin.ts) -------------------------------------------------------------

/**
 * The landing page's line about signing in, and an optional hint. `auth_error` codes come from the backend's
 * `/?auth_error=<code>` after a failed sign-in (api/routes.ts finishOAuth → authFailed).
 */
export function signInText(r: SignInReason): { text: string; hint?: string } {
  if (r.kind === 'signed_out') return { text: 'Signed out.' };
  if (r.kind === 'not_signed_in') return { text: 'You’re not signed in.' };
  switch (r.code) {
    case 'not_allowed':
      // Mostly strangers trying the button: say whose it is, and offer the demo (the owner knows to pick another account).
      return { text: 'This Calendula is private: it belongs to one person.', hint: 'You can look around the demo with sample data.' };
    case 'denied': return { text: 'Google sign-in was cancelled.' };
    case 'state_mismatch': case 'state_expired':
      return { text: 'The Google sign-in took too long or was started in another tab.', hint: 'Try again.' };
    default: return { text: 'Google sign-in didn’t finish.', hint: 'Try again.' };
  }
}

// ---- Settings (Settings and Settings › Advanced) ---------------------------------------------

/**
 * `/settings?auth_error=<reason>` after linking a Google account (backend api/routes.ts
 * finishOAuth → authFailed). `different_account` gets its own block with two buttons.
 */
export function authErrorText(reason: string, role: T.ConnectionRole | null): string {
  const other = role === 'main' ? ROLE_NAME.sender : role === 'sender' ? ROLE_NAME.main : 'other account';
  switch (reason) {
    case 'different_account': return 'You signed in with a different Google account than the linked one.';
    case 'same_account': return `That Google account is already linked as the ${other}. Pick a different one.`;
    case 'missing_scopes': return 'Some permissions weren’t granted. Try again and leave every box ticked.';
    case 'denied': return 'Google sign-in was cancelled.';
    case 'state_mismatch': case 'state_expired': case 'session_mismatch':
      return 'The Google sign-in took too long or was started in another tab. Try again.';
    default: return 'Google sign-in didn’t finish. Try again.';
  }
}

/** What "Use this account instead" changes (backend README "Linking Google accounts"). */
export function replaceAccountNote(role: T.ConnectionRole): string {
  return role === 'main'
    ? 'Switching starts over for the new account: Calendula reads its calendars from scratch and makes the travel blocks again there.'
    : 'Switching starts over for the new account: Calendula reads its calendars from scratch, as on first setup.';
}

/** Notification kinds (GET /notifications `kinds_available`; backend push/notify.ts). */
export const NOTIFICATION_KIND: Record<T.NotificationKind, { label: string; detail: string }> = {
  leave_time_changed: { label: 'Leave time changed', detail: 'A re-check moves when you need to leave by more than the threshold.' },
  going_changed: { label: 'An event changed', detail: 'An event you’re going to moves, changes place or is cancelled.' },
  health: { label: 'Something stopped working', detail: 'A Google account needs reconnecting, a source stops updating, or a background task fails.' },
  needs_you: { label: 'Other things that need you', detail: 'Decisions such as a Maybe event with other guests.' },
};
/** Kinds the backend lists but never sends yet (backend README "Push payloads"). */
export const NOTIFICATION_KIND_UNSENT: readonly T.NotificationKind[] = ['needs_you'];

/** POST /push/test's answer, in place under the button. */
export function pushTestText(r: T.PushTestResult): { ok: boolean; text: string } {
  const code = r.push_service_status ? ` (${r.push_service_status})` : '';
  switch (r.status) {
    case 'delivered': return { ok: true, text: `The push service took it${code}. It should show up here in a few seconds.` };
    case 'gone': return { ok: false, text: `The push service says this device’s subscription expired${code}, so it was removed. Turn alerts on again.` };
    case 'rejected': return { ok: false, text: `The push service refused it${code}.` };
    case 'network_error': return { ok: false, text: 'Couldn’t reach the push service. Try again in a minute.' };
    default: return { ok: false, text: `Unknown answer from the push service (${String(r.status)}).` };
  }
}

/** API names in GET /system `api_usage` (backend countApi callers). */
export function apiName(api: string): string {
  const names: Record<string, string> = {
    calendar: 'Google Calendar', oauth: 'Google sign-in', routes: 'Routes (travel times)', geocoding: 'Geocoding',
    push: 'Push messages', maps: 'Maps',
  };
  return names[api] ?? api;
}

/** A job's state in the Advanced queue. */
export function jobStatusText(status: string): string {
  return status === 'queued' ? 'Waiting' : status === 'running' ? 'Running' : status === 'dead' ? 'Failed' : status;
}
