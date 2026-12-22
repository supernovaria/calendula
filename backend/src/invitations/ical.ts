import { AppError } from '../brain/errors';
import type { Budget } from '../brain/errors';
import type { EventDateTime } from '../google/types';
import { eventLinkOf, type SourceItem } from './items';
import { epochOf, instanceSuffix, isValidTimeZone } from './time';

/**
 * iCal links as a source (PLAN 2.3): a size-capped fetch and a small RFC 5545 reader.
 * Only VEVENTs and the fields a copy needs. RRULE, RDATE and EXDATE are passed through to
 * Google as they are (Google expands them); RECURRENCE-ID entries become changed or
 * cancelled weeks of their series. No dependency: the format subset is small.
 */
export const ICAL_MAX_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

/** https only; webcal:// is the same thing. No credentials, no local hosts. */
export function normalizeIcalUrl(raw: string): string | null {
  let s = raw.trim();
  if (s.length > 2000) return null;
  if (/^webcals?:\/\//i.test(s)) s = s.replace(/^webcals?:\/\//i, 'https://');
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  // Standard port only: no probing of other services on a host.
  if (url.protocol !== 'https:' || url.username || url.password || (url.port !== '' && url.port !== '443')) return null;
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host.includes('.') || /\.(localhost|local|internal)$/.test(host) || /^[\d.]+$/.test(host) || host.includes(':')) return null;
  url.hash = '';
  return url.href;
}

const MAX_REDIRECTS = 3;

/**
 * Redirects are followed by hand, each target checked like the link itself: a link that
 * passed normalizeIcalUrl must not be able to bounce the fetch to a local or http host.
 */
export async function fetchIcal(fetcher: typeof fetch, url: string, budget: Budget, count: () => void): Promise<string> {
  let res: Response;
  let current = url;
  for (let hop = 0; ; hop++) {
    budget.take();
    count();
    try {
      const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
      res = await fetcher(current, { headers: { Accept: 'text/calendar' }, redirect: 'manual', ...(signal ? { signal } : {}) });
    } catch {
      throw new AppError('ical_fetch_failed', true, { http: 0 });
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('Location') : null;
    if (!location) break;
    let next: string | null = null;
    try {
      next = normalizeIcalUrl(new URL(location, current).href);
    } catch {
      next = null;
    }
    if (!next || hop >= MAX_REDIRECTS) throw new AppError('ical_fetch_failed', false, { http: res.status });
    current = next;
  }
  if (!res.ok) throw new AppError('ical_fetch_failed', res.status >= 500 || res.status === 429, { http: res.status });
  const declared = Number(res.headers.get('Content-Length') ?? '0');
  if (declared > ICAL_MAX_BYTES) throw new AppError('ical_too_large', false, { max_bytes: ICAL_MAX_BYTES });
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      // Cut off mid-body (timeout, reset): like a failed fetch, try again later.
      throw new AppError('ical_fetch_failed', true, { http: 0 });
    }
    const { done, value } = chunk;
    if (done) break;
    size += value.byteLength;
    if (size > ICAL_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new AppError('ical_too_large', false, { max_bytes: ICAL_MAX_BYTES });
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Unfolds continuation lines and splits each into name, params and value. */
export function parseLines(text: string): Prop[] {
  const raw = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out: Prop[] = [];
  for (const line of raw) {
    if (!line.trim()) continue;
    // The value starts at the first colon outside a quoted parameter value.
    let inQuote = false;
    let colon = -1;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuote = !inQuote;
      else if (ch === ':' && !inQuote) {
        colon = i;
        break;
      }
    }
    if (colon < 0) continue;
    const head = line.slice(0, colon).split(';');
    const params: Record<string, string> = {};
    for (const p of head.slice(1)) {
      const eq = p.indexOf('=');
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
    }
    out.push({ name: head[0]!.toUpperCase(), params, value: line.slice(colon + 1) });
  }
  return out;
}

export function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** DTSTART/DTEND/RECURRENCE-ID → Google's shape. Floating times use the calendar's zone. */
export function toEventTime(p: Prop, calendarZone: string): EventDateTime | null {
  const v = p.value.trim();
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (date || p.params.VALUE === 'DATE') {
    const m = date ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    return m ? { date: `${m[1]}-${m[2]}-${m[3]}` } : null;
  }
  const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!dt) return null;
  const local = `${dt[1]}-${dt[2]}-${dt[3]}T${dt[4]}:${dt[5]}:${dt[6]}`;
  if (dt[7] === 'Z') return { dateTime: `${local}Z` };
  // Only IANA names reach Google ("W. Europe Standard Time" from Outlook would be refused).
  const tzid = p.params.TZID;
  return { dateTime: local, timeZone: tzid && isValidTimeZone(tzid) ? tzid : calendarZone };
}

/** ISO 8601 duration (P1DT2H30M, PT90M, P1W) in ms. */
export function durationMs(v: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, sign, w, d, h, mi, s] = m;
  const ms = ((+(w ?? 0) * 7 + +(d ?? 0)) * 24 * 3600 + +(h ?? 0) * 3600 + +(mi ?? 0) * 60 + +(s ?? 0)) * 1000;
  return sign === '-' ? -ms : ms;
}

