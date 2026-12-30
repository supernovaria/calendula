# Calendula frontend

The web app for the calendar helper: Preact + `@preact/signals` + TypeScript, built with Vite. The look and the
rules are in `../docs/UI-DESIGN.md` and the backend contract in `../docs/UI-SPEC.md` (both local notes, not
published; the API is documented in `../backend/README.md`). The worker in `../backend/`
serves the built `dist/` from the same origin (SPA fallback), under a strict CSP: no inline styles or scripts, no
external URLs.

## Run it

```
npm install
npm run dev:mock      # dev server with the mock API (fake data, no backend needed)
npm run dev           # dev server against the real API; set VITE_PROXY in .env.local to forward /api and /auth
npm run build         # regenerates the mark, theme CSS and icons, then builds dist/ (what the worker deploys)
npm run build:mock    # the same app with the mock API built in, into dist-mock/ (previews, screenshots)
npm run preview       # serves dist/ with the worker's CSP
npm run preview:mock  # serves dist-mock/ with the same CSP (another port: npm run preview:mock -- --port 4177)
npm run type-check
npm test              # vitest: colour maths and contrast, mark geometry, wording, routing, polling, mock API,
                      # Sources/Travel/Settings logic, the service worker's push wording
```

## Mock mode

Mock mode exists only in the dev server and in mock builds (`build:mock`, i.e. `--mode mock`, or `VITE_MOCK=1`).
A normal `npm run build` keeps the mock server and its fixtures only in their own chunk, which only the demo (`/demo`,
see "Signed out") downloads; `?mock` does nothing on the real site (`MOCK_AVAILABLE` in `src/api/client.ts` is the
literal `false` there, so the bundler drops every other mock-only branch). Production
builds have no source maps; mock builds keep them.

In dev and mock builds the mock is on by default under `--mode mock`, or with `?mock` in the URL (remembered for the
tab; `?mock=off` ends it). Scenarios: `?mock=empty` (fresh setup), `?mock=problems` (broken connection, failed job,
source error), `?mock=error` (every call fails), `?mock=slow` (long loads, to see skeletons),
`?mock=noappearance` (backend without the appearance endpoint), `?mock=signedout` (every call answers 401). `&theme=<slug>&mode=light|dark` picks the
appearance at once (before the backend answers), e.g. `/overview?mock&theme=snow-princess-slate&mode=dark`.
On Settings, `&push=denied|unsupported|ios|ios-old|on|off|gone` fakes this browser's push state (mock mode can't
reach a real push service; `gone` makes the test answer 410), and `&auth_error=different_account` shows the
linking error (the row comes from `sessionStorage` `calendula.linking`, set when Connect/Reconnect leaves for Google).
`/?mock&auth_error=not_allowed` shows the landing page with that line (any code; see below). `/demo?mock=problems`
runs the demo on another scenario (dev and mock builds only).

## Signed out: landing page, demo, help

Nothing leaves for Google by itself. `lib/signin.ts` decides on load (and the API client on a 401) between the app
and the **landing page** (`app/Landing.tsx`: the mark, the name, three lines on what Calendula does, "Look around"
and "Sign in", plus a link to the help page):

- the app at once when this browser had a working session (`localStorage` `calendula.signedIn`, set by any answered
  request, removed on a 401 or signing out), when this tab just came back from Google's sign-in (`sessionStorage`
  `calendula.signinAt`, read once, 10 min), or with the dev mock on. A 401 then swaps the app for the landing page
  ("You’re not signed in.");
- the landing page with a line after a failed sign-in (`/?auth_error=<code>`; any path but `/settings`, whose
  `auth_error` belongs to linking an account) or signing out (`sessionStorage` `calendula.signedOut`, read once);
  `not_allowed` says this Calendula is private and offers the demo;
- otherwise the landing page, while one quiet `GET /api/v1/me` checks for a session the flag doesn't know about
  (a JSON answer with an account switches to the app).

The wording is `signInText` in `wording/index.ts`. Help pages (`PUBLIC_PATHS`: `/travel/help`, `/setup`) show signed out in
a small shell (`app/PublicShell.tsx`: ‹ mark Calendula, back to the landing page), with no API call; their links
into the app open the demo.

