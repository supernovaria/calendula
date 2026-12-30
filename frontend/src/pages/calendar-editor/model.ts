/**
 * Events as the calendar page handles them, and everything about them that needs no screen:
 * days and times, reading what you type, trips, what an unfinished event still misses, search.
 *
 * Days are whole numbers counted from a Monday (0 = 5 Jan 1970), times are minutes after
 * midnight, both on this device's clock. So moving by a day keeps the time across a clock change.
 */
import type * as T from '../../api/types';

export type Kind = 'event' | 'trip' | 'away' | 'invite';
export const KINDS: Record<Kind, string> = { event: 'Event', trip: 'Trip', away: 'Time away', invite: 'Invite' };

export interface Ev {
  /** Stays the same while the page is open, also when a draft becomes a real event. */
  uid: string;
  cal: string;
  /** Google's ID; null until it's there. */
  id: string | null;
  etag: string | null;
  title: string;
  place: string;
  note: string;
  day: number;
  start: number;
  /** Minutes; 0 = not known yet (drafts). */
  len: number;
  allday: boolean;
  days: number;
  series: string | null;
  /** Google's colour number; '' = the calendar's colour. */
  color: string;
  /** "popup:10|email:1440", '' = none, null = the calendar's own. */
  rem: string | null;
  busy: boolean;
  answer: T.CalAnswer | null;
  guests: number;
  /** Someone else's event: only answer, colour, reminders and busy/free are yours. */
  locked: boolean;
  readOnly: boolean;
  link: string | null;
  // Travel choices
  key: string | null;
  mode: T.OverrideMode;
  buffer: number | null;
  quiet: boolean;
  gone: boolean;
  // Started here and not finished
  draft: boolean;
  kind: Kind | null;
  /** No date, no time, no last day given yet. `day` and `start` then hold where it's shown. */
  nd: boolean;
  nt: boolean;
  nu: boolean;
  /** Suggested, shown greyed: the time in `start`, and this length. */
  gt: boolean;
  gl: number;
  /** End day picked before the end time (days after the start). */
  pe: number;
  by: T.TripCategory | '';
  from: string;
  to: string;
  /** An invite sent, not arrived in your calendar yet. */
  sent: boolean;
}

export const BLANK: Omit<Ev, 'uid' | 'cal'> = {
  id: null, etag: null, title: '', place: '', note: '', day: 0, start: 0, len: 0, allday: false, days: 1, series: null, color: '', rem: null,
  busy: true, answer: null, guests: 0, locked: false, readOnly: false, link: null, key: null, mode: 'auto', buffer: null, quiet: false,
  gone: false, draft: false, kind: null, nd: false, nt: false, nu: false, gt: false, gl: 0, pe: 0, by: '', from: '', to: '', sent: false,
};

// ---- Days and times ---------------------------------------------------------------------

const DAY_MS = 86_400_000;
export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const weekday = (day: number) => ((day % 7) + 7) % 7;
export const weekOf = (day: number) => Math.floor(day / 7);
const fromYmd = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m, d) / DAY_MS) - 4;
/** The day's calendar date, readable with getUTC…. */
export const dateOf = (day: number) => new Date((day + 4) * DAY_MS);
export const dayOf = (ms: number) => { const d = new Date(ms); return fromYmd(d.getFullYear(), d.getMonth(), d.getDate()); };
export const minuteOf = (ms: number) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
export const msOf = (day: number, minute: number) => {
  const d = dateOf(day);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, minute).getTime();
};
/** The first of the day's month, of the month `n` later, and the Monday its page starts with. */
export const monthOf = (day: number) => day - dateOf(day).getUTCDate() + 1;
export const addMonths = (first: number, n: number) => { const d = dateOf(first); return fromYmd(d.getUTCFullYear(), d.getUTCMonth() + n, 1); };
export const pageOf = (first: number) => first - weekday(first);
export const weeksOf = (first: number) => Math.ceil((addMonths(first, 1) - pageOf(first)) / 7);
/** Google Maps, looking for a place. */
export const mapLink = (place: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
const MAPS_MODE: Record<T.TravelMode, number> = { transit: 3, fastest: 3, drive: 0, bicycle: 1, walk: 2 };
/**
 * Google Maps, the way from `from` (empty: Maps asks) to `to`, there by `day` and `minute`. The documented link takes
 * no arrival time, so this is the address Maps itself uses: 6e1 "arrive by", 8j the clock time there read as UTC, 3e how.
 */
export function routeLink(from: string, to: string, mode: T.TravelMode, by: { day: number; minute: number } | null): string {
  const at = by && Math.round(dateOf(by.day).getTime() / 1000) + by.minute * 60;
  const how = `!3e${MAPS_MODE[mode]}`;
  return `https://www.google.com/maps/dir/${encodeURIComponent(from)}/${encodeURIComponent(to)}/data=${at ? `!4m6!4m5!2m3!6e1!7e2!8j${at}${how}` : `!4m2!4m1${how}`}`;
}
export const monthName = (first: number) => dateOf(first).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const isoDay = (day: number) => dateOf(day).toISOString().slice(0, 10);
export const dayFromIso = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS) - 4;

