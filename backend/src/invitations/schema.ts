import type { Migration } from '../brain/schema';

/**
 * Tables of the invitations feature. Titles, places, links, calendar names, iCal URLs
 * and rules (mute words) are sealed; lookups use keyed hashes. The one cache of event
 * details (`inv_items.cache_sealed`, `inv_instances.link_sealed`) is purged once its
 * event has passed or left the horizon (PLAN 3.1).
 */
export const INVITATION_MIGRATIONS: Migration[] = [
  {
    id: 'invitations/0001',
    sql: `
      -- Settings blob (sealed JSON): relay calendar, landing calendar, invite address, zone, pace, …
      CREATE TABLE inv_config (id INTEGER PRIMARY KEY CHECK (id = 1), sealed TEXT NOT NULL);

      CREATE TABLE inv_templates (
        id TEXT PRIMARY KEY,
        name_sealed TEXT NOT NULL,
        rules_sealed TEXT NOT NULL,         -- every rule field
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        deleted_at INTEGER
      );

      CREATE TABLE inv_sources (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,                 -- calendar | ical | maybe
        ref_hash TEXT NOT NULL,             -- lookupHash of the calendar ID or URL
        ref_sealed TEXT NOT NULL,
        name_sealed TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        template_id TEXT,
        overrides_sealed TEXT,              -- only the fields set on the source
        auto_added INTEGER NOT NULL DEFAULT 0,
        seen_at INTEGER,
        created_at INTEGER NOT NULL,
        deleted_at INTEGER,
        pending_kind TEXT,
        pending_since INTEGER,
        last_synced_at INTEGER,
        last_error_code TEXT,
        last_error_params TEXT,
        last_error_at INTEGER,
        ok_since INTEGER
      );
      CREATE INDEX inv_sources_ref ON inv_sources (ref_hash);

      -- Calendars a deleted source pointed at: auto-add never brings them back.
      CREATE TABLE inv_blocked (ref_hash TEXT PRIMARY KEY, at INTEGER NOT NULL);

      -- The sender's calendar list as last seen (for "add source" and auto-add).
      CREATE TABLE inv_sender_calendars (
        ref_hash TEXT PRIMARY KEY,
        id_sealed TEXT NOT NULL,
        name_sealed TEXT,
        access_role TEXT NOT NULL,
        is_primary INTEGER NOT NULL DEFAULT 0,
        color TEXT,
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      -- One row per source event (single, series, or one changed week of a series).
      CREATE TABLE inv_items (
        id TEXT PRIMARY KEY,                -- lookupHash(source_id|key)
        source_id TEXT NOT NULL,
        master_id TEXT,                     -- for one week of a series: the series row
        kind TEXT NOT NULL,                 -- single | series | instance
        copy_id TEXT NOT NULL,              -- the relay copy's event ID (derived), or series copy ID + "_" + suffix
        want TEXT NOT NULL,                 -- send | none
        reason_code TEXT,                   -- why not sent (filtered, cancelled, …)
        override TEXT,                      -- invite_anyway
        cache_sealed TEXT,                  -- title, times, place, link, … (the UI cache)
        desired_hash TEXT,                  -- JSON field → keyed hash
        sent_hash TEXT,                     -- what the copy has now; NULL = no copy
        starts_at INTEGER NOT NULL,
        ends_at INTEGER NOT NULL,
        in_source INTEGER NOT NULL DEFAULT 1,
        maybe_state TEXT,                   -- Maybe calendar: confirm | deleting | converted | kept
        guests_flag TEXT,                   -- raised | dismissed
        needs_you_id TEXT,
        sent_at INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX inv_items_source ON inv_items (source_id, starts_at);

      -- Answers read back from the main account, per occurrence (singles: id = copy_id).
      CREATE TABLE inv_instances (
        id TEXT PRIMARY KEY,                -- the event ID in the main account
        item_id TEXT NOT NULL,
        starts_at INTEGER NOT NULL,
        ends_at INTEGER NOT NULL,
        answer TEXT,                        -- needsAction | accepted | tentative | declined
        link_sealed TEXT,                   -- htmlLink in the main account
        seen_at INTEGER NOT NULL
      );
      CREATE INDEX inv_instances_item ON inv_instances (item_id);

      -- New invitations sent, for pacing.
      CREATE TABLE inv_sends (at INTEGER NOT NULL);

      -- Regular events waiting to be created (the form's content, sealed).
      CREATE TABLE inv_regular (
        id TEXT PRIMARY KEY,
        sealed TEXT NOT NULL,
        status TEXT NOT NULL,               -- queued | created
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    // Travel info in the description (PLAN 6.1): a keyed hash of the line the copy carries, never the line.
    id: 'invitations/0002',
    sql: `
      ALTER TABLE inv_items ADD COLUMN travel_hash TEXT;
      ALTER TABLE inv_items ADD COLUMN travel_at INTEGER;
    `,
  },
  {
    // Duplicate guard (PLAN 2.3): keyed hashes of Luma/Partiful event links.
    id: 'invitations/0003',
    sql: `
      ALTER TABLE inv_items ADD COLUMN dup_hash TEXT;
      -- Links of real invitations in the main account (not our copies), from the last readback.
      CREATE TABLE inv_real_invites (link_hash TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
    `,
  },
];
