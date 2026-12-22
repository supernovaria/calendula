/**
 * Events that are themselves a journey ("🚆 FlixTrain Berlin Südkreuz → Hamburg Hbf"), and the
 * words in an event's notes that change its travel blocks. Pure and local: no lookups.
 *
 * A trip gets a block to its start (the departure place, i.e. the event's location), arriving
 * a per-category buffer early, but no "return home" block; what follows starts from where the
 * trip arrives (the text after the arrow).
 */
export const TRIP_CATEGORIES = ['train', 'plane', 'bus', 'ferry', 'other'] as const;
export type TripCategory = (typeof TRIP_CATEGORIES)[number];

export const DEFAULT_TRIP_BUFFERS: Record<TripCategory, number> = { train: 25, plane: 100, bus: 25, ferry: 25, other: 25 };

/** What the user can set per event in the UI; wins over keywords and detection. */
export const OVERRIDE_MODES = ['auto', 'one_way', 'skip'] as const;
export type OverrideMode = (typeof OVERRIDE_MODES)[number];

/** Leading emoji → category. Variation selectors (U+FE0F) are ignored. */
const EMOJI: Record<string, TripCategory> = {};
for (const e of ['🚆', '🚄', '🚅', '🚂', '🚈', '🚇', '🚊', '🚝', '🚞', '🚃', '🚋']) EMOJI[e] = 'train';
for (const e of ['✈', '🛫', '🛬', '🛩']) EMOJI[e] = 'plane';
for (const e of ['🚌', '🚍', '🚎', '🚐']) EMOJI[e] = 'bus';
for (const e of ['⛴', '🛳', '🚢', '⛵']) EMOJI[e] = 'ferry';

export const TRIP_EMOJI: Record<TripCategory, string[]> = {
  train: ['🚆', '🚄', '🚅', '🚂', '🚈', '🚇', '🚊', '🚝', '🚞', '🚃', '🚋'],
  plane: ['✈️', '🛫', '🛬', '🛩️'],
  bus: ['🚌', '🚍', '🚎', '🚐'],
  ferry: ['⛴️', '🛳️', '🚢', '⛵'],
  other: [],
};

const ARROW_RE = /\s*(?:→|->|⇒|⟶|➔)\s*/;
/** Pictographs, variation selectors and joiners: stripped from place names. */
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu;
/** Where trailing details start after the arrival place: "(ICE 123)", "| seat 4", " - Wagen 5", "· platform 7". */
const DETAILS_RE = /\s*(?:[([{|·•]|\s[-–—]\s).*$/u;

const WORD = '(?<![\\p{L}\\p{N}])#?';
const END = '(?![\\p{L}\\p{N}])';
const ONE_WAY_RE = new RegExp(`${WORD}(?:one[\\s-]?way|no[\\s-]return|no[\\s-]way[\\s-]back)${END}`, 'iu');
const NO_TRAVEL_RE = new RegExp(`${WORD}(?:no[\\s-]?travel|skip[\\s-]travel)${END}`, 'iu');

export interface EventKind {
  /** Set when the event is a journey. */
  trip: { category: TripCategory; arrival: string | null } | null;
  /** No "return home" block after it, and what follows starts from `arrival` (if known). */
  noReturn: boolean;
  /** Where you are once the event is over, when that isn't its location; null = unknown. */
  arrival: string | null;
  /** No travel blocks at all. */
  skip: boolean;
  /** What decided it, for the UI. */
  source: 'override' | 'keyword' | 'detected' | null;
}

function cleanPlace(s: string): string {
  return s.replace(EMOJI_RE, ' ').replace(DETAILS_RE, '').replace(/\s+/g, ' ').trim().replace(/[,.;:]+$/, '').trim();
}

/** The trip a title describes, or null. */
export function detectTrip(title: string | undefined | null): EventKind['trip'] {
  const t = (title ?? '').trim();
  if (!t) return null;
  const first = String.fromCodePoint(t.codePointAt(0)!);
  const emojiCat = EMOJI[first] ?? null;

  let arrival: string | null = null;
  const m = ARROW_RE.exec(t);
  if (m) {
    const before = cleanPlace(t.slice(0, m.index));
    const after = cleanPlace(t.slice(m.index + m[0].length).split(ARROW_RE).pop() ?? '');
    if (before && after) arrival = after;
  }
  if (emojiCat) return { category: emojiCat, arrival };
  if (arrival) return { category: 'other', arrival };
  return null;
}

/** Keyword in the notes: case-insensitive, with or without "#", anywhere. */
export function notesKeyword(description: string | undefined | null): 'skip' | 'one_way' | null {
  const d = (description ?? '').replace(/<[^>]*>/g, ' ');
  if (!d) return null;
  if (NO_TRAVEL_RE.test(d)) return 'skip';
  if (ONE_WAY_RE.test(d)) return 'one_way';
  return null;
}

/** Override → keywords → detection. */
export function classifyEvent(
  ev: { summary?: string | null; description?: string | null; location?: string | null },
  override: OverrideMode | null = null
): EventKind {
  const trip = detectTrip(ev.summary);
  const word = override && override !== 'auto' ? override : notesKeyword(ev.description);
  const source: EventKind['source'] = override && override !== 'auto' ? 'override' : word ? 'keyword' : trip ? 'detected' : null;
  if (word === 'skip') return { trip, noReturn: true, arrival: null, skip: true, source };
  if (trip) return { trip, noReturn: true, arrival: trip.arrival, skip: false, source };
  if (word === 'one_way') return { trip: null, noReturn: true, arrival: ev.location ?? null, skip: false, source };
  return { trip: null, noReturn: false, arrival: null, skip: false, source: null };
}
