/**
 * The calendar page's state and everything that changes it. Edits show at once and are sent
 * one after another; what Google refuses is put back and said. One plain object plus a
 * counter: `bump()` after a change redraws the page.
 */
import { signal } from '@preact/signals';
import { api, ApiError, keepaliveDuring } from '../../api/client';
import type * as T from '../../api/types';
import { errorText } from '../../wording';
import {
  addMonths, awayPlace, BLANK, byTime, can, clock, dateOf, dayFromIso, dayOf, dayText, editable, endDay, fromWire, inStrip, isAway, isDone, joinRem, KINDS, length, matches,
  minuteOf, missing, monthOf, movedId, msOf, pageOf, plainText, plural, daysToRead, readDay, readIsDue, readLength, readTime, remMinutes, remText, remToWire, shownLen, signed, tripOf, TRIP_NAME, weekday, weeksOf, wireTime, withTrip,
  type Ev, type Kind,
} from './model';
import { look, tipFor, type Around, type Offer, type Tip } from './suggest';

// ---- State ------------------------------------------------------------------------------

export type Field = 'title' | 'place' | 'note' | 'from' | 'to' | 'ap' | 'day' | 'start' | 'eday' | 'end' | 'dend' | 'len' | 'fa' | 'fb';
export type Tab = 'view' | 'props' | 'history' | 'keys';
export type Warning = 'series' | 'del' | 'mail' | 'mix';
export const WARNINGS: Record<Warning, string> = {
  series: 'Changing a whole series', del: 'Deleting 5 or more events at once', mail: 'Emailing guests', mix: 'Replacing different values with one',
};

/** A travel block Calendula made; drawn from its event, so it follows while you drag. */
export interface Block { of: string; leg: string; start: number; day: number; len: number; title: string; cal: string }

/** Text typed in a field, or a drag: shown on the events before it's kept. */
interface Live { uids: Set<string>; fn: (e: Ev) => Partial<Ev>; field?: Field; raw?: string; bad?: boolean; targets?: Ev[]; different?: number; drag?: boolean }

interface Local { uid: string; a: Partial<Ev>; b: Partial<Ev> }
export interface Entry extends T.CalEntry {
  /** Edits of this session know what they changed; older ones only the server does. */
  local?: Local[];
  /** Not on the server: drafts and travel choices. */
  here?: boolean;
  key?: string;
  sel?: number;
  move?: [number, number];
  /** Weeks of a moved series: their names at Google before and after. */
  ids?: Map<string, [string, string]>;
}

export interface Ask { kind: Warning; title: string; text: string; go: () => void }

const newId = (p: string) => p + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => (b % 36).toString(36)).join('');
export const SESSION = newId('s');

const today0 = dayOf(Date.now());
export const S = {
  events: new Map<string, Ev>(),
  blocks: [] as Block[],
  calendars: [] as T.CalCalendar[],
  sender: false,
  prefs: { declined: 'faded', maybe: 'striped', travel_blocks: true, no_warning: ['mix'] } as T.CalPrefs,
  travel: null as T.Travel | null,
  /** Monday of the week shown. */
  week: today0 - weekday(today0),
  /** What's in the middle. The editor always works on the week. */
  view: 'week' as 'week' | 'month',
  /** First day of the month in the small calendar, and in the middle in month view. */
  month: monthOf(today0),
  /** A day clicked in the small calendar or the month: its column is tinted, nothing more. */
  mark: null as number | null,
  sel: new Set<string>(),
  anchor: null as string | null,
  /** Counts selections: repeating an edit joins the last entry only within one. */
  selNo: 0,
  query: '',
  hits: new Set<string>(),
  tab: 'props' as Tab,
  field: null as Field | null,
  live: null as Live | null,
  scope: 'one' as 'one' | 'series',
  titleMode: 'set' as 'set' | 'pre' | 'find',
  find: '', replace: '',
  mail: false,
  stepM: 15, stepD: 1,
  onlyTravel: false,
  history: [] as Entry[],
  ask: null as Ask | null,
  quietNow: new Set<Warning>(),
  message: '',
  problem: '',
  /** Just created: the panel keeps saying what's missing or that it's saved. */
  making: null as string | null,
  showTip: false,
  flash: null as { at: number; text: string; day: string } | null,
  pulse: new Set<string>(),
  clip: null as { events: Ev[]; week: number } | null,
  loaded: false,
  /** The days read last: outside them, no events doesn't mean a free day. */
  read: [0, 0] as [number, number],
  /** Today, listed beside every week: the day it was last read, and whether that failed. */
  todayRead: null as number | null,
  todayFailed: false,
  loadError: null as unknown,
  searching: false,
  /** The year the search has got to on its way back; null when it isn't going back. */
  searchYear: null as number | null,
  /** Older events couldn't be read: the search is incomplete. */
  searchGap: false,
  unreadable: [] as string[],
};
export const tick = signal(0);
export const bump = () => { tick.value++; };
/** The page has two modes: looking, where nothing can change by accident (the default), and the editor. */
export const editing = signal(false);
export function setEditing(on: boolean): void {
  save();
  if (S.ask) return; // answered first
  if (on) setView('week');
  editing.value = on;
  S.field = null;
  S.tab = 'props';
  if (!on && S.sel.size > 1) { S.sel = new Set(); newSelection(); }
  // While looking nothing says what a change applies to: an answer is for this one event, and mails nobody.
  if (!on && (S.scope !== 'one' || S.mail)) { S.scope = 'one'; S.mail = false; S.selNo++; }
  bump();
}
/** The field to focus after the next draw. */
export const wantFocus = signal<Field | null>(null);

export const today = () => dayOf(Date.now());
export const live = (e: Ev): Ev => (S.live?.uids.has(e.uid) ? { ...e, ...S.live.fn(e) } : e);
export const all = () => [...S.events.values()].filter((e) => !e.gone);
export const calendarOf = (id: string) => S.calendars.find((c) => c.id === id);
/** Where new events can go: calendars you write to, without the ones Calendula fills. */
export const myCalendars = () => S.calendars.filter((c) => c.writable && !c.own);
export const defaultCalendar = () => (myCalendars().find((c) => c.primary) ?? myCalendars()[0])?.id ?? 'primary';
/** Its reminders, the calendar's own ones included. */
export const remindersOf = (e: Ev) => e.rem ?? joinRem((calendarOf(e.cal)?.reminders ?? []).map((r) => `${r.method}:${r.minutes}`));
export const lookOf = (e: Ev): T.CalLook => (e.answer === 'no' ? S.prefs.declined ?? 'faded' : e.answer === 'maybe' ? S.prefs.maybe ?? 'striped' : 'full');

/** Years of search results may be loaded: trips and time away only matter around now and the week shown. */
const nearby = () => all().filter((e) => e.day > today() - 90 || Math.abs(e.day - S.week) < 90);

let aroundAt = -1;
let aroundIs: Around | null = null;
/** Trips, time away and what pairs up; worked out once per draw. */
export function around(): Around {
  if (aroundAt !== tick.value || !aroundIs) { aroundIs = look(nearby().map(live), S.travel?.home_address ?? null, today()); aroundAt = tick.value; }
  return aroundIs;
}
export const tip = (e: Ev): Tip | null => tipFor(e, around());

export function bufferOf(e: Ev): number {
  const t = tripOf(e);
  if (!t) return 0;
  return e.buffer ?? (t.by ? S.travel?.trip_buffers[t.by] ?? 0 : 0);
}

const searchContext = () => ({ today: today(), calendarName: (id: string) => calendarOf(id)?.name ?? id, reminders: remindersOf });
export const inWeek = (e: Ev) => endDay(e) > S.week && e.day < S.week + 7;
/** The days in the middle: [first, day after the last]. */
export const daysShown = (): [number, number] => (S.view === 'month' ? [pageOf(S.month), pageOf(S.month) + weeksOf(S.month) * 7] : [S.week, S.week + 7]);
const inView = (e: Ev) => { const [a, b] = daysShown(); return endDay(e) > a && e.day < b; };
/** Search results: what's coming, then the past, newest first. Older finds join at the end, so nothing moves under the pointer. */
const byRelevance = (a: Ev, b: Ev) => {
  const [x, y] = [isPast(a), isPast(b)];
  return x === y ? (x ? byTime(b, a) : byTime(a, b)) : x ? 1 : -1;
};
export const isPast = (e: Ev) => endDay(e) <= today();
/** The events on screen, in reading order. */
export const shown = () => all()
  .filter((e) => (S.query ? S.hits.has(e.uid) : inView(e) && (lookOf(e) !== 'hidden' || S.sel.has(e.uid)))).sort(S.query ? byRelevance : byTime);
/** What an edit is for. An event moved out of the week shown stays selected, so repeating the move still includes it. */
export const picked = () => (S.query ? shown() : all().sort(byTime)).filter((e) => S.sel.has(e.uid));
const targets = (es: Ev[], scope = S.scope) => (scope === 'series' ? all().filter((e) => es.some((s) => s.uid === e.uid || (s.series && s.series === e.series))) : es);