const p2 = (n: number) => String(n).padStart(2, '0');
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "14:05" */
export const clock = (m: number) => `${p2(Math.floor(m / 60) % 24)}:${p2(m % 60)}`;
/** "2 h 30", "45 min" */
export const length = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`);
/** "8 Jan" */
export const shortDate = (day: number) => dateOf(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "Fri 8 Jan", with the year when it isn't this one. */
export const dayText = (day: number) => {
  const y = dateOf(day).getUTCFullYear();
  return `${DAY_NAMES[weekday(day)]} ${shortDate(day)}${y === new Date().getFullYear() ? '' : ` ${y}`}`;
};
export const signed = (n: number, text: (n: number) => string) => (n ? (n > 0 ? '+' : '−') + text(Math.abs(n)) : '');

/** "2h30", "2 h 30 min", "2:30", "1.5 h", "45", "45m" → minutes; NaN when unreadable. A bare number is minutes. */
export function readMinutes(s: string): number {
  const x = s.trim().toLowerCase().replace(',', '.');
  let m = /^(\d+):(\d\d)$/.exec(x);
  if (m) return +m[1]! * 60 + +m[2]!;
  m = /^(\d+(?:\.\d+)?)\s*h(?:ours?)?\s*(?:(\d+)\s*(?:m|min|minutes)?)?$/.exec(x);
  if (m) return Math.round(+m[1]! * 60) + +(m[2] ?? 0);
  m = /^(\d+(?:\.\d+)?)\s*(?:m|min|minutes)?$/.exec(x);
  return m ? Math.round(+m[1]!) : NaN;
}
/** A length: a bare number is hours up to 12, minutes above. */
export function readLength(s: string): number {
  const x = s.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(x) && (+x <= 12 || x.includes('.')) ? Math.round(+x * 60) : readMinutes(s);
}
/** "9", "9:30", "930", "9.30", "9pm" → minutes after midnight. */
export function readTime(s: string): number {
  const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm)?$/.exec(s.trim().toLowerCase());
  if (!m) return NaN;
  let h = +m[1]!;
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  const min = +(m[2] ?? 0);
  return h > 23 || min > 59 ? NaN : h * 60 + min;
}
/**
 * A date as you'd type it: "fri" (in the week that starts on `week`), "+2" (days after `base`),
 * "8", "8 jan", "8.1.", "8/1/2027", "2027-01-08", "today", "tomorrow". NaN when unreadable.
 */
export function readDay(s: string, base: number, week: number, today = dayOf(Date.now())): number {
  const x = s.trim().toLowerCase().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+(?=\d)/, '');
  if (x === 'today') return today;
  if (x === 'tomorrow') return today + 1;
  let m = /^([+\-−])\s*(\d{1,3})\s*(?:d|days?)?$/.exec(x);
  if (m) return base + (m[1] === '+' ? 1 : -1) * +m[2]!;
  const wd = DAY_NAMES.findIndex((n) => x.length >= 2 && (x === n.slice(0, 2).toLowerCase() || x.startsWith(n.toLowerCase())) && /^[a-z]+$/.test(x));
  if (wd >= 0) return week + wd;
  const valid = (y: number, mo: number, d: number) => {
    const day = fromYmd(y, mo, d);
    return mo >= 0 && mo < 12 && dateOf(day).getUTCDate() === d ? day : NaN;
  };
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(x);
  if (m) return valid(+m[1]!, +m[2]! - 1, +m[3]!);
  const ref = dateOf(base);
  /** Without a year: the one that puts it nearest. */
  const nearest = (mo: number, d: number) => [-1, 0, 1].map((k) => valid(ref.getUTCFullYear() + k, mo, d)).filter((n) => !isNaN(n))
    .sort((a, b) => Math.abs(a - base) - Math.abs(b - base))[0] ?? NaN;
  const year = (t: string | undefined) => (t ? (t.length === 2 ? 2000 + +t : +t) : null);
  m = /^(\d{1,2})[./](\d{1,2})[./]?\s*(\d{4}|\d{2})?$/.exec(x);
  if (m) { const y = year(m[3]); return y === null ? nearest(+m[2]! - 1, +m[1]!) : valid(y, +m[2]! - 1, +m[1]!); }
  m = /^(\d{1,2})\.?\s*([a-z]{3,9})\.?\s*(\d{4})?$/.exec(x) ?? null;
  if (m) {
    const mo = MONTHS.indexOf(m[2]!.slice(0, 3));
    const y = year(m[3]);
    return mo < 0 ? NaN : y === null ? nearest(mo, +m[1]!) : valid(y, mo, +m[1]!);
  }
  m = /^(\d{1,2})\.?$/.exec(x);
  return m ? valid(ref.getUTCFullYear(), ref.getUTCMonth(), +m[1]!) : NaN;
}

// ---- Reminders --------------------------------------------------------------------------

export const remText = (r: string) => {
  const [method, n] = r.split(':');
  const m = Number(n);
  const t = m === 0 ? 'At the start' : m % 1440 === 0 ? plural(m / 1440, 'day') : m % 60 === 0 ? plural(m / 60, 'hour') : `${m} min`;
  return method === 'email' ? `${t}, email` : t;
};
export const remMinutes = (r: string) => Number(r.split(':')[1]);
export const joinRem = (l: string[]) => [...new Set(l)].sort((a, b) => remMinutes(a) - remMinutes(b)).join('|');
/** "45 min", "2 h", "3 d", "1 week" → minutes. A bare number is minutes. */
export function readReminder(s: string): number {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(m|h|d|w)?/i.exec(s);
  const n = m ? Math.round(parseFloat(m[1]!.replace(',', '.')) * ({ h: 60, d: 1440, w: 10_080 }[m[2]?.toLowerCase() ?? ''] ?? 1)) : NaN;
  return n >= 0 && n <= 40_320 ? n : NaN;
}

// ---- From and to the API -----------------------------------------------------------------

export const remToWire = (rem: string | null) => (rem === null ? null : rem.split('|').filter(Boolean).map((r) => {
  const [method, n] = r.split(':');
  return { method: method!, minutes: Number(n) };
}));

/** By the clock, like everything on the page: a night train over the clock change still ends when its ticket says. */
function clockLength(from: number, to: number): number {
  const l = (dayOf(to) - dayOf(from)) * 1440 + minuteOf(to) - minuteOf(from);
  return l > 0 ? l : Math.round((to - from) / 60_000);
}

export function fromWire(w: T.CalEvent, uid: string): Ev {
  const time = w.start_ms !== null
    ? { allday: false, day: dayOf(w.start_ms), start: minuteOf(w.start_ms), len: clockLength(w.start_ms, w.end_ms ?? w.start_ms), days: 1 }
    : { allday: true, day: dayFromIso(w.start_date!), start: 0, len: 0, days: Math.max(1, dayFromIso(w.end_date ?? w.start_date!) - dayFromIso(w.start_date!)) };
  return {
    ...BLANK, uid, cal: w.cal, id: w.id, etag: w.etag, title: w.title, place: w.place, note: w.note, ...time, series: w.series, color: w.color ?? '',
    rem: w.reminders === null ? null : joinRem(w.reminders.map((r) => `${r.method}:${r.minutes}`)), busy: w.busy, answer: w.answer, guests: w.guests,
    locked: w.locked, readOnly: w.read_only, link: w.link, key: w.key ?? null, mode: w.travel?.mode ?? 'auto', buffer: w.travel?.buffer ?? null, quiet: w.travel?.quiet ?? false,
  };
}

export function wireTime(e: Pick<Ev, 'allday' | 'day' | 'days' | 'start' | 'len'>): NonNullable<T.CalFields['time']> {
  if (e.allday) return { start_date: isoDay(e.day), end_date: isoDay(e.day + e.days) };
  const start_ms = msOf(e.day, e.start);
  const end_ms = msOf(e.day, e.start + e.len);
  return { start_ms, end_ms: end_ms > start_ms ? end_ms : start_ms + e.len * 60_000 };
}

/**
 * Google names the weeks of a series by when each was due ("abc_20270104T090000Z"). Moving the
 * series renames them: the new name of one, moved by the clock.
 */
export function movedId(id: string, days: number, minutes: number): string {
  const m = /^(.*_)(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(id);
  if (!m) return id;
  const day = `${m[2]}-${m[3]}-${m[4]}`;
  if (!m[5]) return m[1]! + isoDay(dayFromIso(day) + days).replace(/-/g, '');
  const due = Date.parse(`${day}T${m[5]}:${m[6]}:${m[7]}Z`);
  const to = msOf(dayOf(due) + days, minuteOf(due) + minutes);
  return `${m[1]}${new Date(to).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}

