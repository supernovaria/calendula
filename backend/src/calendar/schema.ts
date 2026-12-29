import type { Migration } from '../brain/schema';

/** The calendar page's own tables. Everything about an event is sealed. */
export const CALENDAR_MIGRATIONS: Migration[] = [
  {
    id: 'calendar/0001',
    sql: `
      -- Edits made on the calendar page, for undo: what changed, from and to. Kept 7 days.
      CREATE TABLE calendar_history (
        id TEXT PRIMARY KEY,
        session TEXT NOT NULL,
        at INTEGER NOT NULL,
        sealed TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX calendar_history_at ON calendar_history (at);

      -- Events started on the calendar page that miss something: not in Google Calendar yet.
      CREATE TABLE calendar_drafts (id TEXT PRIMARY KEY, sealed TEXT NOT NULL, updated_at INTEGER NOT NULL);

      -- View settings (how declined events look, which warnings to show, hidden calendars): one row.
      CREATE TABLE calendar_prefs (id INTEGER PRIMARY KEY CHECK (id = 1), sealed TEXT NOT NULL);
    `,
  },
];