/** The date fields take a click in the week while one event is being edited. */
export function pickingDate(): Ev | null {
  if (S.query || S.tab !== 'props' || !S.field || !['day', 'start', 'eday', 'end', 'dend'].includes(S.field)) return null;
  const es = picked();
  return es.length === 1 && editable(es[0]!) ? es[0]! : null;
}

// ---- Loading ----------------------------------------------------------------------------

/** Coming back to the page reads it again, unless that just happened. */
const JUST_READ_MS = 20_000;
/** When what's in the middle was last asked for. */
let readAt = -Infinity;
/** A search first reads this much, then goes on back in time. */
const SEARCH_BEFORE = 90;
const SEARCH_AFTER = 400;
const OLDER_STEP = 540;
/** Nothing for this many steps (about 4 years): that was the beginning. */
const EMPTY_STEPS = 3;
/** Google Calendar started in 2006; imported events can be a little older. */
const OLDEST = dayFromIso('2000-01-01');
/** Grows with every change made here: an answer asked for before it is out of date. */
let version = 0;
let loading = 0;
let again: ReturnType<typeof setTimeout> | null = null;
let later: ReturnType<typeof setTimeout> | null = null;
let searchedAt = -Infinity;
/** How far back the search has read, and how many steps in a row were empty. */
let olderFrom: number | null = null;
let emptySteps = 0;

const refOf = (cal: string, id: string) => `${cal}\n${id}`;
function byRef(): Map<string, Ev> {
  const m = new Map<string, Ev>();
  for (const e of S.events.values()) if (e.id) m.set(refOf(e.cal, e.id), e);
  return m;
}

function merge(r: T.CalRange, from: number, to: number): void {
  const refs = byRef();
  const here = new Set<string>();
  const blocks: Block[] = [];
  const waiting = [...S.events.values()].filter((e) => e.sent);
  // A moved series comes back under new names: its weeks are found by when they are.
  const names = new Set(r.events.map((w) => refOf(w.cal, w.id)));
  const when = (series: string, day: number, start: number) => `${series} ${day} ${start}`;
  const renamed = new Map([...S.events.values()].filter((e) => e.series && e.id && !e.gone && !names.has(refOf(e.cal, e.id))).map((e) => [when(e.series!, e.day, e.allday ? -1 : e.start), e]));
  for (const w of r.events) {
    if (w.block) {
      if (w.start_ms !== null && w.end_ms !== null) {
        blocks.push({ of: w.block.of, leg: w.block.leg, day: dayOf(w.start_ms), start: minuteOf(w.start_ms), len: Math.round((w.end_ms - w.start_ms) / 60_000), title: w.title, cal: w.cal });
      }
      continue;
    }
    let old = refs.get(refOf(w.cal, w.id));
    if (!old && w.answer !== null) {
      // An invite sent from here has arrived: it takes over the placeholder.
      const i = waiting.findIndex((e) => e.title === w.title && (w.start_ms !== null ? !e.allday && msOf(e.day, e.start) === w.start_ms : e.allday && e.day === dayFromIso(w.start_date!)));
      if (i >= 0) old = waiting.splice(i, 1)[0];
    }
    if (!old && w.series) old = renamed.get(w.start_ms !== null ? when(w.series, dayOf(w.start_ms), minuteOf(w.start_ms)) : when(w.series, dayFromIso(w.start_date!), -1));
    const e = fromWire(w, old?.uid ?? newId('e'));
    // A search answer leaves travel choices out for ordinary events: keep what's known.
    // What it was started as, while the panel still offers to switch it.
    if (old && old.uid === S.making) e.kind = old.kind;
    if (old && !w.key) Object.assign(e, { key: old.key, mode: old.mode, buffer: old.buffer, quiet: old.quiet });
    S.events.set(e.uid, e);
    here.add(e.uid);
  }
  // A calendar that couldn't be read this time keeps what it had: missing from the answer doesn't mean gone.
  const unread = new Set(r.errors.map((x) => x.cal));
  for (const e of [...S.events.values()]) {
    if (e.id && !here.has(e.uid) && !e.gone && !unread.has(e.cal) && endDay(e) > from && e.day < to) { S.events.delete(e.uid); S.sel.delete(e.uid); }
  }
  // Every block that reaches into these days came back, also one that starts the evening before.
  const outside = (b: Block) => b.day >= to || b.day * 1440 + b.start + b.len <= from * 1440;
  S.blocks = [...S.blocks.filter((b) => outside(b) || unread.has(b.cal)), ...blocks];
  S.calendars = r.calendars;
  S.sender = r.sender;
  S.unreadable = r.errors.map((x) => r.calendars.find((c) => c.id === x.cal)?.name ?? x.cal);
}

let lastCount = 0;
let lastErrors = 0;
/** Counts the reads of what's in the middle: only the newest says how that went. */
let newest = 0;
/** `older`: a step back of the search, which says itself when it fails. `today`: beside a week further off. */
async function load(from: number, to: number, fresh = false, what: 'shown' | 'search' | 'older' | 'today' = 'shown'): Promise<boolean> {
  const v = version;
  const older = what === 'older';
  const aside = older || what === 'today';
  const mine = what === 'shown' ? ++newest : 0;
  loading++;
  try {
    const r = await api.calendarRange(msOf(from, 0), msOf(to, 0), fresh);
    if (v !== version || queue.length || running) { if (!older) refreshIn(2500); return false; }
    if (older) { r.calendars = S.calendars; r.sender = S.sender; }
    lastCount = r.events.length;
    lastErrors = r.errors.length;
    const unreadable = S.unreadable;
    merge(r, from, to);
    if (aside) S.unreadable = unreadable; // the search says it itself
    const t = today();
    if (from <= t && t < to) { S.todayRead = t; S.todayFailed = false; }
    if (mine && mine === newest) {
      S.loaded = true;
      S.loadError = null;
      // A read of only what's on screen leaves the days around it as they were read before.
      if (!(S.read[0] <= from && to <= S.read[1])) S.read = [from, to];
    } else if (what === 'search') S.loaded = true;
    return true;
  } catch (e) {
    if (older) throw e;
    if (what === 'search') S.searchGap = true; // said above the results
    else if (from <= today() && today() < to) S.todayFailed = true;
    if (mine && mine === newest) S.loadError = e;
    if (what === 'shown') readAt = -Infinity; // tried again in a minute, also while the page only sits there
    return false;
  } finally {
    loading--;
    bump();
  }
}
/** `near`: only what's on screen (and today), to keep an open page current; the weeks around it are read when you go there. */
export function refresh(fresh = false, near = false): Promise<boolean> {
  readAt = Date.now();
  const t = today();
  const [from, to] = daysToRead(daysShown(), S.view === 'month', near, t);
  // Further away, today is still listed beside the week.
  if (t < from || t >= to) void load(t, t + 1, fresh, 'today');
  return load(from, to, fresh);
}
const refreshNow = () => { if (S.live?.drag) refreshIn(1500); else void refresh(); };
export function refreshIn(ms: number): void {
  if (again) clearTimeout(again);
  again = setTimeout(() => { again = null; refreshNow(); }, ms);
}
/** When to be there: the trip's own buffer, or the usual few minutes before anything else. Null without a time. */
export function beThereAt(e: Ev): { day: number; minute: number } | null {
  if (inStrip(e) || e.nd || e.nt) return null;
  const at = e.day * 1440 + e.start - (tripOf(e) ? bufferOf(e) : S.travel?.buffer_minutes ?? 0);
  return { day: Math.floor(at / 1440), minute: at % 1440 };
}
/** The travel blocks are worked out a few seconds after an edit; doesn't hold up a sooner refresh. */
function refreshLater(): void {
  if (later) clearTimeout(later);
  later = setTimeout(() => { later = null; refreshNow(); }, 8000);
}
/** Reads again unless something is going on. While you're only looking, just what's on screen. */
export function refreshIfIdle(): void {
  if (!loading && !queue.length && !running && !S.live) void refresh(false, !editing.value);
}

// ---- Keeping an open page current ---------------------------------------------------------
// One clock for the page and its small window. Every minute it redraws (the line for now, what's
// over), and reads Google again when that's due: every minute while one of the windows has the
// keyboard, every five while they only sit there. With no window in view nothing runs at all.

const windows = new Set<Window>();
let ticking: ReturnType<typeof setTimeout> | null = null;
const seen = () => [...windows].some((w) => !w.closed && w.document.visibilityState === 'visible');
const inUse = () => [...windows].some((w) => !w.closed && w.document.hasFocus());
/** On the minute, so the line for now moves when the clock does. */
const nextMinute = () => { ticking = setTimeout(everyMinute, 60_000 - (Date.now() % 60_000) + 50); };

function everyMinute(): void {
  ticking = null;
  if (!seen()) return;
  nextMinute();
  bump();
  // A new day: today's list starts over.
  if (readIsDue(Date.now() - readAt, inUse()) || (S.todayRead !== null && S.todayRead !== today())) refreshIfIdle();
}
/** Back in view, or clicked into. */
function cameBack(): void {
  if (!seen()) return;
  if (Date.now() - readAt >= JUST_READ_MS) refreshIfIdle();
  if (!ticking) { bump(); nextMinute(); }
}
/** Keeps the calendar current while this window shows it. Returns how to stop. */
export function watch(w: Window): () => void {
  windows.add(w);
  w.document.addEventListener('visibilitychange', cameBack);
  w.addEventListener('focus', cameBack);
  if (!ticking && seen()) nextMinute();
  return () => {
    windows.delete(w);
    w.document.removeEventListener('visibilitychange', cameBack);
    w.removeEventListener('focus', cameBack);
    if (!windows.size && ticking) { clearTimeout(ticking); ticking = null; }
  };
}