// ---- Trips and time away ------------------------------------------------------------------

/** What Calendula writes in front of a trip; it reads more (backend travel/trip.ts). */
export const TRIP_ICON: Record<T.TripCategory, string> = { train: '🚆', plane: '✈️', bus: '🚌', ferry: '⛴️', other: '' };
export const TRIP_NAME: Record<Exclude<T.TripCategory, 'other'>, string> = { train: 'Train', plane: 'Plane', bus: 'Bus', ferry: 'Ferry' };
const EMOJI: Array<[T.TripCategory, string]> = [['train', '🚆🚄🚅🚂🚈🚇🚊🚝🚞🚃🚋'], ['plane', '✈🛫🛬🛩'], ['bus', '🚌🚍🚎🚐'], ['ferry', '⛴🛳🚢⛵']];
const ARROW = /\s*(?:→|->|⇒|⟶|➔)\s*/;

export interface Trip { by: T.TripCategory | ''; from: string; to: string }

export const isDone = (e: Pick<Ev, 'title'>) => e.title.startsWith('✓ ');
export function tripOf(e: Ev): Trip | null {
  if (e.kind === 'trip' && e.draft) return { by: e.by, from: e.from, to: e.to };
  if (e.allday) return null;
  const t = e.title.replace(/^✓ /, '').trim();
  const first = t ? String.fromCodePoint(t.codePointAt(0)!) : '';
  const by = EMOJI.find(([, l]) => [...l].includes(first))?.[0];
  const rest = by ? t.slice(first.length).replace(/^\u{FE0F}?\s*/u, '') : t;
  const m = ARROW.exec(rest);
  if (!m) return by ? { by, from: e.place, to: '' } : null;
  const [from, to] = [rest.slice(0, m.index).trim(), rest.slice(m.index + m[0].length).trim()];
  return by || (from && to) ? { by: by ?? 'other', from, to } : null;
}
export const tripTitle = (t: Trip) => `${t.by && TRIP_ICON[t.by] ? `${TRIP_ICON[t.by]} ` : ''}${t.from || '…'} → ${t.to || '…'}`;
/** Changes one part of a trip; its place is where it leaves from. */
export function withTrip(e: Ev, p: Partial<Trip>): Partial<Ev> {
  const old = tripOf(e) ?? { by: '', from: '', to: '' };
  const t = { ...old, ...p };
  // A full address in the location stays unless the departure changes.
  const place = p.from !== undefined || !e.place ? t.from : e.place;
  return { title: (isDone(e) ? '✓ ' : '') + tripTitle(t), place, ...(e.draft ? { by: t.by, from: t.from, to: t.to } : {}) };
}
const AWAY = /^(?:✓ )?Travel:\s*/i;
export const isAway = (e: Ev) => (e.draft ? e.kind === 'away' : e.allday && AWAY.test(e.title));
export const awayPlace = (e: Ev) => e.title.replace(AWAY, '');

