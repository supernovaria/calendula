import type { KeyRing } from '../crypto/keys';
import { lookupHash } from '../crypto/lookup';
import { localDateStr } from '../travel/timezone';

/**
 * The duplicate guard (PLAN 2.3): when the main account has a real invitation for the
 * same event as a relayed copy (say you RSVP'd on Luma and Luma invited you too), the
 * copy withdraws itself. Matched on the event's Luma or Partiful link, normalized, found
 * in the location or description, and compared as keyed hashes: never on titles.
 */
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
/** Luma pages that aren't one event. */
const LUMA_NOT_EVENTS = new Set([
  'calendar', 'discover', 'explore', 'home', 'signin', 'login', 'signup', 'settings', 'create', 'u', 'user', 'users',
  'pricing', 'about', 'help', 'privacy', 'terms', 'ios', 'android', 'embed', 'check-in', 'map', 'search',
]);

/** "luma:abc123" / "luma:evt-…" / "partiful:e/abc" for one event's page, else null. */
export function eventLinkKey(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.replace(/[.,;:!?]+$/, ''));
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p).toLowerCase());
  if (host === 'lu.ma' || host === 'luma.com') {
    // lu.ma/<slug>, luma.com/<slug>, luma.com/event/evt-…, luma.com/event/manage/evt-…
    const evt = parts.find((p) => /^evt-[a-z0-9]+$/.test(p));
    if (evt) return `luma:${evt}`;
    if (parts.length === 1 && !LUMA_NOT_EVENTS.has(parts[0]!) && /^[a-z0-9-]{3,}$/.test(parts[0]!)) return `luma:${parts[0]}`;
    return null;
  }
  if (host === 'partiful.com') {
    // partiful.com/e/<id>
    if (parts[0] === 'e' && parts[1] && /^[a-z0-9]+$/.test(parts[1])) return `partiful:e/${parts[1]}`;
    return null;
  }
  return null;
}

/**
 * The event link from the texts in order (location first): a Partiful or Luma `evt-…` link
 * at once, else the first Luma slug (which can also be a group's page).
 */
export function findEventLink(...texts: Array<string | null | undefined>): string | null {
  let first: string | null = null;
  for (const text of texts) {
    for (const m of (text ?? '').matchAll(URL_RE)) {
      const key = eventLinkKey(m[0]);
      if (key && (!key.startsWith('luma:') || key.startsWith('luma:evt-'))) return key; // surely one event
      first ??= key;
    }
  }
  return first;
}

/**
 * The link plus the event's local start date: a group page mentioned in many events'
 * descriptions (lu.ma/<group>) then only matches an event on the same day.
 */
export function dupHash(keys: KeyRing, linkKey: string, startMs: number, zone: string): Promise<string | null> {
  if (!Number.isFinite(startMs)) return Promise.resolve(null);
  return lookupHash(keys, 'inv-dup', `${linkKey}|${localDateStr(new Date(startMs), zone)}`);
}