/** Search looks further than the week: a year ahead, and back to the first event. */
async function loadForSearch(): Promise<void> {
  if (S.searching) return;
  S.searching = true;
  S.searchGap = false;
  const t = today();
  if (Date.now() - searchedAt >= 5 * 60_000) {
    if (await load(t - SEARCH_BEFORE, t + SEARCH_AFTER, false, 'search')) searchedAt = Date.now();
    if (S.query) find();
  }
  olderFrom ??= t - SEARCH_BEFORE;
  // Stops when you leave the search, and goes on from there the next time.
  for (let failed = 0; S.query && olderFrom > OLDEST && emptySteps < EMPTY_STEPS;) {
    const to = olderFrom;
    const from = Math.max(OLDEST, to - OLDER_STEP);
    S.searchYear = dateOf(from).getUTCFullYear();
    bump();
    try {
      // An edit came in between: once more.
      if (!await load(from, to, false, 'older')) { await wait(1500); continue; }
      // Some calendars didn't answer: try them again, then go on without them and say so.
      if (lastErrors && ++failed <= 2) { await wait(2000 * failed); continue; }
      if (lastErrors) S.searchGap = true;
      failed = 0;
      olderFrom = from;
      emptySteps = lastCount ? 0 : emptySteps + 1;
      if (S.query) find();
    } catch {
      if (++failed > 2) { S.searchGap = true; break; }
      await wait(2000 * failed);
    }
  }
  S.searching = false;
  S.searchYear = null;
  bump();
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Everything older was read under other settings: read it again. */
function forgetOlder(): void { olderFrom = null; emptySteps = 0; searchedAt = -Infinity; }

export async function start(): Promise<void> {
  const [prefs, travel, drafts, history] = await Promise.all([
    api.calendarPrefs().catch(() => null), api.travel().catch(() => null), api.calendarDrafts().catch(() => null), api.calendarHistory().catch(() => null),
  ]);
  if (prefs) S.prefs = { ...S.prefs, ...prefs };
  S.travel = travel ?? S.travel;
  for (const d of drafts?.drafts ?? []) {
    if (!S.events.has(d.id)) S.events.set(d.id, { ...BLANK, cal: defaultCalendar(), ...(d.draft as Partial<Ev>), uid: d.id, id: null, draft: true, gone: false });
  }
  if (history) S.history = [...S.history.filter((h) => h.session === SESSION), ...history.entries.filter((h) => h.session !== SESSION)];
  bump();
}

export function savePrefs(p: T.CalPrefs): void {
  const before = S.prefs;
  S.prefs = { ...S.prefs, ...p };
  bump();
  api.patchCalendarPrefs(p).then(() => { if (p.hidden_calendars || p.shown_calendars) { forgetOlder(); void refresh(); if (S.query) void loadForSearch(); } }, (e: unknown) => {
    S.prefs = before;
    S.problem = `Couldn’t save the setting: ${errorText(e)}`;
    bump();
  });
}
export function showCalendar(id: string, on: boolean): void {
  const without = (l: string[] | undefined) => (l ?? []).filter((x) => x !== id);
  savePrefs({ hidden_calendars: on ? without(S.prefs.hidden_calendars) : [...without(S.prefs.hidden_calendars), id], shown_calendars: on ? [...without(S.prefs.shown_calendars), id] : without(S.prefs.shown_calendars) });
  S.calendars = S.calendars.map((c) => (c.id === id ? { ...c, shown: on } : c));
  if (!on) for (const e of all()) if (e.cal === id && !e.draft) { S.events.delete(e.uid); S.sel.delete(e.uid); }
  bump();
}

// ---- Sending ----------------------------------------------------------------------------

interface Job { entry: string; kind: 'edit' | 'other'; patches?: Map<string, { before: Ev; after: Ev; keys: Set<keyof Ev> }>; run: () => Promise<void> }
const queue: Job[] = [];
let running: Job | null = null;
export const unsaved = () => queue.length > 0 || running !== null;

function send(job: Job): void {
  version++;
  // Pressing Ctrl+↓ ten times is one request: a waiting edit of the same entry takes the newer values.
  const last = queue[queue.length - 1];
  if (last && job.patches && last.patches && last.entry === job.entry) {
    for (const [uid, p] of job.patches) {
      const old = last.patches.get(uid);
      last.patches.set(uid, old ? { before: old.before, after: p.after, keys: new Set([...old.keys, ...p.keys]) } : p);
    }
    return;
  }
  queue.push(job);
  if (!running) void drain();
}
async function drain(): Promise<void> {
  while ((running = queue.shift() ?? null)) {
    bump();
    try { await running.run(); } catch (e) { S.problem = errorText(e); }
  }
  bump();
  refreshLater();
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', (e) => {
    keepaliveDuring(() => { if (!S.live?.drag) save(); flushDrafts(); });
    if (unsaved()) e.preventDefault();
  });
}

const TIME_KEYS: ReadonlyArray<keyof Ev> = ['day', 'start', 'len', 'allday', 'days'];
const TRAVEL_KEYS: ReadonlyArray<keyof Ev> = ['mode', 'buffer', 'quiet'];

function wire(e: Ev, keys: Iterable<keyof Ev>): T.CalFields {
  const f: T.CalFields = {};
  for (const k of keys) {
    if (k === 'title') f.title = e.title;
    else if (k === 'place') f.place = e.place;
    else if (k === 'note') f.note = e.note;
    else if (k === 'color') f.color = e.color || null;
    else if (k === 'rem') f.reminders = remToWire(e.rem);
    else if (k === 'busy') f.busy = e.busy;
    else if (k === 'answer' && e.answer) f.answer = e.answer;
    else if (TIME_KEYS.includes(k)) f.time = wireTime(e);
  }
  return f;
}

const EDIT_ERROR: Record<T.CalEditError, string> = {
  changed: 'it was changed in Google Calendar meanwhile', gone: 'it’s no longer in Google Calendar', series_days: 'this kind of series can’t move to another day here',
  unsupported: 'Google doesn’t allow that change', refused: 'Google refused', try_again: 'Google didn’t answer. Try again',
};

/** Travel keys events had before they were renamed or moved to another calendar. */
const formerKeys = new Map<string, string>();
const retireKey = (e: Ev) => { if (e.key) formerKeys.set(e.key, e.uid); };
export function formerly(key: string): Ev | undefined {
  const e = S.events.get(formerKeys.get(key) ?? '');
  return e?.gone ? undefined : e;
}

function applyServer(e: Ev, w: T.CalEvent | null): void {
  if (!w) return;
  if (w.key && w.key !== e.key) retireKey(e);
  Object.assign(e, { id: w.id, cal: w.cal, etag: w.etag, link: w.link, ...(w.key ? { key: w.key } : {}) });
}
function putEntry(entry: T.CalEntry | null): void {
  if (!entry) return;
  const h = S.history.find((x) => x.id === entry.id);
  if (h) Object.assign(h, { ...entry, at: h.at });
}
/** Drops events from an entry of this session, e.g. ones Google refused. */
function dropLocal(entryId: string, uids: Set<string>): void {
  const h = S.history.find((x) => x.id === entryId);
  if (!h?.local) return;
  h.local = h.local.filter((l) => !uids.has(l.uid));
  if (!h.local.length) S.history = S.history.filter((x) => x !== h);
}

interface Item { uid: string; op: () => T.CalOp | null; undo: () => void; done?: (id: string, w: T.CalEvent | null) => void }

/** Sends one entry's edits, 12 at a time; what fails is put back. */
async function sendItems(entryId: string, items: Item[], notify: boolean): Promise<void> {
  const failed = new Map<string, T.CalEditError>();
  let broke: unknown = null;
  const list = items.map((i) => ({ i, op: i.op() })).filter((x): x is { i: Item; op: T.CalOp } => x.op !== null);
  for (let n = 0; n < list.length; n += 12) {
    const part = list.slice(n, n + 12);
    if (broke) { for (const { i } of part) failed.set(i.uid, 'try_again'); continue; }
    const label = S.history.find((h) => h.id === entryId)?.label ?? 'Edited';
    try {
      const r = await api.calendarEdit({ entry: entryId, session: SESSION, label, notify, ops: part.map((x) => x.op) });
      r.results.forEach((x, k) => {
        const { i } = part[k]!;
        if (x.ok) i.done?.(x.id, x.event);
        else failed.set(i.uid, x.code);
      });
      putEntry(r.entry);
    } catch (e) {
      broke = e;
      for (const { i } of part) failed.set(i.uid, 'try_again');
    }
  }
  if (!failed.size) return;
  for (const { i } of list) if (failed.has(i.uid)) i.undo();
  dropLocal(entryId, new Set(failed.keys()));
  const why = broke ? errorText(broke) : EDIT_ERROR[[...failed.values()][0]!];
  S.problem = `${failed.size === 1 ? `“${S.events.get([...failed.keys()][0]!)?.title || 'The event'}” wasn’t changed` : `${failed.size} events weren’t changed`}: ${why}${/[.!]$/.test(why) ? '' : '.'}`;
  S.message = '';
}

