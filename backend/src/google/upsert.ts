import { AppError } from '../brain/errors';
import { httpStatusOf, type GoogleClient, type SendUpdates } from './client';
import type { CalendarEvent, ConnectionRole } from './types';

/**
 * Writes an event under an ID we derived (crypto/lookup.ts deriveEventId), so running
 * the same step twice can't create a duplicate.
 *
 * insert → 409 (the ID exists) → read it → patch it, restoring it if it was deleted
 * (Google keeps a deleted event's ID reserved as a cancelled tombstone).
 */
export async function upsertDerived(
  google: GoogleClient,
  role: ConnectionRole,
  calendarId: string,
  id: string,
  event: Partial<CalendarEvent>,
  sendUpdates: SendUpdates = 'externalOnly'
): Promise<{ action: 'created' | 'updated' | 'restored'; event: CalendarEvent }> {
  try {
    const created = await google.insertEvent(role, calendarId, { ...event, id }, sendUpdates);
    return { action: 'created', event: created };
  } catch (err) {
    if (httpStatusOf(err) !== 409) throw err;
  }
  const existing = await google.getEvent(role, calendarId, id);
  const restoring = existing.status === 'cancelled';
  const patched = await google.patchEvent(
    role, calendarId, id,
    restoring ? { ...event, status: 'confirmed' } : event,
    sendUpdates
  );
  if (patched.status === 'cancelled') throw new AppError('google_error', false, { http: 409, reason: 'restore_failed' });
  return { action: restoring ? 'restored' : 'updated', event: patched };
}

/** Marks an event as made by this app, in hidden properties instead of the title. */
export function markOwned(event: Partial<CalendarEvent>, feature: string, ref: string): Partial<CalendarEvent> {
  return {
    ...event,
    extendedProperties: {
      ...event.extendedProperties,
      private: { ...event.extendedProperties?.private, ch_feature: feature, ch_ref: ref },
    },
  };
}

export function isOwnedBy(event: CalendarEvent, feature?: string): boolean {
  const f = event.extendedProperties?.private?.ch_feature;
  return feature ? f === feature : f !== undefined;
}
