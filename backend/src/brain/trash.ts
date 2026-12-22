import type { JobQueue } from './jobs';
import type { Sql } from './sql';

/**
 * Undo instead of "Are you sure?" (UI-SPEC 3). A delete sets deleted_at; restore clears
 * it within 24 hours. Side effects of a delete (e.g. withdrawing a source's invitations)
 * are queued 60 s out under a key, and restore cancels them, so undo really undoes.
 *
 * Tables using this need: id TEXT PRIMARY KEY, deleted_at INTEGER.
 */
export const RESTORE_WINDOW_MS = 24 * 3600_000;
export const SIDE_EFFECT_DELAY_MS = 60_000;

const IDENT = /^[a-z_][a-z0-9_]{0,40}$/;

function table(name: string): string {
  if (!IDENT.test(name)) throw new Error(`bad table name: ${name}`);
  return name;
}

export function sideEffectKey(tableName: string, id: string): string {
  return `undo:${tableName}:${id}`;
}

export function softDelete(
  sql: Sql, jobs: JobQueue, now: number, tableName: string, id: string,
  sideEffect?: { kind: string; payload: unknown }
): boolean {
  const changed = sql.run(`UPDATE ${table(tableName)} SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`, now, id) > 0;
  if (changed && sideEffect) {
    jobs.enqueue(sideEffect.kind, sideEffect.payload, { key: sideEffectKey(tableName, id), dueAt: now + SIDE_EFFECT_DELAY_MS });
  }
  return changed;
}

export function restore(sql: Sql, jobs: JobQueue, now: number, tableName: string, id: string): boolean {
  const changed = sql.run(
    `UPDATE ${table(tableName)} SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at > ?`,
    id, now - RESTORE_WINDOW_MS
  ) > 0;
  if (changed) jobs.cancel(sideEffectKey(tableName, id));
  return changed;
}

export function purgeDeleted(sql: Sql, now: number, tableNames: string[]): number {
  let n = 0;
  for (const t of tableNames) {
    n += sql.run(`DELETE FROM ${table(t)} WHERE deleted_at IS NOT NULL AND deleted_at <= ?`, now - RESTORE_WINDOW_MS);
  }
  return n;
}
