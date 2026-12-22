import type { Env } from './env';
import { SECURITY_HEADERS } from './api/http';

/**
 * The worker's routing, kept apart from index.ts so tests can load it without the
 * Durable Object runtime. /api, /auth and the web app manifest go to the brain,
 * robots.txt is answered here, everything else is the UI's static files (ASSETS).
 * Every response, static files included, gets SECURITY_HEADERS.
 *
 * The app lives on one origin (PUBLIC_ORIGIN): sign-in cookies, the Origin check and Google's
 * redirect URI are tied to it. A request on any other host (the workers.dev address once a
 * custom domain is set) gets a 308 to the same path and query there; 308 keeps the method.
 */
export interface FrontDoorDeps {
  /** The brain's fetch (the Durable Object stub in production). */
  brainFetch(request: Request): Promise<Response>;
}

/** Copies a response into one whose headers can be changed, with the security headers set. */
export function withHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

export function isBrainPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || pathname.startsWith('/auth/') || pathname === '/manifest.webmanifest';
}

/** Hosts never redirected, so `wrangler dev` keeps working locally. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The 308 to PUBLIC_ORIGIN for a request on another host, or null when it's already there. */
export function canonicalRedirect(url: URL, publicOrigin: string | undefined): Response | null {
  if (!publicOrigin) return null;
  let canonical: URL;
  try {
    canonical = new URL(publicOrigin);
  } catch {
    return null;
  }
  if (url.host === canonical.host || LOCAL_HOSTS.has(url.hostname)) return null;
  const target = `${canonical.origin}${url.pathname}${url.search}`;
  return new Response(null, { status: 308, headers: { Location: target, 'Cache-Control': 'no-store' } });
}

export async function handleRequest(request: Request, env: Env, deps: FrontDoorDeps): Promise<Response> {
  const url = new URL(request.url);
  const moved = canonicalRedirect(url, env.PUBLIC_ORIGIN);
  if (moved) return withHeaders(moved);
  if (url.pathname === '/robots.txt') {
    return withHeaders(new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } }));
  }
  if (isBrainPath(url.pathname)) return withHeaders(await deps.brainFetch(request));
  // The UI. ASSETS is missing when the worker runs without a built frontend (tests, or
  // a deploy before `npm run build` in ../frontend).
  if (env.ASSETS) return withHeaders(await env.ASSETS.fetch(request));
  return withHeaders(new Response('Not found', { status: 404 }));
}