// ---- Unfinished events ----------------------------------------------------------------------

export type Label = 'title' | 'by' | 'from' | 'to' | 'ap' | 'starts' | 'ends' | 'length';
/** What a draft still needs: which labels light up, and the field to go to next. */
export function missing(e: Ev): Array<{ label: Label; field: string | null }> {
  if (!e.draft) return [];
  const m: Array<{ label: Label; field: string | null }> = [];
  if (e.kind === 'trip') {
    if (!e.by) m.push({ label: 'by', field: null });
    if (!e.from) m.push({ label: 'from', field: 'from' });
    if (!e.to) m.push({ label: 'to', field: 'to' });
  } else if (e.kind === 'away') {
    if (!awayPlace(e)) m.push({ label: 'ap', field: 'ap' });
  } else if (!e.title.trim()) m.push({ label: 'title', field: 'title' });
  if (e.nd) m.push({ label: 'starts', field: 'day' });
  if (e.allday) {
    if (e.nu) m.push({ label: 'ends', field: 'dend' });
  } else {
    if (e.nt) m.push({ label: 'starts', field: 'start' });
    if (!e.len) m.push({ label: 'ends', field: 'end' }, { label: 'length', field: 'len' });
  }
  return m;
}
export const nameOf = (e: Ev) => (e.kind === 'away' && e.draft && !awayPlace(e) ? 'Time away'
  : e.kind === 'trip' && e.draft && !e.from && !e.to ? 'New trip' : e.title.trim() || (e.draft ? 'No title yet' : '(no title)'));
