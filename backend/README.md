# calendar-helper backend

The backend of Calendula. (The plan and the interface spec, `docs/PLAN.md` and `docs/UI-SPEC.md`, are the
owner's local notes and aren't published; the API section below is the public reference.) Setup for people: `../docs/SETUP.md`; for an agent helping them:
`../docs/SETUP-FOR-CLAUDE.md`. This file is the developer reference.

```
npm install
npm test             # Node tests: node:sqlite stands in for the Durable Object's SQLite, test/fake-google.ts for Google
npm run type-check
```

## Layout

- `src/index.ts`: worker entry (fetch, hourly cron nudge); `src/front-door.ts` the routing: security headers on
  every response, robots.txt, `/api`, `/auth` and `/manifest.webmanifest` to the brain, everything else to the UI's
  static files (`ASSETS`).
- `src/brain/`: the brain. `brain.ts` is the Durable Object; `brain-core.ts` holds the logic (job queue ticks, sync
  checks, maintenance). `jobs.ts` queue with backoff and dead jobs, `features.ts` the plug-in interface,
  `trash.ts` soft delete with undoable side effects, `activity.ts` "What it did" and "Needs you".
- `src/google/`: Calendar client (budgeted, codes only in errors), sync-token change detection, derived-ID upsert.
- `src/auth/`: Google sign-in and account linking (PKCE, one-time state bound to the browser), sessions.
- `src/crypto/`: key ring (HKDF from `MASTER_KEYS` for sealing, from `LOOKUP_KEY` for hashes and IDs), sealing (AES-256-GCM, plus XChaCha20-Poly1305 for refresh
  tokens and the home address), keyed hashes and derived event IDs.
- `src/push/`: Web Push (RFC 8291 encryption, VAPID).
- `src/api/`: routes, error shape, reason codes (`reasons.ts`), appearance and the web app manifest (`appearance.ts`).
- `src/invitations/`: the invitation sender (PLAN 2.3), see below.
- `src/travel/`: travel blocks (step 5). `feature.ts` plugs into the brain (watches, jobs, `/travel` and
  `/periods` routes), `run.ts` is the engine (replan, day-of re-checks, cleanup, accepted-event changes),
  `eligibility.ts` the "only events you're going to" filter, `work.ts` which events are work, `maps.ts` Geocoding + Routes API with sealed caches,
  `summary.ts` `travelSummaryFor()` and the travel line for the invitations feature. The ported planner and leg rules are unchanged.
- `src/calendar/`: the calendar page. `view.ts` reads the shown weeks, `edit.ts` changes events, `history.ts` keeps
  what changed for undo, `routes.ts` the API, see below.
- `src/push/notify.ts`: the `notifications` feature: kinds, leave-time threshold, quiet hours, push outbox, health pushes.

### Overview: status and "Check now"

