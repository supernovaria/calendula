import { base32hex, buf, toHex, utf8 } from '../util/encoding';
import type { KeyRing } from './keys';

/**
 * Keyed hashes. A database dump shows only these, never the IDs or addresses they
 * stand for, and without LOOKUP_KEY they can't be recomputed or guessed. LOOKUP_KEY is
 * never rotated (keys.ts), so these stay valid while sealing keys change.
 */
async function hmac(keys: KeyRing, purpose: 'lookup' | 'event-id', message: string): Promise<Uint8Array> {
  const raw = await keys.deriveLookup(purpose);
  const key = await crypto.subtle.importKey('raw', buf(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, buf(utf8(message))));
}

/** Stable lookup key for a value within a domain, e.g. lookupHash(keys, 'calendar', 'main|primary'). */
export async function lookupHash(keys: KeyRing, domain: string, value: string): Promise<string> {
  return toHex(await hmac(keys, 'lookup', `${domain}\u0000${value}`));
}

/**
 * A Google Calendar event ID derived from what the event belongs to, e.g.
 * deriveEventId(keys, 'invitations', sourceKey). Same input → same ID, so repeating a
 * step updates the event instead of creating a second one. 32 characters of lowercase
 * base32hex (160 bits), prefixed "ch" so our events are recognisable.
 */
export async function deriveEventId(keys: KeyRing, feature: string, ref: string): Promise<string> {
  const mac = await hmac(keys, 'event-id', `${feature}\u0000${ref}`);
  return `ch${base32hex(mac.subarray(0, 20))}`;
}
