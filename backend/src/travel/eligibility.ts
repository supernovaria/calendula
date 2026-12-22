import type { MaybeTravelMode } from '../api/reasons';
import { isOwnedBy } from '../google/upsert';
import type { CalendarEvent } from '../google/types';
import { isVirtualLocation } from './event-filter';

/**
 * "Only events you're going to" (PLAN 2.4). Cheap and local: runs before any paid lookup.
 *
 *  - normal events only (no focus time, out of office, working location, birthdays …)
 *  - not cancelled, not shown as free, timed (not all-day)
 *  - your own events, or invitations you answered Yes; Maybe per `maybe_mode`;
 *    unanswered and declined get nothing
 *  - a physical location: links, "online", "TBD" and the like are skipped
 *  - never events this app made (recognised by the hidden marker, never by title)
 */
export type Eligibility =
  | { ok: true; maybe: boolean }
  | { ok: false; reason: 'not_busy' | 'all_day' | 'not_going' | 'no_location' | 'online' | 'own_block' | 'cancelled' };

const UNKNOWN_PLACE_RE = /^(?:tbd|tba|tbc|to be (?:announced|determined|confirmed)|n\/?a|none|\?+|-+|various|see (?:description|below))$/i;
const URL_RE = /(?:^|\s)(?:https?:\/\/|www\.)\S+/i;
const CALL_RE = /\b(?:microsoft teams|teams meeting|google meet|zoom(?: meeting| call)?|skype|jitsi|discord|video call|phone call)\b/i;

/** "TBD", "n/a", "-" and the like: a place field that names no place. */
export function isPlaceholderPlace(location: string): boolean {
  return UNKNOWN_PLACE_RE.test(location.trim());
}

/** Locations no lookup can turn into a place. Checked before geocoding, so they cost nothing. */
export function isUnplaceable(location: string): boolean {
  const l = location.trim();
  if (!l) return true;
  if (UNKNOWN_PLACE_RE.test(l)) return true;
  if (URL_RE.test(l) || CALL_RE.test(l)) return true;
  return isVirtualLocation(l);
}

/** How you answered: own event → yes. */
export function attendance(event: CalendarEvent): 'yes' | 'maybe' | 'no' | 'unanswered' {
  const self = event.attendees?.find((a) => a.self);
  if (!self) return 'yes'; // no guests, or a calendar you put it in yourself
  if (self.organizer || event.organizer?.self) return 'yes';
  switch (self.responseStatus) {
    case 'accepted': return 'yes';
    case 'tentative': return 'maybe';
    case 'declined': return 'no';
    default: return 'unanswered';
  }
}

/** An invitation you accepted (not one you organise): watched for changes (PLAN 6.4). */
export function isAcceptedInvitation(event: CalendarEvent): boolean {
  const self = event.attendees?.find((a) => a.self);
  return !!self && !self.organizer && !event.organizer?.self && self.responseStatus === 'accepted';
}

export function eligibility(event: CalendarEvent, maybeMode: MaybeTravelMode): Eligibility {
  if (event.status === 'cancelled') return { ok: false, reason: 'cancelled' };
  if (isOwnedBy(event)) return { ok: false, reason: 'own_block' };
  if (event.eventType && event.eventType !== 'default') return { ok: false, reason: 'not_busy' };
  if (event.transparency === 'transparent') return { ok: false, reason: 'not_busy' };
  if (!event.start.dateTime || !event.end.dateTime) return { ok: false, reason: 'all_day' };
  const answer = attendance(event);
  if (answer === 'no' || answer === 'unanswered') return { ok: false, reason: 'not_going' };
  if (answer === 'maybe' && maybeMode === 'off') return { ok: false, reason: 'not_going' };
  if (!event.location || !event.location.trim()) return { ok: false, reason: 'no_location' };
  if (isUnplaceable(event.location)) return { ok: false, reason: 'online' };
  return { ok: true, maybe: answer === 'maybe' && maybeMode === 'marked' };
}