- `GET /api/v1/status` → `{ connections, errors, needs_you, queue_depth, next_run_at, pending }`. `pending` is
  `{kind: "check", since}` while a requested check still has jobs due now (queued or running; paced or backed-off
  jobs due later don't count), else null.
- `POST /api/v1/check` (session, same-origin like every change) → 202 `{ pending: {kind: "check", since} }`. Queues,
  due now: a change check of every watched calendar (halted ones excepted), a reconcile, a sync of every enabled
  invitations source (iCal links too; each sync queues the relay) and the readback. At most once per 30 s: a press
  within that answers the current `pending` (null if that check already finished) and queues nothing. Poll
  `/status` until `pending` is null. Features add their own work through `onCheckNow`.

### Linking Google accounts

- `GET /auth/google/start` is for `role=signin` only. Linking `main` or `sender` starts with
  `POST /api/v1/connections/:role/reconnect` (also for the first link; the needs-you `reconnect` action does the
  same). It answers `{ url }` (Google's consent page) and sets the flow cookie; the app then navigates to `url`.
- A reconnect preselects the account already linked and refuses another one (callback redirects to
  `/settings?auth_error=different_account`). To switch to a different account, send `{ "replace": true }`; on
  success that role's change-detection state is dropped and starts over for the new account.

### Travel blocks in short

- A change in a watched calendar (default `primary`, setting `calendars`, at most 8) queues a replan; it also runs every 6 h.
- `GET /api/v1/connections/main/calendars` → `{ calendars: [{id, name, primary}], as_of, pending }` for the
  picker, from a sealed copy a job refreshes (the primary calendar's `id` is `"primary"`, as in the setting). With
  no copy yet it answers `calendars: []` and `pending: {kind: "refresh", since}`; poll until `pending` is null.
  The replan reads the next 14 days (recurring events expanded), plans, and writes blocks under derived IDs into
  the app-made "Travel (🤖)" calendar (marked Maybe blocks optionally into "Travel (maybe)"). Only a fingerprint
  per block is stored, so an unchanged run writes nothing and a run cut short by the budget resumes next tick.
- Re-checks run 180 and 90 minutes before each event; the 90-minute one asks Routes again if its data is older than
  30 minutes. A leave time that moves by more than the threshold (default 10 min) sends a push, unless the event
  itself moved or a setting changed.
- A block deleted by hand in Google comes back only when something about it changes (the event, a setting, the
  travel time); the backend doesn't re-read its own calendar.
- Needs-you kinds added: `travel_time_not_found {reason: no_route|geocode_failed, which?, event_start?}`
  (`event_start` ISO 8601 with the installation's offset; absent with `which: origin`, which covers all events), `travel_failed {reason, http?, api?,
  detail?}` (Google refused a lookup or write for one event), `travel_calendar_unreadable {http}`.
  Notification kinds: `leave_time_changed`, `going_changed {change: moved|place_changed|cancelled}`.
- `GET/PATCH /api/v1/travel` `colour` and `maybe_colour`: any `#rrggbb` (stored lowercase; null clears), set on
  the calendar with calendarList.patch `colorRgbFormat` (text black or white, whichever reads better). The view
  answers `{value, status: pending|applied|missing_scope|error}`.
- Activity `travel_blocks`: counts `{created, updated, removed, errors, skipped_*, pushed}`, params `{recheck?,
  event_start?}`.
- **Travel modes** (`travel_mode`, `src/travel/maps.ts`): `transit` (default), `drive`, `bicycle`, `walk`, or
  `fastest`: per journey (each leg on its own) the quickest of the four, except that walking wins when it's at most
  `walk_slack_minutes` slower (integer 0–60, default 10). A mode Google can't route (empty `routes`; for cycling
  and walking also a 400) is left out; none at all is `no_route`. A fixed mode that finds nothing falls back to a
  driving estimate ×1.33 (`FALLBACK:` titles), as transit always did; `drive` itself has no fallback. Only transit
  is asked with a time (`arrivalTime`/`departureTime`) and re-asked for the 90-minute fresh check; driving
  (`TRAFFIC_UNAWARE`), cycling and walking are asked without one and cached 7 days per place pair. `fastest` asks
  at most four lookups per leg, fewer when one can't change the pick (a mode is skipped when even its top speed
  over the straight-line distance couldn't win; a walk short enough for the slack is asked first and then wins
  alone). Cycling and walking are beta at Google: their blocks carry Google's warning in the description.
  `TWO_WHEELER` isn't used (not available in Germany, billed as Enterprise).
- **Block titles** start with the emoji of the mode their time is for: 🚋 transit, 🚕 drive (also every
  `FALLBACK:` block), 🚲 bicycle, 🚶 walk, then `Maybe · ` for a marked Maybe, then `Leave for <title>`,
  `Return home from <title>` or `FALLBACK: Travel to <title>`. `Buffer · <title>` blocks have no emoji. Blocks
  are recognised by their hidden `extendedProperties.private.ch_feature` and addressed by derived IDs (`<key>|out`,
  `|ret`, `|buf`), never by title, so a retitle patches them in place and the 🚋 (also a train emoji) never makes
  one of them a trip. Migration `travel/0005` adds `travel_mode` and `walk_slack_minutes` and bumps `rev` (the
  rewritten titles send no "leave time changed" push).
- **Trips** (`src/travel/trip.ts`): an event whose title starts with a transport emoji or has an arrow between
  two places (`→ -> ⇒ ⟶ ➔`) is a trip (category `train|plane|bus|ferry|other`; arrow only: `other`). Its block
  arrives `trip_buffers[category]` minutes before it starts instead of `buffer_minutes`; with
  `trip_buffer_block` on, that time is its own busy event `Buffer · <title>` (derived ID `<key>|buf`, Maybe rules
  as the other blocks). No return block after a trip; the next event starts from the text after the arrow
  (emojis and trailing details like `(ICE 123)`, `| seat 4`, ` - Wagen 5` stripped), but only when it starts
  within `trip_arrival_hours` of the trip's end (default 12, 0 = never; later it starts from the effective home),
  and unless that place is the effective home (then from home) or can't be geocoded (then the gap is decided as
  usual). The same goes for a one-way event's place.