function sendPatches(entryId: string, list: Array<{ uid: string; before: Ev; after: Ev; keys: Set<keyof Ev> }>, notify: boolean): void {
  const job: Job = {
    entry: entryId, kind: 'edit', patches: new Map(list.map((x) => [x.uid, x])),
    run: () => sendItems(entryId, [...job.patches!].flatMap(([uid, p]): Item[] => {
      const e = S.events.get(uid);
      if (!e) return [];
      const undo = () => { for (const k of p.keys) if (e[k] === p.after[k]) (e as unknown as Record<string, unknown>)[k] = p.before[k]; };
      const keys = [...p.keys].filter((k) => k !== 'cal' && k !== 'gone' && !TRAVEL_KEYS.includes(k));
      const at = msOf(p.after.day, p.after.start);
      const out: Item[] = [];
      if (keys.length) {
        out.push({
          uid, undo, done: (_id, w) => applyServer(e, w ? { ...w, cal: e.cal } : w),
          op: () => (e.id ? { op: 'patch', cal: p.before.cal, id: e.id, at, ...(e.etag ? { etag: e.etag } : {}), set: wire(p.after, keys), before: wire(p.before, keys) } : null),
        });
      }
      if (p.keys.has('cal')) out.push({ uid, undo, done: (_id, w) => applyServer(e, w), op: () => (e.id ? { op: 'move', cal: p.before.cal, id: e.id, at, to: p.after.cal } : null) });
      if (p.keys.has('gone') && p.after.gone) {
        out.push({ uid, undo: () => { e.gone = false; }, op: () => (e.id ? { op: 'delete', cal: e.cal, id: e.id, at } : null) });
      }
      return out;
    }), notify),
  };
  send(job);
}

/** The same edit for whole series: one request each, moved by what the picked week moved. */
function sendSeries(entryId: string, list: Array<{ uid: string; before: Ev; after: Ev; keys: Set<keyof Ev> }>, lead: Set<string>, notify: boolean): void {
  const groups = new Map<string, typeof list>();
  for (const x of list) groups.set(x.before.series!, [...(groups.get(x.before.series!) ?? []), x]);
  send({
    entry: entryId, kind: 'other',
    run: () => sendItems(entryId, [...groups].map(([series, xs]): Item => {
      const { before, after, keys } = xs.find((x) => lead.has(x.uid)) ?? xs[0]!;
      const undo = () => { for (const x of xs) { const e = S.events.get(x.uid); if (e) for (const k of x.keys) (e as unknown as Record<string, unknown>)[k] = x.before[k]; } };
      const at = msOf(before.day, before.start);
      const { days, minutes } = { days: after.day - before.day, minutes: after.allday ? 0 : after.start - before.start };
      const done = () => {
        if (days || minutes) refreshIn(300); // weeks with a time of their own didn't move
        const h = S.history.find((x) => x.id === entryId);
        for (const e of all()) {
          if (e.series !== series) continue;
          e.etag = null; // every week has a new version now
          if (!e.id || keys.has('cal') || (!days && !minutes)) continue;
          const to = movedId(e.id, days, minutes);
          if (h) (h.ids ??= new Map()).set(e.uid, [h.ids.get(e.uid)?.[0] ?? e.id, to]);
          retireKey(e);
          Object.assign(e, { id: to, key: null });
        }
      };
      return {
        uid: before.uid, undo, done,
        op: () => {
          if (keys.has('gone')) return { op: 'delete', cal: before.cal, id: series, at };
          if (keys.has('cal')) return { op: 'move', cal: before.cal, id: series, at, to: after.cal };
          const timed = [...keys].some((k) => TIME_KEYS.includes(k));
          return {
            op: 'series', cal: before.cal, id: series, at, set: wire(after, [...keys].filter((k) => !TIME_KEYS.includes(k))),
            ...(timed ? { shift: { days: after.day - before.day, minutes: after.start - before.start, length_minutes: after.allday ? (after.days - before.days) * 1440 : after.len - before.len } } : {}),
          };
        },
      };
    }), notify),
  });
}

function sendTravel(e: Ev, keys: Set<keyof Ev>, before: Ev): void {
  const span = wireTime(e);
  const [start_ms, end_ms] = 'start_ms' in span ? [span.start_ms, span.end_ms] : [msOf(e.day, 0), msOf(e.day + e.days, 0)];
  send({
    entry: '', kind: 'other',
    run: async () => {
      if (!e.key) return;
      try {
        await api.calendarTravel(e.key, { start_ms, end_ms, ...(keys.has('mode') ? { mode: e.mode } : {}), ...(keys.has('buffer') ? { buffer: e.buffer } : {}), ...(keys.has('quiet') ? { quiet: e.quiet } : {}) });
      } catch (err) {
        for (const k of keys) (e as unknown as Record<string, unknown>)[k] = before[k];
        S.problem = `Couldn’t save that: ${errorText(err)}`;
      }
    },
  });
}

// ---- Drafts -----------------------------------------------------------------------------

const draftTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void }>();
/** Sends unfinished events that are still waiting, e.g. when the page closes. */
function flushDrafts(): void {
  for (const { timer, run } of [...draftTimers.values()]) { clearTimeout(timer); run(); }
}
const DRAFT_KEYS = ['cal', 'title', 'place', 'note', 'day', 'start', 'len', 'allday', 'days', 'color', 'rem', 'busy', 'kind', 'nd', 'nt', 'nu', 'gt', 'gl', 'pe', 'by', 'from', 'to'] as const;
function saveDraft(e: Ev): void {
  clearTimeout(draftTimers.get(e.uid)?.timer);
  const run = () => {
    draftTimers.delete(e.uid);
    if (!e.draft) return;
    (e.gone ? api.deleteCalendarDraft(e.uid) : api.putCalendarDraft(e.uid, Object.fromEntries(DRAFT_KEYS.map((k) => [k, e[k]])))).catch((err: unknown) => {
      S.problem = `Couldn’t keep the unfinished event: ${errorText(err)}`;
      bump();
    });
  };
  draftTimers.set(e.uid, { timer: setTimeout(run, 500), run });
}

/** Everything's there: it goes to Google Calendar. */
function finish(e: Ev): void {
  const entry: Entry = {
    id: newId('h'), session: SESSION, at: Date.now(), label: e.kind === 'trip' ? 'Created a trip' : e.kind === 'away' ? 'Created time away' : e.kind === 'invite' ? 'Created an invite' : 'Created an event',
    undone: false, count: 1, skipped: 0, events: [], local: [{ uid: e.uid, a: { gone: true }, b: { gone: false } }],
  };
  Object.assign(e, { draft: false, nd: false, nt: false, nu: false, gt: false, gl: 0, sent: e.kind === 'invite' });
  // Its steps as a draft are one thing now.
  S.history = [entry, ...S.history.filter((h) => !(h.here && h.local?.every((l) => l.uid === e.uid)))];
  S.message = entry.label;
  sendCreate(entry.id, [e], e.uid);
}

function sendCreate(entryId: string, es: Ev[], draft?: string): void {
  send({
    entry: entryId, kind: 'other',
    run: () => sendItems(entryId, es.map((e): Item => ({
      uid: e.uid,
      op: () => ({
        op: 'create', cal: e.cal, key: e.uid, at: msOf(e.day, e.start), ...(draft ? { draft } : {}), ...(e.kind === 'invite' ? { invite: true } : {}),
        set: wire(e, ['title', 'day', 'busy', ...(e.place ? ['place'] as const : []), ...(e.note ? ['note'] as const : []), ...(e.color ? ['color'] as const : []), ...(e.rem !== null ? ['rem'] as const : [])]),
      }),
      undo: () => {
        if (draft) { Object.assign(e, { draft: true, sent: false }); saveDraft(e); } else e.gone = true;
      },
      done: (_id, w) => {
        applyServer(e, w);
        if (e.sent) for (const ms of [6000, 15_000, 30_000, 60_000]) setTimeout(() => { if (e.sent && S.events.get(e.uid) === e) refreshIfIdle(); }, ms);
      },
    })), false),
  });
}

// ---- Edits ------------------------------------------------------------------------------

interface Opts {
  key?: string;
  /** Minutes and days moved, added up while you repeat it. */
  move?: [number, number];
  name?: (m: number, d: number) => string;
  quiet?: boolean;
  del?: boolean;
  /** How many different values this replaces. */
  different?: number;
  /** false: never for the whole series. */
  series?: false;
}

const assign = (e: Ev, p: Partial<Ev>) => Object.assign(e, p);

/** What an edit was made with: the selection may change while a question is open. */
interface With { series: boolean; mail: boolean; selNo: number; sel: Set<string> }
/** Edits made while a question is open (typing, then a click elsewhere): they wait for the answer. */
const waitingEdits: Array<() => void> = [];

