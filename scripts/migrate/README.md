# Calendar move: old account → new account

A one-off script that copies calendars from the old Google account to the new one. It runs on your PC. The old
account is only ever read: it signs in with read-only access, and the code refuses to write to it as well.

What it copies (set in `migrate.config.json`; copy `migrate.config.example.json` to it and fill in your calendar IDs, as the real file is git-ignored):

| From (old account) | To (new account) | What |
|---|---|---|
| Daily Agenda (main calendar) | main calendar | events overlapping December 2026 (Berlin time) |
| SPECIAL EVENTS | new calendar "SPECIAL EVENTS" | everything |
| Events | new calendar "Events" | everything |
| Travel (🤖) | new calendar "Travel (🤖)" | only blocks already over; the app recreates future ones |

- Events you made are created fresh, so the new account owns them. Events from other people become private
  copies, created like your own (Google refuses to import them): they won't get the organizer's later changes,
  carry no organizer or guests, and their description ends with "Organized by: <name or email>". The report lists them.
- Repeating series that already ended are skipped and listed. Series on the exclude list
  (`excludeSeriesTitles`: "old book club", "monthly choir") are not copied at all.
- Ongoing series are copied as series, then their changed and cancelled weeks are applied on top. A Daily Agenda
  series that touches December is copied whole, including its earlier weeks.
- Reminders, colour, busy/free, visibility, place, notes, all-day vs timed and time zones are carried over. No
  emails go out. Guests are never copied, so no copy lands in anyone else's calendar; instead the description
  ends with "Guests on the original: N" (the number only). The dry run lists those events.
- Not copied: attachments, Meet links, birthdays, working-location, out-of-office and focus-time entries, and
  other apps' hidden data on events. The dry run lists each one it finds.

## One-time setup

1. In Google Cloud Console (any project, ideally the one the app uses), enable the **Google Calendar API**.
2. **OAuth consent screen**: add both accounts as test users if the app is in Testing mode.
3. **Credentials → Create credentials → OAuth client ID → Application type: Desktop app**. You don't add a
   redirect URI: desktop clients accept `http://127.0.0.1:<any port>`, and the script listens there.
4. In this folder: `npm install`, copy `.env.example` to `.env`, and fill in the client ID and secret, both email
   addresses, and `MIGRATE_TOKEN_KEY` (get one with `npm run migrate -- keygen`).

In Testing mode, Google expires the sign-ins after 7 days. If that happens, run `auth` again.

## Commands

Run from `scripts/migrate/`:

- `npm run migrate -- auth`: opens the browser twice: first sign in as the **old** account (read-only), then as
  the **new** one. Google shows an "unverified app" warning: choose Advanced → continue. Tick every permission
  box. The script checks it got the right account each time. `--account=old` or `--account=new` redoes one.
- `npm run migrate -- dry-run`: reads everything and writes nothing. The report shows per calendar what would be
  created, copied privately or skipped, plus anything odd.
- `npm run migrate -- run`: does the copy, about 2 writes a second, and slows down when Google asks. If it stops
  for any reason, run it again: it continues where it left off and never copies twice.
- `npm run migrate -- verify`: compares counts per calendar and checks 20 random events field by field.

`--only=events,travel` limits any mode to some calendars.

Reports go to `reports/`, and progress and sign-ins to `.state/`. Both are git-ignored, because they contain
event titles. The terminal only shows counts.

## Tests

`npm test` runs everything against an in-memory fake Google; nothing touches the network.