**The demo** (`lib/demo.ts`) is the whole app under `/demo` (`/demo/overview`, `/demo/sources/src_luma`, …) on
the mock backend, scenario `default`, in every build. It's decided per page load from the URL, so entering
("Look around") and leaving (the band's "Leave demo", or Sign out in Settings) are full page loads. It opens on a page of its own,
"Before and after" (`pages/calendar`): the same evenings without and with Calendula. The router keeps
app paths (`path.value` is `/sources`) and adds the prefix to the URL and to links (`hrefFor`). The mock server is
its own chunk, downloaded only in the demo (and in dev/mock mode). In the demo nothing reaches the backend: requests
go to the mock, Google links (Reconnect) say the demo can't open Google, there's no service worker or push
(Settings uses the simulated device), no web app manifest, and the appearance stays in this browser (no PATCH, the
usual `calendula.appearance` cache). A band on every page says "Demo · sample data, changes aren’t saved" with
"Leave demo" and "Sign in". The worker's SPA fallback serves `/demo/…` like any app route.

## Structure

```
index.html               head: CSP-safe, loads public/theme-boot.js (applies the cached theme before paint)
scripts/gen-assets.ts    build-time: mark path data + gradients, theme CSS (sRGB + P3), PWA icons
public/sw.js             service worker: push → notification (its own copy of pushWords, tested), tap → page, offline shell
public/icons/            <slug>-192.png, <slug>-512.png, <slug>-maskable-512.png, <slug>-favicon.svg (generated)
src/
  main.tsx               entry: styles, appearance, <App/>
  app/App.tsx            shell: left menu / phone tab bar, the snapping page stack, sub-pages, Ctrl+K, ? overlay
  app/router.ts          URL ↔ page, PageDef / SubPageDef types
  app/service-worker.ts  registers public/sw.js (built app), forwards notification taps to the router
  app/Landing.tsx        the landing page for anyone signed out (see "Signed out")
  app/DemoBand.tsx       the demo's band above every page
  app/PublicShell.tsx    help pages read signed out
  pages/index.ts         the page registry (menu order = stack order)
  pages/overview/        status tiles, Check now (polls /status `pending`), Needs you, Log
  pages/sources/         list, one source (/sources/:id), rule templates (/sources/templates), add source,
                         regular events; logic.ts (pure, tested), store.ts (reload signal), search.ts (Ctrl+K)
  pages/travel/          on/off, home and calendars, Coming up (per-event Auto / One way / Skip), time away &
                         pauses, rules (buffers, trips) and colour, Advanced (owns the time zone); the help page
                         /travel/help (Help.tsx, sections linkable as #id via helpLink.tsx); state.ts (GET once,
                         PATCH per field), periods.ts, colours.ts and upcoming.ts (pure)
  pages/setup/           Grow your own, step by step (/setup): Guide.tsx, which steps for whom in steps.ts; screenshots in
                         public/setup, each with a -dark version
  pages/settings/        Google accounts, notifications and push (push.ts), appearance, devices;
                         Settings › Advanced (/settings/advanced): invitations config, errors, queue, runs, API use
  components/ui.tsx      Button, IconButton, Card, StatusTiles, Chip, Switch, Slider, Select, Segmented, TextField,
                         Tooltip, Keys, Skeleton, EmptyState, InlineError, Spinner, PendingNote, useVisibleInterval
  components/Snackbar.tsx  offerUndo(): the global 30 s undo snackbar
  components/Mark.tsx    the Calendula mark in any theme and mode
  components/Page.tsx    PageHeader (mark left of the title on the phone), BackLink, AppLink (in-app links)
  components/icons.tsx   the icon set (Lucide paths, ISC; the J6 river is our own)
  api/types.ts           response shapes, read from backend/src
  api/client.ts          `api.*`: one typed function per endpoint; ApiError; 401 → landing page; MOCK_AVAILABLE, mockOn()
  api/poll.ts            poll() for objects with `pending`
  api/mock/              fixtures.ts (data) and server.ts (an in-memory backend with the same shapes and errors)
  wording/index.ts       every backend code in words: reasons, needs-you, log, health, push, errors
  theme/                 themes.ts (the theme table), appearance.ts (signals, cache, sync), mark geometry
  lib/                   color.ts (OKLab/OKLCH, P3, contrast), time.ts ("14:05", "Yesterday"), resource.ts (latest
                         answer wins), saves.ts (field saves in order, pending/error per field), linking.ts
                         (leaving for Google to link an account), signin.ts (landing page or app), demo.ts (/demo paths), cx.ts
  styles/                tokens.css, themes.generated.css, base.css, components.css, shell.css, fonts.css
  assets/                Figtree woff2 + OFL.txt, LICENSES.md
```

## Adding a page or sub-page

1. Make `src/pages/<name>/index.tsx`. Export `page: PageDef` (`id`, `path`, `title`, `icon`, `key`, `component`,
   optional `keywords` for search) and, if it has any, `subpages: SubPageDef[]` (`pattern` like `/sources/:id`,
   `parent`, optional `title` and `keywords` for search, `component` receiving `{ params }`).
2. Register it in `src/pages/index.ts`.
3. Start the page with `<PageHeader title="…">` (desktop actions as children, phone actions in `phone`), and a
   sub-page with `<BackLink to="/sources" label="Sources" />` above it. Link to other pages with `<AppLink to>`.
   Page styles go in a CSS file next to the page, imported from its `index.tsx`. All CSS is global: prefix page
   classes (`.event-row`, `.rules-cell`) and leave shared ones (`.segmented`, `.btn`, `.is-hidden`) to
   `styles/components.css` and `styles/base.css`.
4. More Ctrl+K entries: add to `extraSearchItems` (App.tsx), replacing only your own entries (see
   `pages/sources/search.ts`).

Data: `useResource(() => api.something())` gives `{ data, error, loading, reload, set }`; show `Skeleton`s at the
final size while `loading`, `InlineError` next to what failed, `EmptyState` when there's nothing. For objects with
`pending`, `poll(() => api.source(id), undefined, { onUpdate })` reloads until it clears. Deletes happen at once,
then `offerUndo({ text, undo: () => api.restoreX(id) })`. Several fields PATCHing one object: `useSaves(apply)`
(`src/lib/saves.ts`) sends them one after another, with `pending(key)` and `error(key)` per field.

## Adding to the mocks and the wording

- A new or changed endpoint: add its shape to `api/types.ts`, a function to `api` in `api/client.ts`, a route to
  `api/mock/server.ts` (copy the backend handler's validation and status codes) and, if it needs data, fixtures
  in `api/mock/fixtures.ts`. Keep the shapes identical to `backend/src`.
- A new code from the backend: word it in `wording/index.ts`, in the function for its family, and add a line to
  `wording/wording.test.ts`. Unknown codes are shown honestly ("Something needs a look (kind)") rather than hidden.

## Themes, the mark and icons

`src/theme/themes.ts` is the one table of theme colours (UI-DESIGN 3 and 4) and slugs (as the backend stores
them). `npm run assets` (part of `build`) writes `src/theme/mark.generated.ts`, `src/styles/themes.generated.css`
(per theme and mode: `--fill`, `--ink`, `--on`, `--tint`, and P3 fills under `@media (color-gamut: p3)`) and the
icons in `public/icons/`. The generated files are committed; re-run after changing the table. The worker's
`/manifest.webmanifest` points at the icons of the stored theme.

Appearance: `data-theme` (slug) and `data-mode` (`light`/`dark`, already resolved from Auto) on `<html>`, cached
in `localStorage` (`calendula.appearance`) and stored on the backend (`GET/PATCH /api/v1/appearance`). Change it
with `setAppearance({ theme?, mode? })`.

## Keyboard

1–5 pages, B folds the menu to its icons, Ctrl+K search, ? shortcuts, Esc closes, Ctrl+Z undo while the snackbar offers it. Shortcuts never
fire while typing in a field. Key hints (`<Keys>`, the page numbers in the menu) show only where a keyboard is
likely: they're hidden under `(hover: none), (pointer: coarse)` (phones, tablets); the ? overlay keeps them.
