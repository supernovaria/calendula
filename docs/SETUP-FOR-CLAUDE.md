# Setup checklist for an AI agent

You're helping a person set up Calendula. [`SETUP.md`](SETUP.md) is their version: read it first, since
it explains what each step is for. This page splits the work by who can do it, and lists the problems an earlier
setup ran into.

Placeholders: `<your-worker>` is Calendula's host: the person's own domain (e.g. `calendula.example.com`, on the
same Cloudflare account), or the workers.dev address `calendar-helper.<subdomain>.workers.dev`; `<main>` and `<sender>` are the two
Google accounts' email addresses. Never write real addresses, keys or client IDs into the repository.

## Ask up front

The person may be away for hours at a time, so collect everything you'll need from them in one go:

- Which functions they want: travel blocks, invitations, or both. With only one, skip the other's steps (see
  "Only one of the two?" in `SETUP.md`): travel only needs no sender; invitations only needs no Maps key, no billing,
  and travel switched off.
- Which Google account is main and which is sender, and that both can sign in in Chrome (the sender in its own
  Chrome profile).
- That they have a Cloudflare account and a Google Cloud project with billing, or will create them (only they can).
- Their permission for you to work in the Google Cloud console, Google Calendar and Google Contacts through Claude in
  Chrome.
- Their home address, and which of the sender's calendars should become sources.

## A. What you can do alone, in a terminal

All commands run in `backend/` unless noted.

- [ ] In `frontend/`: `npm install`, then `npm run build`. The deploy serves the screens from `frontend/dist` and
  fails without them; rebuild before every deploy.
- [ ] `npm install`, then `npm test` and `npm run type-check`. Both must pass before you deploy.
- [ ] `npx wrangler login`. It opens a browser page the person (or you, through Chrome) approves once.
- [ ] Set `PUBLIC_ORIGIN = "https://<your-worker>"` in `wrangler.toml`. With the person's own domain, set the
  `routes` custom domain to the same host; with workers.dev only, remove the `routes` line. The worker redirects
  (308) every request on any other host to `PUBLIC_ORIGIN`, so the OAuth redirect URI only needs this host.
- [ ] Generate the encryption and push keys into a private backup file. `secrets.backup.local` is git-ignored (the
  `*.local` rule), and the `wx` flag refuses to overwrite an existing file, so an old `LOOKUP_KEY` can't be lost
  by running this twice:

  ```sh
  node -e "const c=require('crypto'),k=()=>c.randomBytes(32).toString('base64'),{publicKey:p,privateKey:q}=c.generateKeyPairSync('ec',{namedCurve:'P-256'}),j=p.export({format:'jwk'}),s={MASTER_KEYS:JSON.stringify({1:k()}),LOOKUP_KEY:k(),VAPID_PUBLIC_KEY:Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')]).toString('base64url'),VAPID_PRIVATE_KEY:q.export({format:'der',type:'pkcs8'}).toString('base64url')};require('fs').writeFileSync('secrets.backup.local',JSON.stringify(s,null,2),{flag:'wx'})"
  ```

- [ ] Set each secret from stdin, so the value never appears in the terminal or the transcript (bash; on Windows, Git Bash):

  ```sh
  for n in MASTER_KEYS LOOKUP_KEY VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY; do
    node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('secrets.backup.local','utf8'))[process.argv[1]])" $n | npx wrangler secret put $n
  done
  ```

  Do the same for `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_MAPS_API_KEY` once you have them (add them
  to the backup file first), for `VAPID_SUBJECT` (`mailto:<main>`), and for `ALLOWED_ACCOUNTS` (`<main>`).
- [ ] Tell the person to keep a second copy of `MASTER_KEYS` and `LOOKUP_KEY` outside this computer (a password
  manager). Losing `MASTER_KEYS` makes everything stored unreadable: both accounts must be relinked and settings entered again. Losing `LOOKUP_KEY` changes every derived event ID,
  so Calendula creates all its invitations and travel blocks again as duplicates.
- [ ] `npx wrangler deploy`. If it fails on the cron trigger, the account already has the free plan's 5: remove
  `[triggers]` from `wrangler.toml` and deploy again. The hourly cron is only a safety net.