export function commit(label: string, es: Ev[], fn: (e: Ev) => Partial<Ev>, opt: Opts = {}): void {
  const w: With = { series: S.scope === 'series' && opt.series !== false, mail: S.mail, selNo: S.selNo, sel: new Set(S.sel) };
  if (S.ask) waitingEdits.push(() => apply(label, es, fn, opt, w));
  else apply(label, es, fn, opt, w);
}

function apply(label: string, given: Ev[], fn: (e: Ev) => Partial<Ev>, opt: Opts, { series, mail, selNo, sel }: With): void {
  // A refresh replaces the objects: work on the current ones.
  const es = given.map((e) => S.events.get(e.uid)).filter((e): e is Ev => !!e && (!e.gone || !!opt.del));
  const changes: Local[] = [];
  let skipped = 0;
  let oneWeek = false;
  for (const e of es) {
    const n = fn(e);
    const a: Partial<Ev> = {};
    const b: Partial<Ev> = {};
    let refused = false;
    for (const k of Object.keys(n) as Array<keyof Ev>) {
      if (n[k] === e[k]) continue;
      if (!can(e, k)) refused = true;
      else if (k === 'cal' && e.series && !series) { refused = true; oneWeek = true; } else { (a as Record<string, unknown>)[k] = e[k]; (b as Record<string, unknown>)[k] = n[k]; }
    }
    if (refused) skipped++;
    if (Object.keys(b).length) changes.push({ uid: e.uid, a, b });
  }
  S.problem = '';
  if (!changes.length) {
    S.message = oneWeek ? 'Nothing changed: one week of a series can’t change calendar. Pick “Whole series”.' : skipped ? 'Nothing changed: only the organiser can change that' : '';
    bump();
    return;
  }

  const go = () => {
    // One may have left Google Calendar while the question was open.
    changes.splice(0, changes.length, ...changes.filter((c) => S.events.has(c.uid)));
    if (!changes.length) { S.message = 'Nothing changed: it’s no longer in Google Calendar'; bump(); return; }
    const lead = new Set(es.filter((e) => sel.has(e.uid)).map((e) => e.uid));
    const before = new Map(changes.map((c) => [c.uid, { ...S.events.get(c.uid)! }]));
    for (const c of changes) assign(S.events.get(c.uid)!, c.b);
    const keys = opt.key ?? [...new Set(changes.flatMap((c) => Object.keys(c.b)))].sort().join();
    // Drafts and travel choices never reach the calendar's history on the server.
    const here = changes.every((c) => S.events.get(c.uid)!.draft || Object.keys(c.b).every((k) => TRAVEL_KEYS.includes(k as keyof Ev)));
    const last = S.history[0];
    let entry: Entry;
    if (last && last.session === SESSION && last.local && !last.undone && last.sel === selNo && last.key === keys && !!last.here === here && !changes.some((c) => c.b.gone)) {
      entry = last;
      for (const c of changes) {
        const o = entry.local!.find((x) => x.uid === c.uid);
        if (o) { o.a = { ...c.a, ...o.a }; o.b = { ...o.b, ...c.b }; } else entry.local!.push(c);
      }
      entry.local = entry.local!.filter((l) => (Object.keys(l.b) as Array<keyof Ev>).some((k) => l.a[k] !== l.b[k]));
      if (opt.move && opt.name) { entry.move = [(entry.move?.[0] ?? 0) + opt.move[0], (entry.move?.[1] ?? 0) + opt.move[1]]; label = opt.name(...entry.move); }
      Object.assign(entry, { label, at: Date.now(), count: entry.local.length });
      if (!entry.local.length) { S.history = S.history.filter((h) => h !== entry); label = 'No change'; }
    } else {
      entry = { id: newId('h'), session: SESSION, at: Date.now(), label, undone: false, count: changes.length, skipped: 0, events: [], local: changes, key: keys, sel: selNo, ...(here ? { here } : {}), ...(opt.move ? { move: opt.move } : {}) };
      S.history = [entry, ...S.history];
    }
    S.pulse = new Set(changes.map((c) => c.uid));
    setTimeout(() => { S.pulse = new Set(); }, 700);
    if (opt.move && !opt.quiet) {
      const moving = S.events.get(S.anchor ?? '');
      const from = entry.local!.find((l) => l.uid === moving?.uid)?.a.day;
      flash(label.replace('Moved ', ''), moving && from !== undefined ? newDay(from, moving.day) : '');
    }
    S.message = `${label}${changes.length > 1 ? ` · ${plural(changes.length, 'event')}` : ''}${skipped ? ` · ${skipped} ${oneWeek ? 'unchanged' : 'not yours, unchanged'}` : ''}`;
    dispatch(entry.id, changes, before, series, lead, mail);
    bump();
  };

  const n = changes.length;
  const w: Array<[Warning, string, string]> = [];
  if (series && changes.some((c) => S.events.get(c.uid)!.series)) w.push(['series', 'Change the whole series?', 'This changes every week of it, past ones too. Weeks you changed on their own keep that.']);
  if (opt.del && n >= 5 && !series) w.push(['del', `Delete ${n} events?`, 'You can bring them back from History for 7 days.']);
  const guests = es.reduce((k, e) => k + (e.locked ? 0 : e.guests), 0);
  if (mail && guests) w.push(['mail', 'Email the guests?', `${plural(guests, 'guest')} would get an email about this change.`]);
  if ((opt.different ?? 0) > 1) w.push(['mix', 'Replace different values?', `The selected events have ${opt.different} different values. All of them become the same.`]);
  const step = (): void => {
    const x = w.shift();
    if (!x) return go();
    if (S.prefs.no_warning?.includes(x[0]) || S.quietNow.has(x[0])) return step();
    S.ask = { kind: x[0], title: x[1], text: x[2], go: step };
    bump();
  };
  step();
}

/** Sends what changed to wherever each event lives, and finishes drafts that are complete now. */
function dispatch(entryId: string, changes: Local[], before: Map<string, Ev>, series = false, lead = new Set<string>(), mail = false): void {
  version++;
  const single: Array<{ uid: string; before: Ev; after: Ev; keys: Set<keyof Ev> }> = [];
  const whole: typeof single = [];
  for (const c of changes) {
    const e = S.events.get(c.uid);
    if (!e) continue;
    const old = before.get(c.uid)!;
    if (e.draft) { if (e.gone || missing(e).length) saveDraft(e); else finish(e); continue; }
    const keys = new Set(Object.keys(c.b) as Array<keyof Ev>);
    const travel = new Set([...keys].filter((k) => TRAVEL_KEYS.includes(k)));
    if (travel.size) sendTravel(e, travel, old);
    for (const k of travel) keys.delete(k);
    if (keys.size) (series && e.series ? whole : single).push({ uid: e.uid, before: old, after: { ...e }, keys });
  }
  if (single.length) sendPatches(entryId, single, mail);
  if (whole.length) sendSeries(entryId, whole, lead, mail);
}

/** The label's second line while something moves: its day, once that's another one. Times are on the event itself. */
export const newDay = (from: number, to: number) => (from === to ? '' : dayText(to));
export function flash(text: string, day = ''): void {
  const f = { at: Date.now(), text, day };
  S.flash = f;
  setTimeout(() => { if (S.flash === f) { S.flash = null; bump(); } }, 1150);
}

export function answerAsk(how: 'go' | 'no' | 'this' | 'all'): void {
  const a = S.ask;
  if (!a) return;
  S.ask = null;
  if (how === 'no') { S.message = 'Nothing changed'; bump(); nextWaiting(); return; }
  if (how === 'this') S.quietNow.add(a.kind);
  if (how === 'all') for (const k of Object.keys(WARNINGS) as Warning[]) S.quietNow.add(k);
  a.go();
  nextWaiting();
}
function nextWaiting(): void {
  while (!S.ask && waitingEdits.length) waitingEdits.shift()!();
}

// ---- Undo -------------------------------------------------------------------------------