- **Round trips** (`src/travel/trip-pairs.ts`): two trips with no trip between them pair when the second departs
  from where the first arrives (normalized names equal, or geocoded within `same_place_radius_m`, at least 1 km),
  starts within `trip_pair_days` (default 21, 0 = never) of the first's end, and the first takes you away (arrives
  farther from home than it departs). The second gets no outbound block (reason `round_trip`), only its buffer.
  Being away in between is only suggested (needs-you `trip_away_unconfirmed {event_start, event_back, event_ref}`):
  blocks start from home until a time away covers it.
- **One trip's own buffer**: `travel_trip_buffers`, set from the calendar page or by changing the buffer event in
  Google Calendar, which the next run adopts instead of resetting (`adoptBufferEdits`). Migration `travel/0007`. Runs
  read back `max(1 day, trip_pair_days)` so a trip out in the past still counts (day-of re-checks too).
- Notes keywords (any case, `#` optional, anywhere in the description): `one-way`, `oneway`, `one way`,
  `no return`, `no way back` → no return block and the next event starts from this one's place; `no travel`,
  `notravel`, `skip travel` → no blocks, and the event doesn't take part in chaining. Order: override from the
  app → keyword → detection.
- `GET/PATCH /api/v1/travel` also has `trip_buffers` `{train, plane, bus, ferry, other}` (minutes, integers
  0–600, defaults 25/100/25/25/25; PATCH takes any subset, an unknown key is 400 `field: "trip_buffers"`),
  `trip_buffer_block` (boolean, default true), `trip_arrival_hours` (integer 0–168, default 12), `trip_pair_days` (integer 0–60, default 21), `travel_mode` (`transit|drive|bicycle|walk|fastest`, default
  `transit`; anything else 400 `field: "travel_mode"`), `walk_slack_minutes` (integer 0–60, default 10) and,
  read-only, `trip_emoji` (the emoji per category, for the help page) and `mode_emoji` (`{transit: "🚋", drive:
  "🚕", bicycle: "🚲", walk: "🚶"}`). Migration `travel/0003` adds them, `travel_blocks.buf_fp`, `travel_overrides`, `travel_upcoming`, and
  bumps `rev` so the shifted blocks send no "leave time changed" push.
