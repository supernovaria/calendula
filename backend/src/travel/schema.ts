import type { Migration } from '../brain/schema';

/**
 * The travel feature's tables. No titles (except the sealed upcoming-events cache for the UI), no event IDs, no plain addresses: events are
 * known by a keyed hash, blocks by a fingerprint of what was written, addresses are
 * sealed (home and trip addresses double-sealed), cache keys are keyed hashes.
 */
export const TRAVEL_MIGRATIONS: Migration[] = [
  {
    id: 'travel/0001',
    sql: `
      -- Settings, one row. The timezone lives in meta ('timezone'), shared with quiet hours.
      CREATE TABLE travel_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 1,
        home_sealed TEXT,                         -- double-sealed
        buffer_minutes INTEGER NOT NULL DEFAULT 5,
        return_home_window_s INTEGER NOT NULL DEFAULT 2700,
        min_home_dwell_minutes INTEGER NOT NULL DEFAULT 30,
        home_worth_ratio REAL NOT NULL DEFAULT 1.0,
        same_place_radius_m INTEGER NOT NULL DEFAULT 300,
        min_travel_minutes INTEGER NOT NULL DEFAULT 5,
        maybe_mode TEXT NOT NULL DEFAULT 'marked', -- off | same_as_yes | marked
        maybe_separate INTEGER NOT NULL DEFAULT 0, -- marked Maybe blocks go to "Travel (maybe)"
        calendars_sealed TEXT,                    -- JSON list of calendar IDs to read; null = ["primary"]
        travel_cal_sealed TEXT,                   -- the app-made "Travel (🤖)" calendar
        maybe_cal_sealed TEXT,                    -- the app-made "Travel (maybe)" calendar
        colour TEXT,                              -- #rrggbb or null
        colour_status TEXT,                       -- pending | applied | missing_scope | error
        maybe_colour TEXT,
        maybe_colour_status TEXT,
        rev INTEGER NOT NULL DEFAULT 1,           -- bumped on every change that moves blocks
        last_run_at INTEGER,
        updated_at INTEGER
      );
      INSERT INTO travel_settings (id) VALUES (1);

      -- Trips (temporary home address) and pauses (no travel blocks). Soft delete.
      CREATE TABLE travel_periods (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,                       -- trip | pause
        start_date TEXT NOT NULL,                 -- YYYY-MM-DD
        end_date TEXT NOT NULL,                   -- inclusive
        start_time TEXT,                          -- HH:MM on start_date
        end_time TEXT,                            -- HH:MM on end_date
        address_sealed TEXT,                      -- trips only, double-sealed
        label_sealed TEXT,
        created_at INTEGER NOT NULL,
        deleted_at INTEGER
      );

      -- One row per event with travel blocks (or tracked for them). Only hashes and times.
      CREATE TABLE travel_blocks (
        event_key TEXT PRIMARY KEY,               -- lookupHash('travel-event', calendarId|eventId)
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        slot TEXT,                                -- main | maybe: which calendar holds the blocks
        out_fp TEXT,                              -- fingerprint of the written outbound block, null = none
        ret_fp TEXT,                              -- same for the return-home block
        departure_ms INTEGER,
        rev INTEGER NOT NULL,
        error_code TEXT,
        checked_at INTEGER NOT NULL,
        fresh_at INTEGER                          -- last day-of re-check on fresh transit data
      );
      CREATE INDEX travel_blocks_start ON travel_blocks (start_ms);

      -- Accepted invitations ("going"), to notice when one moves or is cancelled (PLAN 6.4).
      CREATE TABLE travel_going (
        event_key TEXT PRIMARY KEY,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        place_hash TEXT
      );

      -- Geocodes (30 days) and travel times (7 days). Keys are keyed hashes, values sealed.
      CREATE TABLE travel_geo_cache (
        key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,                       -- geocode | route
        value_sealed TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX travel_geo_cache_expiry ON travel_geo_cache (expires_at);
    `,
  },
  {
    id: 'travel/0002',
    sql: `
      -- The main account's calendar list, for the travel calendars picker (sealed; refreshed by a job).
      CREATE TABLE travel_main_calendars (
        ref_hash TEXT PRIMARY KEY,
        id_sealed TEXT NOT NULL,
        name_sealed TEXT,
        is_primary INTEGER NOT NULL DEFAULT 0,
        seen_at INTEGER NOT NULL
      );
    `,
  },
  {
    id: 'travel/0003',
    sql: `
      -- Trips (an event that is itself a journey): arrive this many minutes early, per kind.
      ALTER TABLE travel_settings ADD COLUMN trip_buffer_train INTEGER NOT NULL DEFAULT 25;
      ALTER TABLE travel_settings ADD COLUMN trip_buffer_plane INTEGER NOT NULL DEFAULT 100;
      ALTER TABLE travel_settings ADD COLUMN trip_buffer_bus INTEGER NOT NULL DEFAULT 25;
      ALTER TABLE travel_settings ADD COLUMN trip_buffer_ferry INTEGER NOT NULL DEFAULT 25;
      ALTER TABLE travel_settings ADD COLUMN trip_buffer_other INTEGER NOT NULL DEFAULT 25;
      -- After a trip, the next event starts from its arrival place only within this many hours (0 = never).
      ALTER TABLE travel_settings ADD COLUMN trip_arrival_hours INTEGER NOT NULL DEFAULT 12;
      -- Write that time as its own "Buffer" event.
      ALTER TABLE travel_settings ADD COLUMN trip_buffer_block INTEGER NOT NULL DEFAULT 1;
      -- The rules changed (DECISION_VERSION 5): blocks move, but that's no "leave time changed" push.
      UPDATE travel_settings SET rev = rev + 1;
      -- Fingerprint of the written buffer block, null = none.
      ALTER TABLE travel_blocks ADD COLUMN buf_fp TEXT;

      -- Per-event choices from the UI (one_way or skip; auto is the absence of a row). Purged once the event has passed.
      CREATE TABLE travel_overrides (
        event_key TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- The UI's list of upcoming events (title, category, block times, reasons), sealed as one
      -- value per event. Like the invitations cache (PLAN 3.1): purged once the event has passed
      -- or left the window.
      CREATE TABLE travel_upcoming (
        event_key TEXT PRIMARY KEY,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        view_sealed TEXT NOT NULL,
        seen_at INTEGER NOT NULL
      );
      CREATE INDEX travel_upcoming_start ON travel_upcoming (start_ms);
    `,
  },
  {
    // Deployed migrations are never edited (the live DB won't rerun them): add a new one.
    id: 'travel/0004',
    sql: `
      -- A trip back within this many days of a trip out makes a round trip: away in between (0 = never).
      ALTER TABLE travel_settings ADD COLUMN trip_pair_days INTEGER NOT NULL DEFAULT 21;
    `,
  },
  {
    id: 'travel/0005',
    sql: `
      -- How you get around: transit | drive | bicycle | walk | fastest (the quickest of the four per journey).
      ALTER TABLE travel_settings ADD COLUMN travel_mode TEXT NOT NULL DEFAULT 'transit';
      -- With 'fastest', walking still wins when it's at most this many minutes slower.
      ALTER TABLE travel_settings ADD COLUMN walk_slack_minutes INTEGER NOT NULL DEFAULT 10;
      -- Block titles now start with the mode's emoji (DECISION_VERSION 6): every block is
      -- rewritten once, and that's no "leave time changed" push.
      UPDATE travel_settings SET rev = rev + 1;
    `,
  },
  {
    id: 'travel/0006',
    sql: `
      -- Work: an address for work events without a place (double-sealed, like home), the
      -- calendars whose events are work (sealed JSON list, also read for travel) and the
      -- title keywords that mark an event as work (sealed JSON list). Null = none.
      ALTER TABLE travel_settings ADD COLUMN work_sealed TEXT;
      ALTER TABLE travel_settings ADD COLUMN work_calendars_sealed TEXT;
      ALTER TABLE travel_settings ADD COLUMN work_keywords_sealed TEXT;
      -- Two events at the same place on the same day with a gap up to this long: you stay
      -- there (a lunch break at work). Longer gaps follow the usual going-home rules.
      ALTER TABLE travel_settings ADD COLUMN stay_gap_minutes INTEGER NOT NULL DEFAULT 120;
      -- Same-place gaps are now bounded (DECISION_VERSION 7): blocks move, but that's no
      -- "leave time changed" push.
      UPDATE travel_settings SET rev = rev + 1;
    `,
  },
  {
    id: 'travel/0007',
    sql: `
      -- How early to be for one trip (minutes, 0 = no buffer), set on the calendar page or by
      -- changing the Buffer event in Google Calendar. Purged once the trip has passed.
      CREATE TABLE travel_trip_buffers (
        event_key TEXT PRIMARY KEY,
        minutes INTEGER NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL
      );
      -- "Not needed" on a hint about a trip or time away.
      CREATE TABLE travel_quiet (event_key TEXT PRIMARY KEY, end_ms INTEGER NOT NULL);
      -- The length of the buffer block as written, to notice when you change it in Google Calendar.
      ALTER TABLE travel_blocks ADD COLUMN buf_minutes INTEGER;
      -- Between two trips you count as away only once you confirm it (DECISION_VERSION 8):
      -- blocks move, but that's no "leave time changed" push.
      UPDATE travel_settings SET rev = rev + 1;
    `,
  },
];
