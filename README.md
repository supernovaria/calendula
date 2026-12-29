# Calendula

A small helper for your Google Calendar that runs on your own free Cloudflare account. It does three
things, and you can use any of them alone:

- **Travel blocks.** For events with a place, it adds a block for getting there (and home again), timed with
  Google Maps: by public transport, car, bike, on foot, or whichever is fastest.
- **Invitations.** It watches calendars you follow from a second Google account and sends each event to your main
  calendar as an invitation, so only the ones you accept remind you.
- **A calendar page.** Your week to look at, and an editor for changing one event or fifty at once from the keyboard or by dragging.
  Everything saves to Google Calendar and can be undone for 7 days.

## Set up your own

Follow [`docs/SETUP.md`](docs/SETUP.md). If an AI agent such as Claude helps you, give it
[`docs/SETUP-FOR-CLAUDE.md`](docs/SETUP-FOR-CLAUDE.md) too.

## What's in here

- `backend/`: the Cloudflare Worker (API, Google sign-in, travel blocks, invitations). Its README is the developer
  reference.
- `frontend/`: the web app (Preact), served by the worker.
- `scripts/migrate/`: a one-off script that copies calendars from an old Google account to a new one.

## Licence

MIT: see [`LICENSE`](LICENSE).
