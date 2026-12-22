/**
 * The "Coming up" list (GET /travel/upcoming), pure: days, what each event's blocks are in
 * words, which choice is in effect and why. Titles and places are only ever held in memory.
 */
import type * as T from '../../api/types';
import { dayDiff, hhmm, monthDay } from '../../lib/time';
import { reasonText } from '../../wording';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const MODES: Array<{ id: T.OverrideMode; label: string; text: string }> = [
  { id: 'auto', label: 'Auto', text: 'Calendula decides from the event, its notes and the trip rules.' },
  { id: 'one_way', label: 'One way', text: 'No “Return home” block; the next event starts from this one’s place.' },
  { id: 'skip', label: 'Skip', text: 'No travel blocks for this event.' },
];

export const modeLabel = (m: T.OverrideMode) => MODES.find((x) => x.id === m)!.label;

/** The tooltip on the choice: what each one does. */
export const MODES_TIP = MODES.map((m) => `${m.label}: ${m.text}`).join(' ');

export const CATEGORY_NAME: Record<T.TripCategory, string> = { train: 'Train', plane: 'Plane', bus: 'Bus', ferry: 'Ferry', other: 'Trip' };
export const CATEGORY_ICON = { train: 'train-front', plane: 'plane', bus: 'bus', ferry: 'ship', other: 'arrow-right' } as const satisfies Record<T.TripCategory, string>;

/** "Today", "Tomorrow", "Wed, Dec 23" (the day of an event, in this browser's time zone). */
export function dayLabel(ms: number, now: number = Date.now()): string {
  const diff = dayDiff(ms, now);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return `${WEEKDAYS[new Date(ms).getDay()]}, ${monthDay(ms, now)}`;
}

export interface DayGroup { label: string; events: T.UpcomingEvent[] }

/** Events by day, in order (the backend already sorts by start). */
export function groupByDay(events: T.UpcomingEvent[], now: number = Date.now()): DayGroup[] {
  const out: DayGroup[] = [];
  for (const e of events) {
    const label = dayLabel(Date.parse(e.start), now);
    const last = out[out.length - 1];
    if (last && last.label === label) last.events.push(e);
    else out.push({ label, events: [e] });
  }
  return out;
}

/** The choice that applies, and where it comes from: the app, the notes, or Calendula itself. */
export function effective(e: T.UpcomingEvent): { mode: T.OverrideMode; from: 'app' | 'notes' | 'auto' } {
  if (e.override !== 'auto') return { mode: e.override, from: 'app' };
  if (e.decided_by === 'keyword') {
    if (e.reasons.outbound === 'no_travel_keyword') return { mode: 'skip', from: 'notes' };
    return { mode: 'one_way', from: 'notes' };
  }
  return { mode: 'auto', from: 'auto' };
}

export interface Part { kind: 'block' | 'none'; text: string }

/** The emoji that starts a block's title in Google Calendar, per mode (backend mode_emoji). */
export const MODE_EMOJI: Record<T.RouteMode, string> = { transit: '🚋', drive: '🚕', bicycle: '🚲', walk: '🚶' };
const by = (m: T.RouteMode | null | undefined) => (m ? `${MODE_EMOJI[m]} ` : '');

const minutes = (s: T.BlockSpan) => Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60_000);

/** The event's blocks in a line: "Leave 17:52 · Return home 22:30", or why a leg has none. */
export function blockParts(e: T.UpcomingEvent): Part[] {
  const { outbound, buffer, return: back } = e.blocks;
  const r = e.reasons;
  // One reason for both legs (skipped, paused, "no travel"): say it once.
  if (!outbound && !buffer && !back && r.outbound && r.outbound === r.return) return [{ kind: 'none', text: `No blocks: ${lowerFirst(reasonText(r.outbound))}` }];
  const parts: Part[] = [];
  if (outbound) parts.push({ kind: 'block', text: `${by(e.modes?.outbound)}Leave ${hhmm(Date.parse(outbound.start))}` });
  else if (r.outbound) parts.push({ kind: 'none', text: r.outbound === 'round_trip' ? 'No block there: already where it leaves from' : `No block there: ${lowerFirst(reasonText(r.outbound))}` });
  if (buffer) parts.push({ kind: 'block', text: `${minutes(buffer)} min buffer` });
  if (back) parts.push({ kind: 'block', text: `${by(e.modes?.return)}Return home ${hhmm(Date.parse(back.start))}` });
  else if (r.return) parts.push({ kind: 'none', text: returnText(r.return, e.work) });
  return parts;
}

function returnText(code: T.ReasonCode, work?: boolean): string {
  switch (code) {
    case 'chained': return 'Straight on to the next event';
    case 'stay': return work ? 'Staying at work for the next event' : 'Staying there for the next event';
    case 'trip': return 'No return after a trip';
    case 'one_way': return 'One way: no return';
    case 'return_off': return 'No return: going home is off';
    default: return `No return: ${lowerFirst(reasonText(code))}`;
  }
}

/** "08:12–09:58" */
export function timeRange(e: Pick<T.UpcomingEvent, 'start' | 'end'>): string {
  return `${hhmm(Date.parse(e.start))}–${hhmm(Date.parse(e.end))}`;
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/** A trip's title without its leading transport emoji: the row's category icon stands for it. */
export function displayTitle(e: Pick<T.UpcomingEvent, 'title' | 'category'>): string {
  if (!e.category) return e.title;
  const t = e.title.replace(/^[\p{Extended_Pictographic}\u{FE0F}\u{200D}\s]+/u, '');
  return t || e.title;
}
