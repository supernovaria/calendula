import type { Sql } from './sql';

/**
 * Core schema. Each entry runs once, in order, tracked in `schema_migrations`.
 * Features add their own migrations under their own name (see features.ts).
 *
 * Nothing here holds event titles, descriptions, guests or plain addresses: values that
 * must be kept are sealed (crypto/seal.ts), values used to find things are keyed hashes.
 */
export interface Migration {
  id: string;
  sql: string;
}

export const CORE_MIGRATIONS: Migration[] = [
  {
    id: 'core/0001',
    sql: `
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      -- Google accounts allowed to sign in that have signed in at least once.
      CREATE TABLE accounts (
        sub_hash TEXT PRIMARY KEY,
        email_sealed TEXT NOT NULL,
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,                -- public, for listing and revoking
        token_hash TEXT NOT NULL UNIQUE,    -- SHA-256 of the cookie value
        account_hash TEXT NOT NULL,
        device_sealed TEXT,                 -- short user-agent hint, sealed
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        revoked_at INTEGER
      );

      -- One-time OAuth flows in progress (state + PKCE verifier), 10-minute life.
      CREATE TABLE oauth_states (
        state_hash TEXT PRIMARY KEY,
        role TEXT NOT NULL,                 -- signin | main | sender
        verifier_sealed TEXT NOT NULL,
        session_id TEXT,                    -- set when linking an account from a signed-in session
        expires_at INTEGER NOT NULL
      );

      -- The linked Google accounts.
      CREATE TABLE connections (
        role TEXT PRIMARY KEY,              -- main | sender
        sub_hash TEXT NOT NULL,
        email_sealed TEXT NOT NULL,
        refresh_token_sealed TEXT NOT NULL, -- double-sealed
        scopes TEXT NOT NULL,
        status TEXT NOT NULL,               -- ok | needs_reconnect
        last_error_code TEXT,
        connected_at INTEGER NOT NULL,
        pending_kind TEXT,
        pending_since INTEGER
      );

      CREATE TABLE jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        dedupe_key TEXT,                    -- at most one queued job per key
        payload TEXT NOT NULL,              -- JSON, never personal data
        due_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL,
        status TEXT NOT NULL,               -- queued | running | dead
        last_error_code TEXT,
        last_error_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX jobs_dedupe ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'queued';
      CREATE INDEX jobs_due ON jobs (status, due_at);

      -- Change detection per watched calendar.
      CREATE TABLE calendar_sync (
        calendar_key TEXT PRIMARY KEY,      -- lookupHash('calendar', role|calendarId)
        role TEXT NOT NULL,
        calendar_sealed TEXT NOT NULL,      -- the calendar ID
        sync_token_sealed TEXT,
        page_token_sealed TEXT,
        mode TEXT NOT NULL,                 -- full | incremental
        last_checked_at INTEGER,
        last_changed_at INTEGER,
        change_pending INTEGER NOT NULL DEFAULT 0, -- a change was seen but the check hasn't finished yet
        last_error_code TEXT
      );

      -- "What it did": references and counts only, no text. Deleted after 90 days.
      CREATE TABLE activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        counts TEXT NOT NULL,               -- JSON
        refs TEXT NOT NULL,                 -- JSON array of opaque refs
        params TEXT NOT NULL                -- JSON of codes and numbers
      );
      CREATE INDEX activity_at ON activity (at);

      -- Items that need a decision from the owner.
      CREATE TABLE needs_you (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        params TEXT NOT NULL,               -- JSON of codes and numbers
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );

      CREATE TABLE push_subscriptions (
        id TEXT PRIMARY KEY,
        endpoint_hash TEXT NOT NULL UNIQUE,
        subscription_sealed TEXT NOT NULL,  -- {endpoint, p256dh, auth}
        session_id TEXT,
        created_at INTEGER NOT NULL
      );

      -- One row per alarm tick, for Settings > Advanced.
      CREATE TABLE runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        jobs_done INTEGER NOT NULL DEFAULT 0,
        jobs_failed INTEGER NOT NULL DEFAULT 0,
        requests_used INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE api_usage (
        month TEXT NOT NULL,                -- YYYY-MM
        api TEXT NOT NULL,                  -- calendar | oauth | push | routes | geocoding
        count INTEGER NOT NULL,
        PRIMARY KEY (month, api)
      );
    `,
  },
  {
    id: 'core/0002',
    sql: `
      -- Set by the "replace account" flow: the callback may link a different Google account.
      ALTER TABLE oauth_states ADD COLUMN replace_account INTEGER NOT NULL DEFAULT 0;
      -- A check failed for good (e.g. the calendar is gone): not re-queued until a retry or reconnect.
      ALTER TABLE calendar_sync ADD COLUMN halted INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 'core/0003',
    sql: `
      -- Ticks in a row a job used a whole fresh budget without finishing (see BrainCore.alarm).
      ALTER TABLE jobs ADD COLUMN full_ticks INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 'core/0004',
    sql: `
      -- The UI's look (api/appearance.ts): one row. Read without a session for the web app manifest.
      CREATE TABLE appearance (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        theme TEXT NOT NULL,
        mode TEXT NOT NULL,
        updated_at INTEGER
      );
      INSERT INTO appearance (id, theme, mode) VALUES (1, 'geisha-girl', 'auto');
    `,
  },
];

export function migrate(sql: Sql, migrations: Migration[]): void {
  sql.run('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set(sql.all<{ id: string }>('SELECT id FROM schema_migrations').map((r) => r.id));
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    sql.transaction(() => {
      for (const stmt of splitStatements(m.sql)) sql.run(stmt);
      sql.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', m.id, Date.now());
    });
  }
}

/** Splits a migration script on semicolons that end a statement (scripts contain no string literals with ";"). */
export function splitStatements(script: string): string[] {
  return script
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.replace(/--[^\n]*/g, '').trim())
    .filter((s) => s.length > 0);
}
