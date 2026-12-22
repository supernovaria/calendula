/**
 * Demo mode: the whole app at /demo/… (/demo/overview, /demo/sources/src_luma, …) on the in-memory
 * mock backend (src/api/mock, scenario 'default', made-up data), for people without an account.
 * It's decided once per page load from the URL, so entering and leaving the demo are full page
 * loads ('/demo' from the landing page, '/' from the band). Inside, the router works with app
 * paths ('/sources') and adds the prefix only to the URL (router.ts).
 *
 * In the demo nothing reaches the backend: no /api (the mock answers), no /auth (Reconnect and
 * the like do nothing), no service worker or push, the appearance stays in this browser.
 */

export const DEMO_BASE = '/demo';

export function isDemoPath(p: string): boolean {
  return p === DEMO_BASE || p.startsWith(`${DEMO_BASE}/`);
}

/** The app path for a URL path in the demo ('/demo/sources' → '/sources', '/demo' → '/'). */
export function stripDemo(p: string): string {
  if (!isDemoPath(p)) return p;
  return p.slice(DEMO_BASE.length) || '/';
}

/** The URL path for an app path in the demo ('/sources' → '/demo/sources', '/' → '/demo'). */
export function addDemo(p: string): string {
  return p === '/' ? DEMO_BASE : `${DEMO_BASE}${p}`;
}

/** Whether this page load is the demo. A `let` so tests can switch it (setDemoForTests). */
export let demo: boolean = typeof location !== 'undefined' && typeof location.pathname === 'string' && isDemoPath(location.pathname);

/** Test hook. */
export function setDemoForTests(on: boolean): void {
  demo = on;
}

/** App path → what goes into the URL and `href`s on this page load. */
export function urlPath(p: string): string {
  return demo ? addDemo(p) : p;
}

/** URL path → app path on this page load. */
export function appPath(p: string): string {
  return demo ? stripDemo(p) : p;
}