export function flip(h: Entry): void {
  const undoing = !h.undone;
  let skipped = 0;
  S.problem = '';
  S.flash = null;
  const mine: Local[] = [];
  const before = new Map<string, Ev>();
  for (const l of undoing ? [...(h.local ?? [])].reverse() : h.local ?? []) {
    const e = S.events.get(l.uid);
    if (!e) { skipped++; continue; }
    before.set(l.uid, { ...e });
    const [from, to] = undoing ? [l.b, l.a] : [l.a, l.b];
    const p: Partial<Ev> = {};
    for (const k of Object.keys(to) as Array<keyof Ev>) {
      if (e[k] === from[k]) (p as Record<string, unknown>)[k] = to[k];
      else if (e[k] !== to[k]) skipped++;
    }
    assign(e, p);
    mine.push({ uid: l.uid, a: {}, b: p });
  }
  h.undone = undoing;
  S.pulse = new Set(mine.map((l) => l.uid));
  S.message = `${undoing ? 'Undone' : 'Redone'} · ${h.label}${skipped && !h.ids ? ` · ${skipped} skipped, changed since` : ''}`;
  if (h.here) {
    for (const l of mine) {
      const e = S.events.get(l.uid)!;
      if (e.draft) saveDraft(e);
      else sendTravel(e, new Set(Object.keys(l.b) as Array<keyof Ev>), before.get(l.uid)!);
    }
  } else {
    send({
      entry: h.id, kind: 'other',
      run: async () => {
        try {
          for (let left = 1; left > 0;) {
            const r = await api.calendarRevert(h.id, undoing ? 'undo' : 'redo');
            // An event it couldn't reach this time is tried once more only by you.
            if (r.stopped && r.remaining >= left && left > 1) throw new ApiError(502, 'internal_error');
            left = r.remaining;
            putEntry(r.entry);
            if (left === 0 && r.entry.skipped) S.message = `${undoing ? 'Undone' : 'Redone'} · ${h.label} · ${plural(r.entry.skipped, 'event')} left alone, changed since`;
          }
        } catch (e) {
          h.undone = !undoing;
          S.problem = `Couldn’t ${undoing ? 'undo' : 'redo'} everything: ${errorText(e)}`;
        }
        if (h.undone === undoing) for (const [uid, [was, is]] of h.ids ?? []) { const e = S.events.get(uid); if (e) { retireKey(e); Object.assign(e, { id: undoing ? was : is, key: null }); } }
        // They have a new version at Google now: the next edit mustn't take that for someone else's.
        for (const l of h.local ?? []) { const e = S.events.get(l.uid); if (e) e.etag = null; }
        refreshIn(h.local && !h.ids ? 5000 : 200);
      },
    });
  }
  bump();
}
export function undo(): void {
  const h = S.history.find((x) => x.session === SESSION && !x.undone);
  if (h) flip(h);
  else { S.message = 'Nothing left to undo in this session'; bump(); }
}
export function redo(): void {
  // Newest first: the last one undone is the oldest of the undone ones on top.
  const top: Entry[] = [];
  for (const x of S.history) { if (x.session !== SESSION || !x.undone) break; top.push(x); }
  const h = top[top.length - 1];
  if (h) flip(h);
}

// ---- Fields -----------------------------------------------------------------------------

/** A field's value as shown; '' when empty or not known yet. */
export function valueOf(e: Ev, f: Field): string {
  switch (f) {
    case 'from': return (e.draft ? e.from : tripOf(e)?.from) ?? '';
    case 'to': return (e.draft ? e.to : tripOf(e)?.to) ?? '';
    case 'ap': return awayPlace(e);
    case 'day': return e.nd ? '' : dayText(e.day);
    case 'start': return e.nt ? '' : clock(e.start);
    case 'end': return e.len ? clock((e.start + e.len) % 1440) : '';
    case 'eday': return e.len ? dayText(e.day + Math.floor((e.start + e.len) / 1440)) : e.pe ? dayText(e.day + e.pe) : '';
    case 'dend': return e.nu ? '' : dayText(e.day + e.days - 1);
    case 'len': return e.len ? length(e.len) : '';
    case 'note': return plainText(e.note);
    case 'title': case 'place': return e[f];
    default: return '';
  }
}
/** The suggestion greyed in an empty date or time field of a draft. */
export function guessOf(e: Ev, f: Field): string {
  if (!e.draft) return '';
  if (f === 'day') return e.nd ? dayText(e.day) : '';
  if (f === 'start') return e.nt && e.gt ? clock(e.start) : '';
  if (!e.gl || e.len) return '';
  return f === 'end' ? clock((e.start + e.gl) % 1440) : f === 'eday' && !e.pe ? dayText(e.day + Math.floor((e.start + e.gl) / 1440)) : f === 'len' ? length(e.gl) : '';
}
/** ← in a greyed field makes the suggestion yours. */
export function acceptGuess(f: Field): boolean {
  const e = picked()[0];
  if (!e || S.sel.size !== 1 || !guessOf(e, f) || S.live) return false;
  if (f === 'day') commit(`Date: ${dayText(e.day)}`, [e], () => ({ nd: false }));
  else if (f === 'start') commit(`Start: ${clock(e.start)}`, [e], () => ({ nt: false }));
  else commit(`Length: ${length(e.gl)}`, [e], () => ({ len: e.gl }));
  nextMissing(f);
  return true;
}

export interface Summary { different: number; empty: number; counts: Map<string, number>; one: string | null }
export function summary(get: (e: Ev) => string, es = picked()): Summary {
  const counts = new Map<string, number>();
  let empty = 0;
  for (const e of es) { const x = get(e); if (x) counts.set(x, (counts.get(x) ?? 0) + 1); else empty++; }
  return { different: counts.size, empty, counts, one: counts.size === 1 && !empty ? [...counts.keys()][0]! : null };
}

/** What typed text does to an event; null when it can't be read. */
function reader(f: Field, raw: string): ((e: Ev) => Partial<Ev>) | null {
  const s = raw.trim();
  const one = picked()[0];
  switch (f) {
    case 'title':
      if (S.titleMode === 'pre') return raw ? (e) => ({ title: raw + e.title }) : null;
      return s ? () => ({ title: s }) : null;
    case 'place': return () => ({ place: s });
    case 'note': return () => ({ note: raw });
    case 'from': return s ? (e) => withTrip(e, { from: s }) : null;
    case 'to': return s ? (e) => withTrip(e, { to: s }) : null;
    // The address follows the name until you give one of its own: without a place it wouldn't count as away.
    case 'ap': return s ? (e) => ({ title: `Travel: ${s}`, place: e.place && e.place !== awayPlace(e) ? e.place : s }) : null;
    case 'start': { const t = readTime(s); return isNaN(t) ? null : (e) => ({ start: t, ...(e.nt ? { nt: false } : {}) }); }
    case 'end': {
      const t = readTime(s);
      return isNaN(t) ? null : (e) => {
        const next = (t - e.start + 1440) % 1440 || 1440; // earlier than the start: the next day
        if (e.len >= 1440 || e.pe) {
          const days = e.len ? Math.floor((e.start + e.len) / 1440) : e.pe;
          const l = days * 1440 + t - e.start;
          return { len: l > 0 ? l : next, pe: 0 };
        }
        return { len: next };
      };
    }
    case 'len': { const l = readLength(s); return l >= 5 && l <= 20_160 ? () => ({ len: l }) : null; }
    case 'day': {
      if (!one) return null;
      const d = readDay(s, one.day, S.week);
      return isNaN(d) ? null : (e) => ({ day: e.day + d - one.day, ...(e.nd ? { nd: false } : {}) });
    }
    case 'eday': {
      if (!one) return null;
      const n = readDay(s, one.day, S.week) - one.day;
      return n >= 0 ? (e) => {
        if (!e.len) return { pe: n };
        const l = n * 1440 + ((e.start + e.len) % 1440) - e.start;
        return l > 0 ? { len: l } : {};
      } : null;
    }
    case 'dend': {
      if (!one) return null;
      const n = readDay(s, one.day, S.week) - one.day + 1;
      return n > 0 ? (e) => ({ days: n, ...(e.nu ? { nu: false } : {}) }) : null;
    }
    // Nothing changes until you've been to "Replace with".
    case 'fa': return S.find ? () => ({}) : null;
    case 'fb': {
      const [find, replace] = [S.find, S.replace];
      return find ? (e) => ({ title: e.title.split(find).join(replace) }) : null;
    }
  }
}

export function typing(f: Field, raw: string): void {
  const pair = (x?: Field) => x === 'fa' || x === 'fb';
  if (S.live && S.live.field !== f && !(pair(S.live.field) && pair(f))) save();
  if (f === 'fa') S.find = raw;
  if (f === 'fb') S.replace = raw;
  const es = picked();
  const fn = reader(f, raw);
  const list = targets(es);
  const key: keyof Ev = f === 'place' ? 'place' : f === 'note' ? 'note' : 'title';
  S.live = {
    uids: new Set(fn ? list.filter((e) => can(e, key)).map((e) => e.uid) : []), fn: fn ?? (() => ({})), field: f, raw, bad: !fn, targets: list,
    different: summary((e) => valueOf(e, f), es).different,
  };
  bump();
}

/** Keeps what's typed. Text that can't be read is dropped and the old value comes back. */
export function save(): void {
  const d = S.live;
  if (!d) return;
  S.live = null;
  if (d.bad || d.drag || !d.field) { bump(); return; }
  const s = (d.raw ?? '').trim();
  const f = d.field;
  const label = {
    title: S.titleMode === 'pre' ? `Title: “${s}” added` : `Title: ${s}`, place: s ? `Location: ${s}` : 'Location cleared', note: s ? 'Note changed' : 'Note cleared',
    start: `Start: ${s}`, end: `End: ${s}`, len: `Length: ${s}`, day: 'Date changed', eday: 'End date changed', dend: 'End date changed',
    from: `From: ${s}`, to: `To: ${s}`, ap: `Away: ${s}`, fa: 'Words replaced in titles', fb: 'Words replaced in titles',
  }[f];
  commit(label, d.targets ?? [], d.fn, { different: ['title', 'place', 'start', 'len', 'note'].includes(f) && S.titleMode === 'set' ? d.different ?? 0 : 0, ...(f === 'fb' ? { key: newId('w') } : {}) }); // each replacement is undone on its own
  if (f === 'fb') { S.find = S.replace = ''; bump(); }
}
export function cancelTyping(): void { S.live = null; bump(); }

