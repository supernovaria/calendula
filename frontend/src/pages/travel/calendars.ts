/**
 * The calendar pickers' rules (backend travel/feature.ts MAX_TRAVEL_CALENDARS): travel reads its
 * own calendars and the work calendars, at most 8 together (each costs a request per run).
 */
export const MAX_CALENDARS = 8;

/** How many calendars travel reads: travel and work calendars, each once. */
export function readCount(travel: string[], work: string[]): number {
  return new Set([...travel, ...work]).size;
}

/** Whether turning `id` on keeps the calendars read at 8 at most (one already read costs nothing). */
export function canAdd(id: string, travel: string[], work: string[]): boolean {
  return travel.includes(id) || work.includes(id) || readCount(travel, work) < MAX_CALENDARS;
}

/** Turns a travel calendar on or off; at least one stays on (an impossible toggle returns the list unchanged). */
export function toggleCalendar(selected: string[], id: string, work: string[] = []): string[] {
  if (selected.includes(id)) return selected.length > 1 ? selected.filter((x) => x !== id) : selected;
  return canAdd(id, selected, work) ? [...selected, id] : selected;
}

/** Turns a work calendar on or off; none at all is fine. */
export function toggleWorkCalendar(work: string[], id: string, travel: string[]): string[] {
  if (work.includes(id)) return work.filter((x) => x !== id);
  return canAdd(id, travel, work) ? [...work, id] : work;
}
