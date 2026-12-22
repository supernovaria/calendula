import type { CalendarEvent } from './types';

/** "Travel: Paris" all-day events define a temporary home address. Case-insensitive. */
const TRAVEL_PREFIX_RE = /^travel:\s*/i;

export function isTravelMarkerEvent(e: CalendarEvent): boolean {
  return !!(e.summary && TRAVEL_PREFIX_RE.test(e.summary) && e.location && e.start.date && e.end.date);
}

export function travelMarkerLabel(summary: string): string {
  return summary.replace(TRAVEL_PREFIX_RE, '').trim();
}

/** Reads "custom-start: HH:MM" / "custom-end: HH:MM" lines from an event description. */
export function parseCustomTime(description: string | undefined, type: 'start' | 'end'): string | null {
  if (!description) return null;
  const m = description.match(new RegExp(`custom-${type}:\\s*(\\d{1,2}:\\d{2})`, 'i'));
  return m?.[1] ?? null;
}

/** Rewrites custom-start/end lines in a description. Removes lines when the value is null. */
export function applyCustomTimesToDescription(
  description: string | undefined,
  customStart: string | null,
  customEnd: string | null
): string {
  const desc = (description ?? '').replace(/\n?custom-(start|end):\s*[^\n]*/gi, '').trimEnd();
  const lines: string[] = [];
  if (customStart) lines.push(`custom-start: ${customStart}`);
  if (customEnd) lines.push(`custom-end: ${customEnd}`);
  if (lines.length === 0) return desc;
  return desc + (desc ? '\n' : '') + lines.join('\n');
}