/** Shown in the all-day row: all-day events, and drafts nobody knows a time for. */
export const inStrip = (e: Ev) => e.allday || (e.nt && !e.gt);
/** Length as drawn: suggested or half an hour while it isn't known. */
export const shownLen = (e: Ev) => e.len || e.gl || 30;
export const endDay = (e: Ev) => (e.allday ? e.day + e.days : e.day + Math.ceil((e.start + shownLen(e)) / 1440));
export const byTime = (a: Ev, b: Ev) => a.day - b.day || Number(b.allday) - Number(a.allday) || a.start - b.start || (a.uid < b.uid ? -1 : 1);

// ---- What may change ------------------------------------------------------------------------

const YOURS: ReadonlyArray<keyof Ev> = ['color', 'rem', 'busy', 'answer', 'mode', 'buffer', 'quiet'];
export const can = (e: Ev, f: keyof Ev) => !e.sent && (f === 'mode' || f === 'buffer' || f === 'quiet' || (!e.readOnly && (!e.locked || YOURS.includes(f))));
/** Whether the title, time and place are yours to change. */
export const editable = (e: Ev) => !e.sent && !e.readOnly && !e.locked;

/** A description without Google's formatting. */
export function plainText(s: string): string {
  if (!/<[a-z/]|&[a-z#]/i.test(s)) return s;
  return s.replace(/<br\s*\/?>|<\/(?:p|div|li|h\d)>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, '’').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
}

// ---- Search ---------------------------------------------------------------------------------

const ALIAS: Record<string, string> = {
  name: 'title', location: 'place', where: 'place', at: 'place', cal: 'calendar', duration: 'length', len: 'length', notes: 'note', description: 'note',
  reminders: 'reminder', on: 'day', from: 'after', until: 'before',
};
export const OPERATORS: Array<[string, string]> = [
  ['title:', 'picnic, or name:'], ['location:', 'garden, "herb garden" or none'], ['calendar:', 'part of its name'], ['length:', '2, 2h30, 2:30, >2 or <45m'],
  ['day:', 'sun'], ['after:', '2027-03-01'], ['before:', '2027-06-01'], ['is:', 'repeating, trip, away, past, done, unfinished, declined, maybe'],
  ['note:', 'seeds'], ['reminder:', '10 min or none'],
];
const KNOWN = new Set([...Object.keys(ALIAS), ...'title place calendar length note reminder day is after before longer shorter'.split(' ')]);

export interface SearchContext { today: number; calendarName: (id: string) => string; reminders: (e: Ev) => string }

function term(e: Ev, k: string, x: string, c: SearchContext): boolean {
  const has = (s: string) => s.toLowerCase().includes(x);
  switch (ALIAS[k] ?? k) {
    case 'title': return has(e.title);
    case 'place': return x === 'none' ? !e.place : has(e.place);
    case 'length': {
      const op = /^[<>]/.exec(x)?.[0];
      const n = readLength(x.replace(/^[<>]/, ''));
      const l = e.allday ? e.days * 1440 : e.len;
      return op === '>' ? l > n : op === '<' ? l < n : l === n;
    }
    case 'longer': return (e.allday ? e.days * 1440 : e.len) > readLength(x);
    case 'shorter': return (e.allday ? e.days * 1440 : e.len) < readLength(x);
    case 'reminder': { const r = c.reminders(e); return x === 'none' ? !r : r.split('|').some((y) => y && has(remText(y))); }
    case 'calendar': return has(c.calendarName(e.cal));
    case 'note': return x === 'none' ? !e.note : has(e.note);
    case 'day': return x.length >= 2 && DAY_NAMES[weekday(e.day)]!.toLowerCase().startsWith(x.slice(0, 3));
    case 'after': return isoDay(e.day) >= x;
    case 'before': return isoDay(e.day) < x;
    case 'is': switch (x) {
      case 'repeating': return !!e.series;
      case 'done': return isDone(e);
      case 'invited': return e.answer !== null;
      case 'past': return endDay(e) <= c.today;
      case 'upcoming': return endDay(e) > c.today;
      case 'free': return !e.busy;
      case 'trip': return !!tripOf(e);
      case 'away': return isAway(e);
      case 'unfinished': return e.draft;
      case 'declined': return e.answer === 'no';
      case 'maybe': return e.answer === 'maybe';
      case 'unanswered': return e.answer === 'none';
      default: return false;
    }
    default: return has(`${e.title} ${e.place} ${e.note}`);
  }
}

/** Words must all match; `or` between groups; `-` excludes; an unknown `word:` is plain text. */
export function matches(e: Ev, query: string, c: SearchContext): boolean {
  return query
    // "length:2h 30" is one length; an operator still waiting for its word filters nothing.
    .replace(/((?:length|duration|len):[<>]?\d+(?:[.,]\d+)?h)\s+(\d+(?:m|min)?)(?=\s|$)/gi, '$1$2')
    .replace(/(^|\s)-?(\w+):$/, (all, _s, k: string) => (KNOWN.has(k.toLowerCase()) ? '' : all))
    .split(/\s+or\s+/i)
    .some((part) => [...part.matchAll(/(-?)(?:(\w+):)?("[^"]*"?|\S+)/g)].every((m) => {
      const k = m[2]?.toLowerCase();
      const hit = k && !KNOWN.has(k)
        ? term(e, '', m[0].replace(/^-/, '').replace(/"/g, '').toLowerCase(), c)
        : term(e, k ?? '', m[3]!.replace(/"/g, '').toLowerCase(), c);
      return hit !== !!m[1];
    }));
}

// ---- Reading Google again ---------------------------------------------------------------

/** How often an open page reads Google again: while one of its windows has the keyboard, and while it only sits there. */
export const READ_MS = 60_000;
export const RESTING_MS = 5 * 60_000;
/** Asked once a minute, give or take: a read that's nearly due is due. */
export const readIsDue = (age: number, inUse: boolean) => age >= (inUse ? READ_MS : RESTING_MS) - 10_000;

const DAYS_BEFORE = 21;
const DAYS_AFTER = 35;
/**
 * The days to read for what's in the middle (`shown`: first day, day after the last). Usually weeks around it too, so
 * the next page is there when you turn to it. `near`: only what's on screen and a day either side (a travel block can
 * sit just outside), plus today if that's close by, which is listed beside every week.
 */
export function daysToRead([a, b]: [number, number], month: boolean, near: boolean, today: number): [number, number] {
  const wide: [number, number] = [a - (month ? 7 : DAYS_BEFORE), month ? b + 7 : a + DAYS_AFTER];
  if (!near) return wide;
  const close = today >= wide[0] && today < wide[1];
  return [Math.min(a - 1, close ? today : a), Math.max(b + 1, close ? today + 1 : b)];
}
