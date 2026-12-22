/** Work settings, pure: keywords as the backend cleans them and the stay-at-one-place hint. */
/** Work keywords as the backend cleans them (travel/work.ts cleanKeywords): trimmed, 1–40 characters, at most 20, no duplicates in any case. */
export const MAX_KEYWORDS = 20;
export const MAX_KEYWORD_LENGTH = 40;
/** Backend travel/work.ts DEFAULT_STAY_GAP_MINUTES and its maximum. */
export const DEFAULT_STAY_GAP = 120;
export const MAX_STAY_GAP = 480;

/** "💼️" and "💼" are the same keyword, as are "Work" and "work". */
const fold = (s: string) => s.replace(/\u{FE0F}/gu, '').toLowerCase();

export function addKeyword(words: string[], raw: string): { words: string[]; error: string | null } {
  const w = raw.trim();
  if (!w) return { words, error: null };
  if (w.length > MAX_KEYWORD_LENGTH) return { words, error: `At most ${MAX_KEYWORD_LENGTH} characters.` };
  if (words.some((x) => fold(x) === fold(w))) return { words, error: `“${w}” is already a keyword.` };
  if (words.length >= MAX_KEYWORDS) return { words, error: `At most ${MAX_KEYWORDS} keywords.` };
  return { words: [...words, w], error: null };
}

/** The gap setting's hint, in plain words. */
export function stayHint(minutes: number): string {
  if (minutes === 0) return 'Off: every gap follows the going-home rules in Advanced.';
  const h = minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
  return `Two events at one place on the same day, up to ${h} apart: no trip home and back, like a lunch break. Longer gaps go home when it’s worth it.`;
}
