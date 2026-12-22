/**
 * What a page load shows: the app, or the landing page (app/Landing.tsx) for someone who isn't
 * signed in. Nothing leaves for Google by itself any more: the landing page offers the demo
 * (lib/demo.ts) and "Sign in". Help pages (PUBLIC_PATHS) show in a small shell instead of the
 * landing page, so they can be read without an account.
 *
 * On load (startView):
 * - the demo (/demo/…): the app, on the mock backend;
 * - after a failed sign-in (the backend sends `/?auth_error=<code>`) or signing out: the landing
 *   page with a line saying so;
 * - when this browser had a working session (`localStorage` calendula.signedIn), or this tab just
 *   came back from Google's sign-in (`sessionStorage` calendula.signinAt, read once), or the dev
 *   mock is on: the app at once. A 401 then switches to the landing page ("You’re not signed in.");
 * - otherwise the landing page, while one quiet GET /api/v1/me checks for a session the flag
 *   doesn't know about (cleared storage); a 200 switches to the app.
 */
import { signal } from '@preact/signals';

/** Why the landing page shows a line. */
export type SignInReason =
  | { kind: 'auth_error'; code: string }
  | { kind: 'signed_out' }
  | { kind: 'not_signed_in' };

export type View =
  | { kind: 'app' }
  /** `probe`: check quietly for a session (GET /me) and switch to the app if there is one. */
  | { kind: 'landing'; reason: SignInReason | null; probe: boolean };

/** Set when signing out, read (and cleared) by the next page load. */
export const SIGNED_OUT_KEY = 'calendula.signedOut';
/** When this tab last left for Google's sign-in (ms since epoch); read once by the next load. */
export const SIGNIN_AT_KEY = 'calendula.signinAt';
/** "This browser had a working session": '1' after any answered request, removed on a 401 or signing out. */
export const SIGNED_IN_KEY = 'calendula.signedIn';
/** A load within this long of leaving for Google counts as coming back from sign-in. */
export const RETURN_WINDOW_MS = 10 * 60_000;

/** Pages readable without signing in, shown in a small shell (app/PublicShell.tsx). */
export const PUBLIC_PATHS = ['/travel/help', '/setup'];
export const isPublicPath = (p: string) => PUBLIC_PATHS.includes(p);

export interface StartFacts {
  demo: boolean;
  /** The dev or mock-build mock is on (`?mock…`). */
  mock: boolean;
  authError: string | null;
  signedOut: boolean;
  /** localStorage says this browser had a working session. */
  knownSignedIn: boolean;
  /** When this tab last left for Google's sign-in, or null. */
  signInAt: number | null;
  now: number;
}

/** The view on load, before any request. */
export function startView(f: StartFacts): View {
  if (f.demo) return { kind: 'app' };
  if (f.authError) return { kind: 'landing', reason: { kind: 'auth_error', code: f.authError }, probe: false };
  if (f.signedOut) return { kind: 'landing', reason: { kind: 'signed_out' }, probe: false };
  if (f.mock || f.knownSignedIn || justSignedIn(f.signInAt, f.now)) return { kind: 'app' };
  return { kind: 'landing', reason: null, probe: true };
}

/** Whether a trip to Google was recent enough that this load is its return. */
export function justSignedIn(at: number | null, now: number): boolean {
  if (at === null || !Number.isFinite(at)) return false;
  const ago = now - at;
  return ago >= 0 && ago < RETURN_WINDOW_MS;
}

/** What shows now. Set on load (below) and by the API client (a 401, the probe). */
export const view = signal<View>({ kind: 'app' });

/** True while the landing page or the public shell shows (AppLink sends its links into the demo then). */
export const signedOutView = () => view.value.kind === 'landing';

function session(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}
function local(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** Notes a trip to Google now (call right before leaving). */
export function rememberSignIn(now = Date.now()): void {
  try { session()?.setItem(SIGNIN_AT_KEY, String(now)); } catch { /* the return shows the landing page for a moment */ }
}

/** Marks the next page load as "just signed out". */
export function rememberSignedOut(): void {
  try { session()?.setItem(SIGNED_OUT_KEY, '1'); } catch { /* the next load shows the landing page without the line */ }
}

let knownIn: boolean | null = null;
/** Records whether this browser has a working session (only writes when it changes). */
export function setKnownSignedIn(on: boolean): void {
  if (knownIn === on) return;
  knownIn = on;
  try {
    if (on) local()?.setItem(SIGNED_IN_KEY, '1');
    else local()?.removeItem(SIGNED_IN_KEY);
  } catch { /* private mode: every load starts at the landing page and checks */ }
}

function readOnce(s: Storage | null, key: string): string | null {
  try {
    const v = s?.getItem(key) ?? null;
    s?.removeItem(key);
    return v;
  } catch { return null; }
}

/**
 * Reads the sign-in `auth_error` (and drops it from the URL), the signed-out flag and the last trip
 * to Google once, at start-up. Errors on /settings belong to linking an account (pages/settings/accounts.tsx).
 */
export function readStartFacts(demo: boolean, mock: boolean): StartFacts {
  const now = Date.now();
  const none: StartFacts = { demo, mock, authError: null, signedOut: false, knownSignedIn: false, signInAt: null, now };
  if (typeof location === 'undefined' || typeof history === 'undefined') return none;
  if (demo) return none;
  let authError: string | null = null;
  if (!location.pathname.startsWith('/settings')) {
    const q = new URLSearchParams(location.search);
    authError = q.get('auth_error');
    if (q.has('auth_error')) {
      q.delete('auth_error');
      const rest = q.toString();
      history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
    }
  }
  const signedOut = readOnce(session(), SIGNED_OUT_KEY) === '1';
  const at = readOnce(session(), SIGNIN_AT_KEY);
  let knownSignedIn = false;
  try { knownSignedIn = local()?.getItem(SIGNED_IN_KEY) === '1'; } catch { /* ignore */ }
  knownIn = knownSignedIn;
  return { ...none, authError, signedOut, knownSignedIn, signInAt: at ? Number(at) : null };
}