export function focus(f: Field | null): void { S.field = f; wantFocus.value = f; bump(); }
/** On a new event, Enter goes to what's still missing, then stops. */
export function nextMissing(after?: Field): void {
  const e = S.events.get(S.anchor ?? '');
  const f = e && missing(e).map((m) => m.field).find((x) => x && x !== after);
  if (f) focus(f as Field);
  else { S.field = null; (document.activeElement as HTMLElement | null)?.blur?.(); bump(); }
}

// ---- Actions ----------------------------------------------------------------------------

export function setAll<K extends keyof Ev>(k: K, v: Ev[K], label: string): void {
  save();
  commit(label, targets(picked()), () => ({ [k]: v }) as Partial<Ev>, { different: summary((e) => String(e[k] ?? '')).different });
}
export const moveLabel = (m: number, d: number) => `Moved ${[signed(d, (n) => plural(n, 'day')), signed(m, length)].filter(Boolean).join(', ') || 'back'}`;
export const startLabel = (m: number) => `Start ${signed(m, length) || 'back'}`;
export const lengthLabel = (m: number) => `Length ${signed(m, length) || 'back'}`;
/** An event moved by minutes and days; a suggested time counts as yours once you move it. */
export function moved(e: Ev, m: number, d: number): Partial<Ev> {
  if (inStrip(e)) return { day: e.day + d, ...(e.nd ? { nd: false } : {}) };
  const t = e.start + m;
  return { start: ((t % 1440) + 1440) % 1440, day: e.day + d + Math.floor(t / 1440), ...(e.nd ? { nd: false } : {}), ...(e.nt ? { nt: false } : {}) };
}
export function shift(m: number, d: number): void {
  save();
  commit(moveLabel(m, d), targets(picked()), (e) => moved(e, m, d), { key: 'move', move: [m, d], name: moveLabel });
}
export function commitDrag(es: Ev[], m: number, d: number, edge: Edge): void {
  if (edge === 'start') commit(startLabel(m), es, (e) => startMoved(e, m), { key: 'edge', move: [m, 0], name: startLabel, quiet: true });
  else if (edge === 'end') commit(lengthLabel(m), es, (e) => resized(e, m), { key: 'len', move: [m, 0], name: lengthLabel, quiet: true });
  else commit(moveLabel(m, d), es, (e) => moved(e, m, d), { key: 'move', move: [m, d], name: moveLabel, quiet: true });
}
/** Which edge of an event is being dragged; null for all of it. */
export type Edge = 'start' | 'end' | null;
/** Starts sooner or later, with the end staying where it is. */
export function startMoved(e: Ev, m: number): Partial<Ev> {
  const by = m > 0 ? Math.max(0, Math.min(m, shownLen(e) - 15)) : m;
  return by ? { ...moved(e, by, 0), len: shownLen(e) - by } : {};
}
export const resized = (e: Ev, m: number): Partial<Ev> => ({ len: Math.max(15, shownLen(e) + m) });
export const dragTargets = () => targets(picked()).filter(editable);

export function tickDone(): void {
  save();
  const es = picked().filter(editable);
  if (!es.length) return;
  const off = es.every(isDone);
  const one = picked().length === 1;
  commit(off ? 'Title: ✓ removed' : 'Title: ✓ added', es, (e) => ({ title: off ? e.title.slice(2) : isDone(e) ? e.title : `✓ ${e.title}` }), { series: false });
  if (one && !off) step(1, false, 'title');
}
export function remove(): void {
  save();
  const es = picked();
  const l = shown();
  const i = l.findIndex((e) => S.sel.has(e.uid));
  commit('Deleted', targets(es), () => ({ gone: true }), { del: true });
  if (es.length === 1 && !S.ask) {
    const left = shown();
    const n = left[Math.min(i, left.length - 1)];
    S.sel = new Set(n ? [n.uid] : []);
    S.anchor = n?.uid ?? null;
    newSelection();
    bump();
  }
}
export function addCopies(es: Ev[], days: number, label: string): void {
  save();
  const list = es.filter((e) => !e.draft && !e.sent);
  if (!list.length) return;
  const made = list.map((e): Ev => ({
    ...e, uid: newId('c'), id: null, etag: null, key: null, link: null, series: null, answer: null, guests: 0, locked: false, readOnly: false, gone: false, kind: null,
    day: e.day + days, cal: myCalendars().some((c) => c.id === e.cal) ? e.cal : defaultCalendar(), mode: 'auto', buffer: null, quiet: false,
  }));
  for (const e of made) { S.events.set(e.uid, e); S.hits.add(e.uid); }
  const entry: Entry = { id: newId('h'), session: SESSION, at: Date.now(), label, undone: false, count: made.length, skipped: 0, events: [], local: made.map((e) => ({ uid: e.uid, a: { gone: true }, b: { gone: false } })) };
  S.history = [entry, ...S.history];
  sendCreate(entry.id, made);
  S.sel = new Set(made.map((e) => e.uid));
  S.anchor = made[0]!.uid;
  newSelection();
  S.message = `${label} · ${plural(made.length, 'event')}, now selected`;
  bump();
}
export function copy(): void {
  S.clip = { events: picked().filter((e) => !e.draft).map((e) => ({ ...e })), week: S.week };
  S.message = `${plural(S.clip.events.length, 'event')} copied`;
  bump();
}
export const paste = () => { if (S.clip?.events.length) addCopies(S.clip.events, S.query ? 0 : S.week - S.clip.week, 'Pasted'); };

export function setReminder(r: string): void {
  save();
  const es = targets(picked());
  const has = es.every((e) => remindersOf(e).split('|').includes(r));
  commit(`Reminder ${remText(r)} ${has ? 'removed' : 'added'}`, es, (e) => {
    const l = remindersOf(e).split('|').filter((x) => x && x !== r);
    if (!has && l.length < 5) l.push(r);
    const next = joinRem(l);
    // Back to what the calendar does anyway: let the calendar decide.
    return { rem: next === remindersOf({ ...e, rem: null }) ? null : next };
  }, { key: `rem${r}` });
}
export const addReminder = (minutes: number) => { const r = `popup:${minutes}`; if (!picked().every((e) => remindersOf(e).split('|').includes(r))) setReminder(r); };
export function setAnswer(a: 'yes' | 'maybe' | 'no'): void {
  save();
  commit(`Answer: ${{ yes: 'Yes', maybe: 'Maybe', no: 'No' }[a]}`, targets(picked()), (e) => (e.answer !== null ? { answer: a } : {}));
}
export function setTripBy(by: Exclude<T.TripCategory, 'other'>): void {
  save();
  commit(`By ${TRIP_NAME[by].toLowerCase()}`, picked(), (e) => withTrip(e, { by }), { key: 'by' });
  if (S.making) nextMissing();
}
export function setBuffer(n: number | null): void {
  save();
  commit(n === null ? 'Usual time to be early' : n ? `Be early: ${length(n)}` : 'No buffer', picked(), () => ({ buffer: n }), { key: 'buffer', series: false });
}
export function setTravelBlocks(on: boolean): void {
  save();
  commit(on ? 'Travel block on' : 'Travel block off', picked().filter((e) => e.key), () => ({ mode: on ? 'auto' : 'skip' }), { series: false });
}
export function setAllDay(on: boolean): void {
  save();
  const e = picked()[0]!;
  if (e.series && S.scope === 'series') { S.message = 'Nothing changed: all day can only change for one week at a time'; bump(); return; }
  // Without a time it isn't complete: it leaves Google Calendar's shape only once you give one.
  if (e.draft) commit(`All day ${on ? 'on' : 'off'}`, [e], () => (on ? { allday: true, days: 1, nt: false, nu: false } : { allday: false, nt: true, gt: false, len: 0, gl: 0 }), { key: 'allday' });
  else commit(`All day ${on ? 'on' : 'off'}`, targets([e]), () => (on ? { allday: true, days: Math.max(1, endDay(e) - e.day) } : { allday: false, start: 9 * 60, len: 60 }), { key: 'allday' });
}

// ---- Creating ---------------------------------------------------------------------------

type New = Partial<Omit<Ev, 'kind' | 'day'>>;
function create(o: New & { kind: Kind; day: number }): void {
  save();
  const e: Ev = { ...BLANK, uid: newId('d'), cal: defaultCalendar(), draft: true, ...o };
  S.events.set(e.uid, e);
  S.hits.add(e.uid);
  S.sel = new Set([e.uid]);
  S.anchor = e.uid;
  newSelection();
  S.making = e.uid;
  S.showTip = false;
  S.tab = 'props';
  if (!S.query && !inWeek(e)) showWeek(e.day);
  S.problem = '';
  if (!missing(e).length) { finish(e); bump(); return; }
  S.message = '';
  S.history = [{ id: newId('h'), session: SESSION, at: Date.now(), label: `Started ${{ event: 'an event', trip: 'a trip', away: 'time away', invite: 'an invite' }[o.kind]}`, undone: false, count: 1, skipped: 0, events: [], here: true, local: [{ uid: e.uid, a: { gone: true }, b: { gone: false } }] }, ...S.history];
  saveDraft(e);
  nextMissing();
}
export const newEvent = (day: number, start: number, len = 0, o: New = {}) => create({ kind: 'event', day, start, len, ...o });
export const newInvite = (day: number, start: number) => create({ kind: 'invite', day, start });
export function newTrip(o: New & { day: number }): void {
  create({ kind: 'trip', title: `${o.from || '…'} → ${o.to || '…'}`, place: o.from ?? '', ...o });
}
export const newAway = (day: number, days: number, place = '') =>
  create({ kind: 'away', day, days: days || 1, nu: !days, title: `Travel: ${place}`, place, allday: true, busy: false });

