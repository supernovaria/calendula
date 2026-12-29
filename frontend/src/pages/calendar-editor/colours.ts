/** Google's event colours by number, as Google Calendar draws them. */
import { contrast } from '../../lib/color';
import { calendarOf } from './store';
import type { Ev } from './model';

export const EVENT_COLOURS: Array<[string, string, string]> = [
  ['11', 'Tomato', '#d50000'], ['4', 'Flamingo', '#e67c73'], ['6', 'Tangerine', '#f4511e'], ['5', 'Banana', '#f6bf26'], ['2', 'Sage', '#33b679'],
  ['10', 'Basil', '#0b8043'], ['7', 'Peacock', '#039be5'], ['9', 'Blueberry', '#3f51b5'], ['1', 'Lavender', '#7986cb'], ['3', 'Grape', '#8e24aa'], ['8', 'Graphite', '#616161'],
];
export const colourName = (id: string) => EVENT_COLOURS.find((c) => c[0] === id)?.[1] ?? 'Calendar colour';
export const calendarColour = (cal: string) => calendarOf(cal)?.color ?? '#5f6b7a';
export const colourOf = (e: Ev) => EVENT_COLOURS.find((c) => c[0] === e.color)?.[2] ?? calendarColour(e.cal);

const inks = new Map<string, string>();
/** White on most colours, near-black on light ones (Banana, pale calendars). */
export function inkOn(bg: string): string {
  let ink = inks.get(bg);
  if (!ink) {
    try { ink = contrast(bg, '#ffffff') >= 2.6 ? '#ffffff' : '#1d1d20'; } catch { ink = '#ffffff'; }
    inks.set(bg, ink);
  }
  return ink;
}
