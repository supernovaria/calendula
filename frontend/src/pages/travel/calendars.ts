/** The travel calendars picker's rules (backend travel/feature.ts MAX_TRAVEL_CALENDARS). */
export const MAX_CALENDARS = 8;

/** Turns one calendar on or off; the list stays 1..8 long (an impossible toggle returns it unchanged). */
export function toggleCalendar(selected: string[], id: string): string[] {
  if (selected.includes(id)) return selected.length > 1 ? selected.filter((x) => x !== id) : selected;
  return selected.length < MAX_CALENDARS ? [...selected, id] : selected;
}
