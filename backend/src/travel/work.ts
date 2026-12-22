/**
 * Work events: events in one of the work calendars, or whose title starts with a work keyword.
 * A work event without a place is at the work address; one with its own place keeps it. Pure
 * and local: no lookups.
 */
export const MAX_WORK_KEYWORDS = 20;
export const MAX_WORK_KEYWORD_LENGTH = 40;
export const DEFAULT_STAY_GAP_MINUTES = 120;
export const MAX_STAY_GAP_MINUTES = 480;

export interface WorkRules {
  work_calendars: string[];
  work_keywords: string[];
}

/** Pictographs, variation selectors, joiners and keycaps: skipped at the start of a title. */
const LEADING_EMOJI_RE = /^[\s\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]+/u;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

/** Lower case, variation selectors gone ("💼️" and "💼" are the same keyword). */
const fold = (s: string) => s.replace(/\u{FE0F}/gu, '').toLowerCase();

/**
 * Cleans a keyword list as the API stores it: trimmed, empty ones dropped, no duplicates
 * (any case). null when a keyword is too long or there are too many.
 */
export function cleanKeywords(raw: string[]): string[] | null {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of raw) {
    const w = k.trim();
    if (!w) continue;
    if (w.length > MAX_WORK_KEYWORD_LENGTH) return null;
    const f = fold(w);
    if (!f.trim() || seen.has(f)) continue;
    seen.add(f);
    out.push(w);
  }
  return out.length > MAX_WORK_KEYWORDS ? null : out;
}

/**
 * True when the title starts with the keyword, any case. Leading spaces and emoji are skipped
 * ("💼 Work: standup" starts with "Work"), unless the keyword is itself an emoji ("💼"). A keyword
 * ending in a letter or digit must end a word: "Work" matches "Work: standup" and "Work-review",
 * not "Workshop".
 */
export function titleStartsWith(title: string, keyword: string): boolean {
  const k = fold(keyword.trim());
  if (!k) return false;
  const raw = fold(title).trimStart();
  for (const t of [raw, raw.replace(LEADING_EMOJI_RE, '')]) {
    if (!t.startsWith(k)) continue;
    const lastCh = Array.from(k).pop()!;
    const nextCh = Array.from(t.slice(k.length))[0];
    if (nextCh && WORD_CHAR_RE.test(lastCh) && WORD_CHAR_RE.test(nextCh)) continue;
    return true;
  }
  return false;
}

/** Whether an event counts as work: in a work calendar, or its title starts with a keyword. */
export function isWorkEvent(ev: { calendarId?: string; summary?: string | null }, rules: WorkRules): boolean {
  if (ev.calendarId && rules.work_calendars.includes(ev.calendarId)) return true;
  const title = ev.summary ?? '';
  return !!title && rules.work_keywords.some((k) => titleStartsWith(title, k));
}

/** Calendars a run reads: the travel calendars and the work calendars, each once. */
/** A video call attached to the event (Meet or another conference), whatever its location says. */
export function hasVideoLink(ev: { hangoutLink?: string; conferenceData?: { entryPoints?: Array<{ entryPointType?: string }> } }): boolean {
  if (ev.hangoutLink) return true;
  return (ev.conferenceData?.entryPoints ?? []).some((p) => p.entryPointType === 'video');
}

export function readCalendars(s: { calendars: string[]; work_calendars: string[] }): string[] {
  return [...new Set([...s.calendars, ...s.work_calendars])];
}