- `GET /api/v1/travel/upcoming` → `{ events, last_run_at, pending }`: events of the next 14 days that have, or
  could have, blocks (eligible, paused, or skipped by keyword or override; not online, declined etc.), as of the
  last run. Each: `{key, start, end, title, category, arrival, maybe, override: auto|one_way|skip, decided_by:
  override|keyword|detected|null, blocks: {outbound, buffer, return} (each {start, end} or null), reasons:
  {outbound, return}, mode, modes: {outbound, return}}`. `mode` is the mode the outbound block's time is for
  (else the return block's; `transit|drive|bicycle|walk`, `drive` for a fallback), null when there's no block;
  `modes` per leg. Times ISO 8601 with the installation's offset. `reasons` is null where a block was made;
  otherwise a reason code: `same_place`, `too_short`, `geocode_failed`, `no_route`, `google_error`, … for the
  leg; `round_trip` for the outbound only; `chained`, `stay`, `trip`, `one_way`, `return_off` for the return only; `paused`, `skipped_by_you`,
  `no_travel_keyword` for both. Kept in `travel_upcoming` (sealed per event, purged when the event has passed or
  a full replan no longer sees it), the same exception as the invitations cache (PLAN 3.1).
- **Work** (`src/travel/work.ts`): an event is work when it's in one of `work_calendars` or its title starts
  with one of `work_keywords` (any case; leading spaces and emoji skipped unless the keyword is itself an emoji;
  a keyword ending in a letter or digit must end a word, so `Work` doesn't match "Workshop"). A work event
  without a place gets `work_address`; one with its own place keeps it, unless no map finds that place (a
  meeting room's name), then it's at the work address too. A work event with no place but a video call
  (`hangoutLink`, or a `video` entry point in `conferenceData`) is an online meeting: no travel. Work calendars are read and watched like travel
  calendars (`calendars` and `work_calendars` together at most 8; over that is 400 on the field being set).
  Online work events stay online. Upcoming events carry `work` and `at_work_address` (booleans).
- **Staying at one place** (`stay_gap_minutes`, `decideGap`): two consecutive events at the same place (same
  normalized address or within `same_place_radius_m`) on the same local day, at most `stay_gap_minutes` apart,
  chain: no return before the gap, no outbound after it (return reason `stay`, outbound `same_place`). A
  longer or overnight gap at one place goes through the usual rule (`min_home_minutes`, `home_worth_ratio`,
  direct time 0). Before DECISION_VERSION 7 the same place chained whatever the gap, even days apart.
- `GET/PATCH /api/v1/travel` work fields: `work_address` (string up to 300 characters or null; `""` clears it;
  double-sealed like home), `work_calendars` (calendar IDs from `/connections/main/calendars`, default `[]`),
  `work_keywords` (strings, at most 20 of 1–40 characters, stored trimmed without duplicates in any case,
  default `[]`), `stay_gap_minutes` (integer 0–480, default 120). Lists are sealed. Each change bumps `rev`
  and queues a replan; an invalid value is 400 with that `field`. Migration `travel/0006` adds them and
  bumps `rev`.
- `PUT /api/v1/travel/upcoming/:key/override` `{mode: "auto"|"one_way"|"skip"}` → `{key, override, pending}`;
  404 for a key not in the list, 400 `field: "mode"`. Wins over keywords and detection; `auto` deletes the
  override. Queues a replan and bumps `rev`; poll `/travel/upcoming` until `pending` is null. Overrides are
  purged once their event has passed.

### Calendar page

All under `/api/v1/calendar`, session needed. Edits go to the main account's Google Calendar; nothing about an event
is stored except the sealed before and after of each edit, for 7 days.

- `GET /range?from&to[&fresh=1]` (ms) → `{ events, errors, sender, calendars }`. Named "range" because content
  blockers drop some calendar-like paths.
- `POST /edits` `{entry, session, label, notify, ops}` with up to 12 ops (`patch`, `series`, `move`, `delete`,
  `create`) → `{ results, entry }`, one result per op. Ops of one user action share the `entry` id across requests.
  An op with an older `etag` than Google's fails with `changed`, so newer changes are never overwritten. Guests are
  emailed only with `notify`.
- Moving a whole series keeps the weeks changed or deleted on their own (`weeks.ts`), which Google would drop: read
  before, put back after, the rest of a long list by the job `calendar.weeks`.
- `GET /history`; `POST /history/:id/undo|redo` → `{ entry, remaining, stopped }`, repeated while `remaining` > 0.
  Events changed since in Google Calendar are left alone and counted in `skipped`.
- `GET /drafts`, `PUT|DELETE /drafts/:id`: unfinished events, not in Google yet. `GET|PATCH /prefs`: view settings.
- `PUT /travel/:key` `{mode?, buffer?, quiet?}`: one event's travel blocks, buffer, and whether to stop suggesting.

### Activity: `event_start`

An activity entry about a single event carries `event_start` in its params (ISO 8601 with the installation's
offset, the event's start; a series: its first occurrence): always on `maybe_converted`; on `travel_blocks` when the
blocks of exactly one event were written or removed (and no errors); on `invitations_sent` and
`duplicate_withdrawn` when the entry covers exactly one event. Entries covering several stay counts only.

## How travel blocks decide (for the help page)

Plain-language text for the app's help page. Keep it in step with the rules above.

**When you get travel blocks.** Calendula adds a block before each event you're going to that has a real place:
your own events, and invitations you said Yes to. It leaves out online meetings, all-day events, events shown as
free, and invitations you declined or haven't answered. The block starts when you need to leave and ends when you
arrive, with a few minutes to spare (the buffer, 5 minutes unless you change it).

**How you get there.** You choose how Calendula times your journeys:

- 🚋 **Public transport** (the default), 🚕 **Car**, 🚲 **Bike** or 🚶 **On foot**: every journey is timed that way.
  If Google finds no way to do a journey like that, Calendula times it by car, adds a third to be safe, and
  writes "FALLBACK" in the block's title so you know to check.
- **Fastest**: for each journey Calendula compares all four and takes the quickest. Walking gets a head start:
  if walking is at most 10 minutes slower than the quickest (you can change this), you walk. Getting there and
  getting home are decided separately, so you might take the tram there and cycle back.

Each block's title starts with the emoji of how you're going, for example "🚲 Leave for Dinner" or "🚶 Return home
from Dinner". Walking and cycling routes come from Google, which still calls them a test version: pavements or
bike paths may be missing, so the block says so.

**Going home or staying out.** After an event you get a "Return home" block, unless your next event is close
in time. Then you go straight on, and the next block starts where you are. Calendula only sends you home in
between when you'd have a real stay at home, not just ten minutes before leaving again.

**Staying at one place.** When two events on the same day are at the same place, with a short gap between them
(2 hours at most, unless you change it), you stay there: no block home and back, like a lunch break between two
work meetings. If the gap is longer, Calendula sends you home only if it's worth it, as above.

**Work.** Give Calendula your work address, and tell it which events are work: the ones in your work calendars,
or the ones whose title starts with a word you choose, such as "Work" or 💼. A work event without a place gets
your work address. If you write a different place in the event, that place wins (unless it's something no map
finds, like a meeting room's name: then it's your work address too). A work event with no place but a video
call (a Meet link, say) counts as an online meeting, so it gets no travel. Calendula reads your work calendars as
well, even if they aren't among your travel calendars.

**Trips.** Some events are a journey themselves, like "🚆 FlixTrain Berlin Südkreuz → Hamburg Hbf". Calendula
spots them on its own, with nothing to type:

- the title starts with a transport emoji: 🚆 🚄 🚅 🚂 🚈 🚇 🚊 🚝 🚞 🚃 🚋 (train), ✈️ 🛫 🛬 🛩️ (plane),
  🚌 🚍 🚎 🚐 (bus), ⛴️ 🛳️ 🚢 ⛵ (ferry), or
- the title has an arrow between two places: → or -> (also ⇒ ⟶ ➔). For example "Berlin -> Leipzig".

For a trip you get a block to the station or airport (the event's place), arriving early enough to catch it:
25 minutes before a train, bus or ferry, 100 minutes before a flight. You can change each of these. That spare
time shows as its own small "Buffer" event, unless you turn that off. There's no "Return home" block after a
trip. If your next event begins within 12 hours of arriving (you can change this), it starts from where the
trip arrives, the place after the arrow ("Hamburg Hbf"). If it's later than that, or the place is your home, it
starts from home as usual (or from where you're staying, if you've added a time away).

**A round trip.** Say you take "🚆 Berlin Südkreuz → Hamburg Hbf" on the 26th and "🚆 Hamburg Hbf → Berlin
Südkreuz" on the 31st. Calendula sees that the second trip leaves from where the first one arrived, so you're away
in between. The trip back gets no block from home, only its buffer. Events in Hamburg start from Hamburg Hbf,
and their "Return home" blocks take you back there. After the trip back, your next event starts from Berlin
Südkreuz if it's within 12 hours, and from home after that. This works when the trip back is within 21 days
(you can change this) and there's no other trip in between.

**Your choice per event.** In the list of upcoming events you can set each one to:

- **Auto**: Calendula decides, as described here.
- **One way**: no "Return home" block; your next event starts from this one's place if it begins within 12
  hours.
- **Skip**: no travel blocks for this event.

**Or write it in the event's notes.** If you'd rather do it in your calendar, add one of these words anywhere in
the event's notes (description). Capitals don't matter, and a # in front is fine:

- one way: "one-way", "oneway", "one way", "no return", "no way back"
- skip: "no travel", "notravel", "skip travel"

A choice you make in the app wins over words in the notes.

**Maybe answers.** For invitations you answered Maybe, pick one:

- **Marked** (default): you get blocks, but they show as free and their title starts with "Maybe ·". They can go
  to their own "Travel (maybe)" calendar with its own colour.
- **Same as Yes**: normal blocks.
- **Off**: no blocks.

**Away from home and pauses.** When you add a time away with an address (or an all-day event called "Travel: …"),
blocks start from there instead of your home for those days. During a pause there are no blocks at all.

## Web UI (Calendula)

- The worker serves `../frontend/dist` (Workers static assets, `[assets]` in `wrangler.toml`, `run_worker_first`):
  `/api/*`, `/auth/*`, `/manifest.webmanifest` and `/robots.txt` are the worker's; every other path goes to
  `env.ASSETS`, unknown ones get `index.html` (`single-page-application`). Static files get the same security
  headers as the API (CSP includes `font-src 'self'`, `img-src 'self' data:`, `manifest-src 'self'`,
  `worker-src 'self'` for `/sw.js`; `X-Robots-Tag: noindex, nofollow`).
- **Build the frontend first.** `wrangler deploy` (also `--dry-run`) stops with "The directory specified by the
  "assets.directory" field in your configuration file does not exist" when `../frontend/dist` is missing. Tests
  don't need it: without the binding the worker answers 404 for UI paths.
- `GET/PATCH /api/v1/appearance` → `{ theme, mode }` (session needed). `theme`: `nova`, `geisha-girl` (default),
  `pink-surprise`, `sunset-buff`, `citrus-cocktail`, `greenheart-orange`, `snow-princess-slate`; `mode`: `auto`
  (default), `light`, `dark`. PATCH takes either or both; a bad value answers 400
  `{error: {code: "invalid", field: "theme"|"mode"|"body"}}`. One row in the core table `appearance` (core/0004).
- `GET /manifest.webmanifest`, no session: name and short name "Calendula", `start_url` `/overview`, `scope` `/`,
  `display` `standalone`, icons `/icons/<theme>-192.png`, `-512.png`, `-maskable-512.png` (purpose `maskable`),
  `theme_color` = `background_color` = `#f6f6f7` for `light` and `auto`, `#0d0d0f` for `dark` (same for every
  theme). `application/manifest+json`, `Cache-Control: max-age=300`. Reveals only the theme and its colours.

## Push payloads

What the service worker receives (the decrypted push body is JSON). Every payload has `kind`; the other fields
come from the `notify()` callers (`src/travel/run.ts`, `src/push/notify.ts`) and the test route (`src/api/routes.ts`).
Times are ISO 8601 strings in UTC (`2026-12-21T14:30:00.000Z`). No titles, places or emails are ever sent; the
page fetches details after the click. Kinds can be switched off in `/api/v1/notifications` and quiet hours hold
them back (`test` is sent at once).

| kind | fields besides `kind` (all present unless marked optional) | sent when | suggested click target |
|---|---|---|---|
| `leave_time_changed` | `event_start` string, `old_leave` string, `new_leave` string | a re-check moves the leave time of a future event by more than the threshold (not when the event moved or a setting changed); dropped if still waiting at `new_leave` | `/travel` |
| `going_changed` | `change` `"moved"`\|`"place_changed"`\|`"cancelled"`, `event_start` string (for `cancelled`: the start it had); only with `moved`/`place_changed`: `old_start` string, `place_changed` boolean (true also when `change` is `moved` and the place changed too) | an accepted invitation in a watched calendar moves, changes place or is cancelled; dropped if still waiting at the event's end | `/overview` |
| `health` | `problem` `"connection_broken"`\|`"source_stale"`\|`"source_error"`\|`"job_failed"`, `needs_you_id` string; optional, by problem: `role` `"main"`\|`"sender"` (connection_broken), `source_id` string (source_error, source_stale), `code` string (source_error, job_failed), `job_kind` string (job_failed), `http` number (allowed, but no item sets it today) | a new needs-you item of that kind, once per item (not for failed `notifications.*` jobs) | connection_broken: `/settings`; source_error, source_stale: `/sources/:source_id`; job_failed: `/overview` (its needs-you item) |
| `test` | none | `POST /api/v1/push/test` | `/settings` |

`needs_you` is a notification kind in the settings list, but nothing sends a push of that kind yet.

## Invitations (step 4)

Sources are a sender calendar, an iCal link, or the main account's "Maybe" calendar. For each source event in the
source's horizon that passes its rules, the sender account keeps a copy on its relay calendar that invites the main
account (`sendUpdates=externalOnly`: no email to Google accounts, and unlike `none` the invitation still lands in the main calendar (tested live 2026-12-21), derived event ID, marked in `extendedProperties.private`).

- Jobs: `scan` (sender calendar list every 6 h: auto-add, adopt "Optional", make "Maybe"), `sync_source` (read a
  source, decide per event), `relay` (create paced / patch only changed fields / cancel), `readback` (answers from
  the main account's expanded events), `maybe_confirm` (delete a Maybe original once its invitation is in the main
  calendar), `cancel_source` (delete side effect, 60 s), `answer` (undo decline), `regular_event`, `daily`.
- First read of the sender's list adds only subscribed calendars (not ones it owns, so Daily Agenda etc. stay out);
  later reads add any new calendar. Deleted sources are remembered and never auto-added again. Replacing the
  sender account starts over as a first read (and forgets its Optional calendar); replacing main finds or makes
  the Maybe calendar again, and travel blocks start over in the new account.
- An event Google refuses for good (400) shows as filtered with reason `google_error`; the rest of the source goes on.
- Push: at most 10 devices (the oldest subscription goes). A job that uses a whole tick's budget 30 ticks in a row
  without finishing dies with `budget_exhausted` (a `job_failed` needs-you item) instead of looping.
- Settings with defaults, `GET/PATCH /api/v1/invitations/config`: `relay_calendar` ("primary"), `landing_calendar`
  ("primary"; change after the step 2 test), `invite_address` (null = main account), `timezone`, `pace_per_hour` (30).
  `GET /api/v1/connections` answers `invitations_land` = `landing_calendar` (`"primary"` by default; null only
  without the invitations feature).
- For the UI: activity kinds `source_added {auto, kind, source_id}`, `invitations_sent` (counts created/updated/
  cancelled), `maybe_converted {source_id, event_start}`, `regular_event_created`; needs-you kind `maybe_has_guests {source_id, event_id, event_start}`
  (`event_start` ISO 8601 with the installation's offset; follows the event if it moves while open)
  with actions `convert-anyway` and `dismiss`. Source health codes: `source_unavailable`, `ical_fetch_failed`,
  `ical_too_large`, `ical_invalid`, `google_error`. `GET /api/v1/sources/:id/events` states: `invited`, `going`, `maybe`,
  `declined`, `filtered`, `waiting`, `withdrawn_duplicate`, and `deleting` (a Maybe-calendar original still being
  removed after its invitation landed; also a `?state=` filter). Template delete in use: 409 `conflict {count}`; the default
  template: 409 `conflict {count: 0, reason: "is_default"}`.
- Only the cache in `inv_items.cache_sealed` holds titles (sealed), purged once an event has passed or left the
  window. Copies carry the event's link (from the iCal URL or the first link in the description), never the
  description itself.

## Step 6 extras

- **Travel line** (PLAN 6.1, `invitations/travel-info.ts`): with the rule `add_travel_info` on (default template:
  on; an existing default template was switched on once), a single event's copy gets a second description line,
  e.g. `≈ 32 min by transit from home · clashes with: Work` (the mode as `travel_mode` picks it: `by transit`, `by car`,
  `by bike`, `on foot`, or e.g. `by bike (estimated from driving)` for a fallback; clashes: events you're going to in the travel
  calendars, at most two titles, then `+N more`). No line when travel is off, there's no home address or the
  lookup fails; only clashes for online or placeless events; none for series and all-day events. Computed when the
  relay writes a copy, and refreshed by the job `travel_info`: 2 minutes after a change in the travel calendars
  (one read shared by all copies), after a rule switch, and otherwise at most daily. Only the description is
  patched, only when the line changed. Stored: a keyed hash of the line (`inv_items.travel_hash`, `travel_at`).
- **Health push** (PLAN 6.8): each new needs-you item of kind `connection_broken`, `source_stale`, `source_error`
  or `job_failed` sends one push of kind `health` (`{problem, needs_you_id, role?, code?, job_kind?, source_id?,
  http?}`, no titles or emails), unless resolved first. A job that dies again under the same key updates its item
  and doesn't push again. Needs-you kinds added: `source_error {source_id, code, since}` (a lasting read failure new for
  the source: `source_unavailable`, `ical_too_large`, `ical_invalid`, a permanent `ical_fetch_failed`) and
  `source_stale {source_id, since}` (no good read for 2 days, raised once per spell by the daily job); `since`, ISO
  8601 with the installation's offset, is when the failure began (`source_error`) or the last good read, else when
  the source was added (`source_stale`). Health pushes don't carry `since`; both resolve on the
  next good read; action `dismiss`.
- **Duplicate guard** (PLAN 2.3, `invitations/dup.ts`): the readback (no extra request) also collects real
  invitations in the landing calendar: organizer neither you nor the sender, not our copy, with a Luma
  (`lu.ma`, `luma.com`) or Partiful (`partiful.com/e/…`) event link in the location or description. A source event
  with the same normalized link on the same local day (place, iCal URL or description; a Luma `evt-…` link wins over
  a slug, which can be a group's page; compared as keyed hashes; series aren't matched) has its copy withdrawn:
  state `withdrawn_duplicate`, reason `duplicate_withdrawn`, activity `duplicate_withdrawn {source_id, event_start?}` with
  `counts.events`. When the real invitation goes, the copy comes back. "Invite anyway" overrides it.
- Migrations: `invitations/0002` (`travel_hash`, `travel_at`), `invitations/0003` (`dup_hash`, table
  `inv_real_invites`).

## Secrets

Set with `wrangler secret put`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MASTER_KEYS`
(`{"1":"<base64 of 32 random bytes>"}`; rotate by adding version 2, later dropping 1), `LOOKUP_KEY` (base64 of
32 random bytes, separate from `MASTER_KEYS`; keyed hashes and Google event IDs are derived from it, so set it once
and never change it), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
`GOOGLE_MAPS_API_KEY` (Geocoding API and Routes API enabled on it; restrict the key to those two APIs).
`PUBLIC_ORIGIN` is a var in `wrangler.toml`: your own domain (set as a custom domain in `routes`), or the
workers.dev address. It is the app's only origin: the OAuth redirect URI and the Origin check use it, and the
front door answers a request on any other host (e.g. workers.dev once a custom domain is set) with a 308 to the
same path there. `VAPID_SUBJECT` is a contact for push services (`mailto:`, or an `https:` URL on that origin). `ALLOWED_ACCOUNTS` can be a var there too, but a secret keeps email
addresses out of the repository. Changing it ends the sessions of accounts taken off the list.

The cron in `wrangler.toml` is an hourly safety net; the brain keeps its own alarms. Cloudflare's free plan allows 5
cron triggers per account, so drop `[triggers]` if the account has none left.
