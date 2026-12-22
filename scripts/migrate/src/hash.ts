import { createHash } from 'node:crypto';

/** Key of an old event in the state file: calendar + event id. Never contains titles. */
export function oldKey(sourceKey: string, oldEventId: string): string {
  return `${sourceKey}/${oldEventId}`;
}

/** Short hash stored on new events (extendedProperties.private), so a lost state file can be rebuilt. */
export function keyHash(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export const MARK = 'migratedFrom';
export const MARK_FLAG = 'migrated';
