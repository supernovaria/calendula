/**
 * Trips and pauses: pure helpers (dates are plain YYYY-MM-DD, end inclusive; UI-SPEC 3).
 * Plain dates are read as calendar days, never through a time zone.
 */
import type { Period, PeriodInput, PlainDate } from '../../api/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_ADDRESS = 300;
export const MAX_LABEL = 100;

const pad = (n: number) => String(n).padStart(2, '0');

/** Today as a plain date in the browser's zone. */
export function todayPlain(now: number = Date.now()): PlainDate {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A real calendar day (rejects 2026-02-30). */
export function isPlainDate(s: unknown): s is PlainDate {
  if (typeof s !== 'string') return false;
  const m = DATE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function parts(s: PlainDate): [number, number, number] {
  const m = DATE.exec(s)!;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** "Dec 30", or "Dec 30, 2027" outside the current year (or when `withYear`). */
export function plainDateText(s: PlainDate, today: PlainDate, withYear = false): string {
  if (!isPlainDate(s)) return s;
  const [y, m, d] = parts(s);
  const base = `${MONTHS[m - 1]} ${d}`;
  return withYear || y !== parts(today)[0] ? `${base}, ${y}` : base;
}

/** "Dec 30 – Jan 3", "Dec 30" for one day, times added when set: "Dec 30 14:00 – Jan 3 10:00". */
export function rangeText(p: Pick<Period, 'start_date' | 'end_date' | 'start_time' | 'end_time'>, today: PlainDate): string {
  const years = isPlainDate(p.start_date) && isPlainDate(p.end_date) && parts(p.start_date)[0] !== parts(p.end_date)[0];
  const a = plainDateText(p.start_date, today, years) + (p.start_time ? ` ${p.start_time}` : '');
  const b = plainDateText(p.end_date, today, years) + (p.end_time ? ` ${p.end_time}` : '');
  if (p.start_date === p.end_date) {
    if (p.start_time && p.end_time) return `${a} – ${p.end_time}`;
    if (!p.start_time && !p.end_time) return a;
  }
  return `${a} – ${b}`;
}

export type When = 'past' | 'now' | 'upcoming';

export function whenOf(p: Pick<Period, 'start_date' | 'end_date'>, today: PlainDate): When {
  if (p.end_date < today) return 'past';
  if (p.start_date <= today) return 'now';
  return 'upcoming';
}

/** Current and upcoming first (soonest first); past ones apart, most recent first. */
export function splitPeriods<P extends Pick<Period, 'id' | 'start_date' | 'end_date'>>(list: P[], today: PlainDate): { active: P[]; past: P[] } {
  const active = list.filter((p) => whenOf(p, today) !== 'past')
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.end_date.localeCompare(b.end_date) || a.id.localeCompare(b.id));
  const past = list.filter((p) => whenOf(p, today) === 'past')
    .sort((a, b) => b.end_date.localeCompare(a.end_date) || b.start_date.localeCompare(a.start_date) || a.id.localeCompare(b.id));
  return { active, past };
}

/** The row's name: the label, else the trip's address, else "Pause". */
export function periodName(p: Pick<Period, 'kind' | 'label' | 'address'>): string {
  return p.label || (p.kind === 'trip' ? p.address || 'Time away' : 'Pause');
}

export type PeriodField = 'start_date' | 'end_date' | 'start_time' | 'end_time' | 'address' | 'label' | 'body';

/** Words for a field the backend (or the check below) refused. */
export function periodFieldText(field: string, params: Record<string, string | number> = {}): string {
  switch (field) {
    case 'start_date': return 'Pick the first day.';
    case 'end_date': return 'Pick a last day on or after the first.';
    case 'start_time':
    case 'end_time': return 'Use a time like 09:30, or leave it empty.';
    case 'address': return 'Enter the address you’ll stay at.';
    case 'label': return `At most ${MAX_LABEL} characters.`;
    default: return params.reason === 'too_many' ? 'At most 200 times away and pauses. Delete old ones first.' : 'That isn’t accepted.';
  }
}

/** The draft as the form holds it (empty strings for empty fields). */
export interface PeriodDraft {
  kind: 'trip' | 'pause';
  start_date: string;
  end_date: string;
  start_time: string;
  end_time: string;
  address: string;
  label: string;
}

export function draftOf(p: Period | null, kind: 'trip' | 'pause', today: PlainDate): PeriodDraft {
  if (!p) return { kind, start_date: today, end_date: today, start_time: '', end_time: '', address: '', label: '' };
  return {
    kind: p.kind, start_date: p.start_date, end_date: p.end_date, start_time: p.start_time ?? '', end_time: p.end_time ?? '',
    address: p.address ?? '', label: p.label ?? '',
  };
}

/** Mirrors the backend's checkPeriod (travel/feature.ts), so most mistakes show before saving. */
export function checkDraft(d: PeriodDraft): { input: PeriodInput } | { field: PeriodField } {
  if (!isPlainDate(d.start_date)) return { field: 'start_date' };
  if (!isPlainDate(d.end_date) || d.end_date < d.start_date) return { field: 'end_date' };
  if (d.start_time && !HHMM.test(d.start_time)) return { field: 'start_time' };
  if (d.end_time && !HHMM.test(d.end_time)) return { field: 'end_time' };
  const address = d.address.trim();
  if (d.kind === 'trip' && (!address || address.length > MAX_ADDRESS)) return { field: 'address' };
  const label = d.label.trim();
  if (label.length > MAX_LABEL) return { field: 'label' };
  return {
    input: {
      kind: d.kind, start_date: d.start_date, end_date: d.end_date,
      start_time: d.start_time || null, end_time: d.end_time || null,
      address: d.kind === 'trip' ? address : null, label: label || null,
    },
  };
}
