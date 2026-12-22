import type { CalendarEvent } from './types';

const VIRTUAL_SUBSTRINGS = [
  'zoom.us',
  'meet.google.com',
  'teams.microsoft.com',
  'webex',
  'gotomeeting',
  'whereby',
];

// Whole-word only, so addresses like "Remoter Str." or "Onlinestraße" don't match
const VIRTUAL_WORDS_RE = /\b(?:online|virtual|remote)\b/i;

export function isVirtualLocation(location: string): boolean {
  const lower = location.toLowerCase();
  return VIRTUAL_SUBSTRINGS.some((kw) => lower.includes(kw)) || VIRTUAL_WORDS_RE.test(location);
}

function isAllDay(event: CalendarEvent): boolean {
  // All-day events use 'date' instead of 'dateTime'
  return !event.start.dateTime;
}

function isPast(event: CalendarEvent): boolean {
  const startStr = event.start.dateTime ?? event.start.date;
  if (!startStr) return true;
  return new Date(startStr).getTime() < Date.now();
}

export function isCancelled(event: CalendarEvent): boolean {
  return event.status === 'cancelled';
}

/**
 * Travel blocks this worker created. Recognized by title prefix in any calendar,
 * so they are never treated as real events (which would create blocks for blocks).
 */
export function isWorkerCreatedEvent(event: CalendarEvent): boolean {
  const s = event.summary ?? '';
  return (
    s.startsWith('Leave for ') ||
    s.startsWith('Return home from ') ||
    s.startsWith('FALLBACK:')
  );
}

/** A real, upcoming, timed event with a physical location. */
export function shouldProcess(event: CalendarEvent): boolean {
  if (!event.location) return false;
  if (isWorkerCreatedEvent(event)) return false;
  if (isCancelled(event)) return false;
  if (isAllDay(event)) return false;
  if (isPast(event)) return false;
  if (isVirtualLocation(event.location)) return false;
  return true;
}

/** Extract the event's start as UTC Date. Throws if no dateTime. */
export function getStartDate(event: CalendarEvent): Date {
  if (!event.start.dateTime) {
    throw new Error('event has no dateTime start');
  }
  return new Date(event.start.dateTime);
}