export function takeOffer(o: Offer): void {
  if (o.do === 'away') newAway(o.day, o.days, o.place);
  // The way back is drawn at the same time of day, greyed: only what you confirm counts.
  else newTrip({ day: o.day, from: o.from, to: o.to, nd: o.noDate, nt: true, ...(o.like ? { start: o.like.start, gt: true, gl: o.like.len } : {}) });
}
export function quietTip(): void {
  const e = picked()[0];
  if (e) commit('Hint dismissed', [e], () => ({ quiet: true }), { series: false });
}

export function setKind(kind: Kind): void {
  save();
  const e = picked()[0];
  if (!e || e.kind === kind) return;
  const wasPlain = e.kind === 'event' || e.kind === 'invite' || e.kind === null;
  const place = e.kind === 'trip' ? e.from || e.place : e.place;
  const o: Partial<Ev> = { kind, busy: kind !== 'away', by: '', from: '', to: '' };
  if (kind === 'trip') Object.assign(o, { from: place, title: `${place || '…'} → …`, place }, e.allday ? { allday: false, nt: true, gt: false, nu: false, len: 0, gl: 0 } : {});
  else if (kind === 'away') Object.assign(o, { allday: true, nt: false, nu: e.allday ? e.nu : true, title: `Travel: ${place}`, place });
  else if (!wasPlain) Object.assign(o, { title: '' });
  if (e.draft) commit(`Kind: ${KINDS[kind].toLowerCase()}`, [e], () => o, { key: 'kind' });
  else {
    // Already in Google Calendar: it comes out again and starts over as the other kind.
    const from = { ...e };
    commit(`Changed to ${KINDS[kind].toLowerCase()}`, [e], () => ({ gone: true }), { series: false });
    create({ ...from, uid: newId('d'), id: null, etag: null, key: null, answer: null, sent: false, draft: true, gone: false, ...o, kind });
    return;
  }
  nextMissing();
}

// ---- Selection --------------------------------------------------------------------------

function newSelection(): void {
  S.selNo++;
  S.flash = null;
  S.making = null;
  S.scope = 'one';
  S.mail = false;
  if (S.sel.size < 2) S.titleMode = 'set';
  S.find = S.replace = '';
  // Shown from the start or not at all: nothing moves in while you're looking.
  const e = S.sel.size === 1 ? S.events.get([...S.sel][0]!) : undefined;
  S.showTip = !!e && !!tipFor(e, look(nearby(), S.travel?.home_address ?? null, today()));
}
export function pick(uids: Iterable<string>, keepField = false): void {
  save();
  const next = new Set(uids);
  if (next.size !== S.sel.size || [...next].some((u) => !S.sel.has(u))) { S.sel = next; newSelection(); }
  S.tab = 'props';
  if (!keepField) S.field = null;
  else if (S.field) wantFocus.value = S.field;
  bump();
}
export function step(n: number, extend: boolean, field?: Field): void {
  const l = shown().filter((e) => !field || editable(e) || e.uid === S.anchor);
  if (!l.length) return;
  const at = l.findIndex((e) => e.uid === S.anchor && S.sel.has(e.uid));
  const e = l[at < 0 ? (n > 0 ? 0 : l.length - 1) : Math.max(0, Math.min(l.length - 1, at + n))]!;
  S.anchor = e.uid;
  pick(extend ? [...S.sel, e.uid] : [e.uid], true);
  requestAnimationFrame(() => document.querySelector(`[data-uid="${e.uid}"]`)?.scrollIntoView({ block: 'nearest' }));
}
/** The nearest event in time on the next day that has one. */
export function sideways(n: number, extend: boolean): void {
  const c = S.events.get(S.anchor ?? '');
  if (!c || S.query) return step(n, extend);
  const l = shown();
  const [from, to] = daysShown();
  for (let d = c.day + n; d >= from && d < to; d += n) {
    const o = l.filter((e) => e.day === d && !inStrip(e));
    if (!o.length) continue;
    const e = o.reduce((a, b) => (Math.abs(b.start - c.start) < Math.abs(a.start - c.start) ? b : a));
    S.anchor = e.uid;
    pick(extend ? [...S.sel, e.uid] : [e.uid], true);
    return;
  }
}
export function rangeTo(uid: string): string[] {
  const l = shown().map((e) => e.uid);
  const [i, j] = [l.indexOf(S.anchor ?? uid), l.indexOf(uid)];
  return i < 0 ? [uid] : l.slice(Math.min(i, j), Math.max(i, j) + 1);
}
/** The week with this day; the small calendar goes along unless that week is on its page already. */
export function showWeek(day: number, page = true): void {
  S.week = day - weekday(day);
  if (page && (S.month >= S.week + 7 || addMonths(S.month, 1) <= S.week)) S.month = monthOf(day);
}
/** Changes what's in the middle; the picked event, or the days you were looking at, stay in view. */
export function setView(v: 'week' | 'month'): void {
  if (S.view === v) return;
  const e = picked()[0];
  const t = today();
  if (v === 'month') S.month = monthOf(e?.day ?? (t >= S.week && t < S.week + 7 ? t : S.week + 3));
  else if (e) showWeek(e.day);
  else if (S.month >= S.week + 7 || addMonths(S.month, 1) <= S.week) showWeek(monthOf(t) === S.month ? t : S.month);
  S.view = v;
  S.mark = null;
  bump();
  void refresh();
}
/** Week or Month clicked: also the way out of a search. */
export function showView(v: 'week' | 'month'): void { if (S.query) search(''); setView(v); }
/** Turns the page: the small calendar's, and with it the middle in month view. */
export function goMonth(first: number): void {
  S.month = first;
  if (S.view === 'month') { S.query = ''; S.sel = new Set(); newSelection(); void refresh(); }
  bump();
}
export function goToday(): void {
  S.month = monthOf(today());
  if (S.view === 'month') { showWeek(today()); goMonth(S.month); } else goWeek(today() - weekday(today()));
}
/** One page on or back, whichever is shown. */
export const turn = (n: 1 | -1) => { if (S.view === 'month') goMonth(addMonths(S.month, n)); else goWeek(S.week + 7 * n); };
/** Opens a day's week. `page` false: the small calendar stays as it is under the pointer. */
export function goDay(day: number, page = true): void { S.view = 'week'; goWeek(day - weekday(day), page); }
/** The same, and points the day out; a second click stops that. */
export function markDay(day: number, page = true): void {
  const on = S.view === 'month' || S.mark !== day;
  goDay(day, page);
  S.mark = on ? day : null;
  bump();
}
/** The same for a day already in the middle. */
export function toggleMark(day: number): void { S.mark = S.mark === day ? null : day; bump(); }
export const dayRead = (day: number) => (day === today() ? S.todayRead === day : day >= S.read[0] && day < S.read[1]);
export function goWeek(monday: number, page = true): void {
  save();
  S.mark = null;
  showWeek(monday, page);
  S.query = '';
  S.sel = new Set();
  S.field = null;
  newSelection();
  bump();
  void refresh();
}

/** Opens the week around a moment and picks what starts then (links from the Overview, History). */
export async function goTo(ms: number, refs: Array<{ cal: string; id: string }> = []): Promise<void> {
  const d = dayOf(ms);
  goDay(d);
  const find = () => (refs.length ? refs.map((r) => byRef().get(refOf(r.cal, r.id))).filter((e): e is Ev => !!e && !e.gone)
    : all().filter((e) => (e.allday ? e.day === d : msOf(e.day, e.start) === ms)));
  let es = find();
  if (!es.length) { await refresh(); es = find(); }
  if (!es.length) return;
  S.anchor = es[0]!.uid;
  pick(es.map((e) => e.uid));
}
export function selectEntry(h: Entry): void {
  let es = (h.local ?? []).map((l) => S.events.get(l.uid)).filter((e): e is Ev => !!e && !e.gone);
  if (es.length) {
    S.query = '';
    showWeek(es[0]!.day);
    es = es.filter(inWeek); // only what you can see
    S.anchor = es[0]!.uid;
    pick(es.map((e) => e.uid));
    void refresh();
  } else if (h.events.length) void goTo(h.events[0]!.at, h.events);
}

// ---- Search -----------------------------------------------------------------------------

function find(): void {
  // Kept until the query changes, so an event doesn't vanish while you edit what matched.
  S.hits = new Set(all().filter((e) => matches(e, S.query, searchContext())).map((e) => e.uid));
}
export function search(q: string): void {
  save();
  S.query = q.trim() ? q : '';
  if (S.query) { find(); void loadForSearch(); }
  const on = new Set(shown().map((e) => e.uid));
  S.sel = new Set([...S.sel].filter((u) => on.has(u)));
  S.field = null;
  newSelection();
  bump();
}
export function onlyTravel(on: boolean): void {
  S.onlyTravel = on;
  if (on) { if (S.query) search(''); pick([]); } else bump();
}