- [ ] Migration (optional): in `scripts/migrate/`, `npm install`, `npm test`, fill `.env` from `.env.example`
  (`npm run migrate -- keygen` for the token key), then `auth`, `dry-run`, `run`, `verify`. See its README.

## B. What you can do through Claude in Chrome, with the person's permission

Google Cloud console:

- [ ] Turn on the Google Calendar API, Geocoding API and Routes API.
- [ ] Sign-in screen (Google Auth Platform): External, app name, contact email; publishing status **In production**,
  not Testing (in Testing, sign-ins expire after 7 days).
- [ ] OAuth client, type **Web application**, redirect URI `https://<your-worker>/auth/google/callback`.
- [ ] OAuth client, type **Desktop app**, for the migration script (no redirect URI needed).
- [ ] API key restricted to **Geocoding API** and **Routes API**. On an existing Maps key, add Routes API to its
  restrictions.
- [ ] Copy client IDs, secrets and the key straight into the backup file or `wrangler secret put`; don't echo them in
  chat.

Calendula, at `https://<your-worker>`:

- [ ] Sign in: choose **Sign in** on the landing page, as `<main>`. On "Google hasn't verified this app", choose
  **Go to … (unsafe)** (on some screens under **Advanced**): expected for a self-hosted app. Tick every permission box.
- [ ] Connect main: **Settings › Google accounts › Connect** for the main account.
- [ ] Lower the pace before connecting the sender: **Settings › Advanced › Pace**, to about 3 an hour.
- [ ] Connect sender: still signed in as `<main>`, **Connect** for the sender, and pick `<sender>` in Google's
  account chooser (the sender must be signed in to that browser too).
- [ ] **Sources** with the person: delete each one they don't want, then raise the pace again (default 30).
- [ ] Home address: **Travel › Where**.

If a screen misbehaves, the same steps exist as API calls, sent with `javascript_tool` from a tab open at
`https://<your-worker>` (requests must come from that origin): `POST /api/v1/connections/<role>/reconnect` with `{}`
(open the returned `url`), `PATCH /api/v1/invitations/config` `{"pace_per_hour": 3}`, `GET /api/v1/sources` and
`DELETE /api/v1/sources/:id`, `PATCH /api/v1/travel` `{"home_address": "…"}`.

Google:

- [ ] In the main account's Google Calendar settings: "Notify me only if I have responded Yes or Maybe" on, "Show
  declined events" off.
- [ ] In the main account's Google Contacts: add `<sender>`, so its invitations land in the calendar.

## C. What only the person can do

- Create the Google accounts, the Cloudflare account and the Google Cloud project.
- Enter passwords, passkeys and 2FA codes.
- Accept terms of service.
- Set up billing and enter payment details.
- Decide which calendars become sources, and confirm deletions.

## Gotchas from earlier setups

- **Narrow browser windows break Google's sites.** The Cloud console and Google Calendar can freeze or switch to a
  mobile layout in a narrow automated window. Resize the window first; prefer `find` and `read_page` over
  screenshots and clicks. Calendar settings may stay out of reach; hand those to the person.
- **API key restrictions:** after ticking APIs in the restriction dropdown, click the **OK** button inside the list,
  then **Save**; otherwise the selection isn't kept.
- **Connecting the sender** doesn't need `<sender>` on `ALLOWED_ACCOUNTS`: only signing in checks that list, and
  connecting happens from `<main>`'s signed-in session.
- **Invitations use `sendUpdates=externalOnly`.** With `none`, they never reach the guest's calendar. Don't
  "optimise" this.
- **Calendar colours** need the `calendar.calendarlist` scope on the main account; without it Google answers 401.
  The code asks for it; if the person unticks it on the consent screen, relink.
- **First scan of the sender:** every calendar the sender *subscribes to* becomes a source automatically. Review
  and delete unwanted ones straight away (deleted sources are never re-added), and keep the pace low until then.
- **Migration script:** other people's events can't be imported (Google answers
  `participantIsNeitherOrganizerNorAttendee`), so the script creates them as the person's own copies with an
  "Organized by" line. On Windows, renaming the state file can fail with `EPERM` while another process holds it;
  the script now retries.
