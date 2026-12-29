# Calendula: read this first

A Google Calendar helper: a Cloudflare Worker (`backend/`) that serves a Preact web app (`frontend/`).

- **Public repo.** No real names, addresses, calendar names or account details in code, tests, comments or commits.
- **Where things are written down:** `backend/README.md` (API, how travel blocks decide), `frontend/README.md` (mock
  mode, builds), `docs/SETUP.md` (setting it up). `docs/UI-DESIGN.md` and `docs/UI-SPEC.md` hold the design rules; they
  are local notes, git-ignored, and may be missing in a fresh clone or worktree. Read them before changing the UI.
- **Try it without an account:** `npm run dev:mock` in `frontend/`.
- **Before calling something done:** `npm run type-check` and `npm test` in both folders. Test locally; CI costs money.
- **Never edit a deployed database migration**; add a new one.
- **Version** `x.y.z` in `frontend/package.json`, raised with every shipped round.

## Colours: use the named ones

Never write a colour value in a component. Each theme sets its own, and they change with light and dark:

| Use | For |
|---|---|
| `--fill`, `--ink`, `--tint` | the accent: `--fill` for areas and dots, `--ink` for text and icons (darker in light mode where the accent itself is hard to read), `--tint` behind a selected thing |
| `--heading-ink` | small headings and field labels: `--ink` mixed toward the text colour. No further shades of the accent |
| **`--warn`, `--warn-tint`** | **the warning colour: anything that needs the user's attention but isn't an error** (something missing, not saved to Google yet, a question, an account to reconnect) |
| `--danger`, `--danger-tint` | something failed, or can't be undone |
| `--text`, `--dim`, `--faint`, `--line`, `--surface`, `--bg` | everything else (`frontend/src/styles/tokens.css`) |

The warning colour is chosen per theme to stand out from that theme's accent (orange in the green theme, violet in the
yellow one), so a new warning gets it right by using `--warn`. "Unfinished" also has a dashed line. To change it, or for a
new theme: `warn` in `frontend/src/theme/themes.ts`, then `npm run assets`. A test checks that it's readable and far
enough from the accent.
