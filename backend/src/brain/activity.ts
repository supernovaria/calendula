import type { Sql } from './sql';
import { randomToken } from '../crypto/random';

/**
 * "What it did" (UI-SPEC 2.1). Entries hold a kind, counts, opaque refs and code-like
 * params, never text. Features resolve refs to titles from their own encrypted cache
 * while it still holds them. Deleted after 90 days.
 */
export const ACTIVITY_RETENTION_MS = 90 * 24 * 3600_000;

export interface ActivityEntry {
  id: number;
  at: number;
  kind: string;
  counts: Record<string, number>;
  refs: string[];
  params: Record<string, string | number | boolean>;
}

export class Activity {
  constructor(private readonly sql: Sql, private readonly now: () => number) {}

  add(kind: string, opts: { counts?: Record<string, number>; refs?: string[]; params?: Record<string, string | number | boolean> } = {}): void {
    this.sql.run(
      'INSERT INTO activity (at, kind, counts, refs, params) VALUES (?, ?, ?, ?, ?)',
      this.now(), kind, JSON.stringify(opts.counts ?? {}), JSON.stringify(opts.refs ?? []), JSON.stringify(opts.params ?? {})
    );
  }

  /** Newest first. `cursor` is the id to continue below. */
  list(cursor: number | null, limit = 50): { entries: ActivityEntry[]; next_cursor: number | null } {
    const rows = this.sql.all<{ id: number; at: number; kind: string; counts: string; refs: string; params: string }>(
      'SELECT * FROM activity WHERE id < ? ORDER BY id DESC LIMIT ?',
      cursor ?? Number.MAX_SAFE_INTEGER, limit + 1
    );
    const entries = rows.slice(0, limit).map((r) => ({
      id: r.id, at: r.at, kind: r.kind,
      counts: JSON.parse(r.counts), refs: JSON.parse(r.refs), params: JSON.parse(r.params),
    }));
    return { entries, next_cursor: rows.length > limit ? entries[entries.length - 1]!.id : null };
  }

  purge(): number {
    return this.sql.run('DELETE FROM activity WHERE at < ?', this.now() - ACTIVITY_RETENTION_MS);
  }
}

/** Items that need a decision (UI-SPEC 2.1 "Needs you"). Params are codes and numbers only. */
export interface NeedsYouItem {
  id: string;
  kind: string;
  params: Record<string, string | number>;
  created_at: number;
}

export class NeedsYou {
  /** `onCreated` runs once per new item (not when an open one is found or updated); keep it light. */
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number,
    private readonly onCreated: (item: NeedsYouItem) => void = () => {},
  ) {}

  /** Adds an item unless an open one of the same kind and params exists. */
  add(kind: string, params: Record<string, string | number> = {}): string {
    const body = JSON.stringify(params);
    const existing = this.sql.one<{ id: string }>(
      'SELECT id FROM needs_you WHERE kind = ? AND params = ? AND resolved_at IS NULL', kind, body
    );
    if (existing) return existing.id;
    const id = randomToken(12);
    const createdAt = this.now();
    this.sql.run('INSERT INTO needs_you (id, kind, params, created_at) VALUES (?, ?, ?, ?)', id, kind, body, createdAt);
    this.onCreated({ id, kind, params, created_at: createdAt });
    return id;
  }

  /** Points an open item at newer details, e.g. the latest dead job of the same kind. */
  setParams(id: string, params: Record<string, string | number>): void {
    this.sql.run('UPDATE needs_you SET params = ? WHERE id = ? AND resolved_at IS NULL', JSON.stringify(params), id);
  }

  get(id: string): NeedsYouItem | null {
    const r = this.sql.one<{ id: string; kind: string; params: string; created_at: number; resolved_at: number | null }>(
      'SELECT * FROM needs_you WHERE id = ? AND resolved_at IS NULL', id
    );
    return r ? { id: r.id, kind: r.kind, params: JSON.parse(r.params), created_at: r.created_at } : null;
  }

  open(): NeedsYouItem[] {
    return this.sql.all<{ id: string; kind: string; params: string; created_at: number }>(
      'SELECT * FROM needs_you WHERE resolved_at IS NULL ORDER BY created_at DESC'
    ).map((r) => ({ id: r.id, kind: r.kind, params: JSON.parse(r.params), created_at: r.created_at }));
  }

  resolve(id: string): boolean {
    return this.sql.run('UPDATE needs_you SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL', this.now(), id) > 0;
  }

  /** Resolves every open item of a kind whose params match, e.g. a reconnected connection. */
  resolveWhere(kind: string, params: Record<string, string | number>): void {
    this.sql.run('UPDATE needs_you SET resolved_at = ? WHERE kind = ? AND params = ? AND resolved_at IS NULL',
      this.now(), kind, JSON.stringify(params));
  }

  /** Whether an item of this kind and params was raised (open or not) at or after `since`. */
  raisedSince(kind: string, params: Record<string, string | number>, since: number): boolean {
    return this.sql.one('SELECT 1 AS x FROM needs_you WHERE kind = ? AND params = ? AND created_at >= ? LIMIT 1',
      kind, JSON.stringify(params), since) !== null;
  }

  /** Resolves every open item of a kind whose params include `match`. */
  resolveMatching(kind: string, match: Record<string, string | number>): void {
    for (const item of this.open()) {
      if (item.kind === kind && Object.entries(match).every(([k, v]) => item.params[k] === v)) this.resolve(item.id);
    }
  }

  purge(): void {
    this.sql.run('DELETE FROM needs_you WHERE resolved_at IS NOT NULL AND resolved_at < ?', this.now() - 30 * 24 * 3600_000);
  }
}
