/**
 * Every reason the backend reports, as a code. The UI writes the sentence; the backend
 * never sends free text. Keep in sync with docs/UI-SPEC.md section 3.
 *
 * Parameters (in `params`) are noted in comments.
 */
export const REASON_CODES = [
  // Why an event was filtered, skipped or withdrawn
  'online',
  'muted_word',          // { word }
  'outside_days',
  'outside_hours',
  'beyond_horizon',
  'past',
  'duplicate_withdrawn',
  'has_other_guests',
  'no_route',
  'geocode_failed',      // { which: 'origin' | 'destination' }
  'same_place',
  'too_short',
  // Travel blocks: why an event got none (step 5)
  'no_location',
  'not_going',           // declined, unanswered, or Maybe with maybe_mode "off"
  'not_busy',            // shown as free, or not a normal event (focus time, out of office, …)
  'all_day',
  'paused',
  'travel_off',
  // Travel blocks: why one leg of an event got none (GET /travel/upcoming)
  'chained',             // no way home: you go straight on to the next event
  'stay',                // the next event is at the same place soon after (stay_gap_minutes): you stay there
  'trip',                // the event is a journey: no way home after it
  'one_way',             // "one-way" in the notes, or chosen in the app
  'return_off',          // return_home_window_minutes is 0
  'skipped_by_you',      // "skip" chosen in the app
  'no_travel_keyword',   // "no travel" in the notes
  'round_trip',          // the trip back of a round trip: you're already where it leaves from
  // Invitation sources (step 4)
  'source_cancelled',    // the source event was cancelled or deleted
  'ical_fetch_failed',   // { http }
  'ical_too_large',      // { max_bytes }
  'ical_invalid',
  'source_unavailable',  // the calendar is no longer in the sender's list ({ http })
  'maybe_not_confirmed', // the invitation isn't in the main calendar yet ({ count })
  // Failures
  'google_error',        // { http, reason? }
  'token_revoked',
  'missing_scopes',      // { missing }
  'budget_exhausted',
  'internal_error',
  'maps_key_missing',    // GOOGLE_MAPS_API_KEY not set
  'home_missing',        // travel blocks need a home address
  'missing_scope',       // Google refused for lack of a scope, e.g. calendar colour
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

/** Error codes in `{ error: { code, field?, params? } }` responses. */
export const ERROR_CODES = [
  'unauthorized',        // 401: sign in at /auth/google/start?role=signin
  'forbidden',           // 403: account not allowed, or Origin check failed
  'not_found',
  'method_not_allowed',
  'invalid',             // 400 with `field`
  'conflict',            // 409, e.g. a template still in use ({ count })
  'rate_limited',        // 429
  'not_implemented',     // 501: arrives in a later build step
  'oauth_failed',        // { reason }
  'google_error',        // 502: Google refused or didn't answer ({ http, reason? }); calendar page only
  'not_connected',       // 409: the main account isn't linked, or needs reconnecting
  'internal_error',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** Travel blocks for events answered "Maybe" (UI-SPEC 4.2). */
export const MAYBE_TRAVEL_MODES = ['off', 'same_as_yes', 'marked'] as const;
export type MaybeTravelMode = (typeof MAYBE_TRAVEL_MODES)[number];