function addMs(t: EventDateTime, ms: number): EventDateTime {
  if (t.date) {
    const d = new Date(`${t.date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Math.max(1, Math.round(ms / 86_400_000)));
    return { date: d.toISOString().slice(0, 10) };
  }
  const zulu = t.dateTime!.endsWith('Z');
  const base = Date.parse(zulu ? t.dateTime! : `${t.dateTime}Z`); // wall-clock arithmetic for zoned times
  const iso = new Date(base + ms).toISOString().slice(0, 19);
  return zulu ? { dateTime: `${iso}Z` } : { dateTime: iso, ...(t.timeZone ? { timeZone: t.timeZone } : {}) };
}

export interface ParsedCalendar {
  name: string | null;
  timeZone: string | null;
  items: SourceItem[];
}

const FIRST_URL = /https?:\/\/[^\s<>"')]+/;

/** http(s) links only: a feed's URL: could be javascript:, data: or anything else. */
function webLink(v: string | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

export function parseIcal(text: string, defaultZone: string): ParsedCalendar {
  const props = parseLines(text);
  if (!props.some((p) => p.name === 'BEGIN' && p.value.toUpperCase() === 'VCALENDAR')) {
    throw new AppError('ical_invalid', false);
  }
  let name: string | null = null;
  let calZone: string | null = null;
  const items: SourceItem[] = [];
  let depth: string[] = [];
  let ev: Prop[] | null = null;

  for (const p of props) {
    if (p.name === 'BEGIN') {
      depth.push(p.value.toUpperCase());
      if (p.value.toUpperCase() === 'VEVENT' && depth.length === 2) ev = [];
      continue;
    }
    if (p.name === 'END') {
      const what = p.value.toUpperCase();
      if (what === 'VEVENT' && ev) {
        const item = toItem(ev, calZone ?? defaultZone);
        if (item) items.push(item);
        ev = null;
      }
      const i = depth.lastIndexOf(what);
      depth = i >= 0 ? depth.slice(0, i) : depth;
      continue;
    }
    if (ev && depth[depth.length - 1] === 'VEVENT') ev.push(p);
    else if (depth.length === 1) {
      if (p.name === 'X-WR-CALNAME') name = unescapeText(p.value).slice(0, 200);
      if (p.name === 'X-WR-TIMEZONE' && isValidTimeZone(p.value.trim())) calZone = p.value.trim();
    }
  }
  return { name, timeZone: calZone, items };
}

function toItem(props: Prop[], zone: string): SourceItem | null {
  const get = (n: string) => props.find((p) => p.name === n);
  const uid = get('UID')?.value.trim();
  const dtstart = get('DTSTART');
  if (!uid || !dtstart) return null;
  const start = toEventTime(dtstart, zone);
  if (!start) return null;
  let end: EventDateTime | null = null;
  const dtend = get('DTEND');
  if (dtend) end = toEventTime(dtend, zone);
  if (!end) {
    const dur = get('DURATION');
    const ms = dur ? durationMs(dur.value) : null;
    end = addMs(start, Math.max(0, ms ?? (start.date ? 86_400_000 : 0)));
  }
  // An end before the start (or of another kind) would be refused by Google: make it the start.
  if (!!end.date !== !!start.date || epochOf(end, zone) < epochOf(start, zone)) end = start.date ? addMs(start, 86_400_000) : start;
  const recurrence = props
    .filter((p) => p.name === 'RRULE' || p.name === 'EXDATE' || p.name === 'RDATE')
    .map((p) => {
      const params = Object.entries(p.params).map(([k, v]) => `;${k}=${v}`).join('');
      return `${p.name}${params}:${p.value.trim()}`;
    });
  const description = get('DESCRIPTION') ? unescapeText(get('DESCRIPTION')!.value) : '';
  const url = webLink(get('URL')?.value.trim()) ?? FIRST_URL.exec(description)?.[0] ?? null;
  const recurrenceId = get('RECURRENCE-ID');
  const sequence = Number(get('SEQUENCE')?.value ?? '0') || 0;
  const base: SourceItem = {
    key: uid,
    cancelled: (get('STATUS')?.value.trim().toUpperCase() ?? '') === 'CANCELLED',
    title: unescapeText(get('SUMMARY')?.value ?? '').slice(0, 500),
    place: unescapeText(get('LOCATION')?.value ?? '').slice(0, 500),
    link: url ? url.slice(0, 1000) : null,
    start, end,
    otherGuests: false,
    ...eventLinkOf(get('LOCATION') ? unescapeText(get('LOCATION')!.value) : '', url, description),
    version: `${sequence}|${get('LAST-MODIFIED')?.value ?? get('DTSTAMP')?.value ?? ''}`,
    ...(get('TRANSP')?.value.trim().toUpperCase() === 'TRANSPARENT' ? { transparency: 'transparent' as const } : {}),
  };
  if (recurrenceId) {
    const original = toEventTime(recurrenceId, zone);
    if (!original) return null;
    const suffix = instanceSuffix(original, zone);
    return { ...base, key: `${uid}@${suffix}`, masterKey: uid, instanceSuffix: suffix, originalStart: original };
  }
  return recurrence.length ? { ...base, recurrence } : base;
}
