import type { Env } from '../env';
import type { KeyRing } from '../crypto/keys';
import { lookupHash } from '../crypto/lookup';
import { randomToken, sha256Hex, timingSafeEqual } from '../crypto/random';
import { open, seal, sealJson, openJson } from '../crypto/seal';
import {
  buildAuthUrl, exchangeCode, identityFromIdToken, missingScopes, scopesFor, type OAuthRole,
} from '../auth/google-oauth';
import { clearSessionCookie, isAllowed, SESSION_COOKIE, sessionCookie, type SessionRow, type Sessions } from '../auth/sessions';
import { isAllowedPushEndpoint, isValidP256, pushSubContext, sendPush, type PushSubscriptionKeys } from '../push/webpush';
import type { Activity, NeedsYou } from '../brain/activity';
import type { BrainCore } from '../brain/brain-core';
import type { Connections } from '../brain/connections';
import { AppError, type Budget } from '../brain/errors';
import type { GoogleClient } from '../google/client';
import type { Feature } from '../brain/features';
import type { JobQueue } from '../brain/jobs';
import type { Sql } from '../brain/sql';
import type { ConnectionRole } from '../google/types';
import { b64Decode } from '../util/encoding';
import { log } from '../log';
import { appearanceRoutes, manifestResponse } from './appearance';
import { apiError, json, originAllowed, readBody, readCookie, redirect } from './http';
import { Router } from './router';

/**
 * The HTTP surface (UI-SPEC section 6). Handlers only read and write the brain's tables
 * and enqueue jobs; they never call the Google Calendar API. The exceptions are the
 * calendar page (it shows and edits the calendar live: calendar/routes.ts), the
 * OAuth callback (it must exchange the code) and the push test (it must reach the push
 * service), both by nature request-driven.
 */
export interface ApiServices {
  core: BrainCore;
  sql: Sql;
  env: Env;
  keys: KeyRing;
  jobs: JobQueue;
  activity: Activity;
  needsYou: NeedsYou;
  sessions: Sessions;
  connections: Connections;
  fetch: typeof fetch;
  now: () => number;
  rateLimit(key: string, limit: number, windowMs: number): boolean;
  countApi(api: string): void;
  /** Google, for the calendar page's own requests only (calendar/routes.ts). */
  google(budget: Budget): GoogleClient;
}

export interface ApiContext {
  s: ApiServices;
  /** Set for /api/v1 routes (they all require a session). */
  session: SessionRow;
  sessionToken: string;
}

const OAUTH_COOKIE = '__Host-ch_oauth';
export const MAX_PUSH_SUBSCRIPTIONS = 10;
const OAUTH_TTL_MS = 10 * 60_000;

/** Endpoints agreed in UI-SPEC that arrive in later build steps. */
const LATER = [
  'sources', 'sources/:id', 'sources/:id/restore', 'sources/:id/events', 'sources/:id/events/:eid/:action',
  'sender/calendars', 'regular-events', 'templates', 'templates/:id', 'templates/:id/restore',
];

export function buildRouter(features: Feature[]): Router<ApiContext> {
  const r = new Router<ApiContext>();
  // Features first: their routes win over the "later" placeholders and generic patterns below.
  for (const f of features) f.routes?.(r);

  r.on('GET', '/api/v1/me', async (_req, _p, { s, session }) => {
    const account = s.sql.one<{ email_sealed: string }>('SELECT email_sealed FROM accounts WHERE sub_hash = ?', session.account_hash);
    return json({
      account: { email: account ? await open(s.keys, account.email_sealed, `accounts/${session.account_hash}/email`) : null },
      session_id: session.id,
    });
  });

  r.on('GET', '/api/v1/status', async (_req, _p, { s }) => {
    const connections = await s.connections.views();
    return json({
      connections: connections.map((c) => ({ ...c, last_checked_at: s.core.lastCheckedAt(c.role) })),
      errors: s.sql.one<{ n: number }>(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'dead'`)!.n,
      needs_you: s.needsYou.open(),
      queue_depth: s.jobs.depth(),
      next_run_at: s.core.nextRunAt(),
      pending: s.core.checkPending(),
    });
  });

  // "Check now": queues an immediate change check of everything watched; poll /status until `pending` is null.
  r.on('POST', '/api/v1/check', async (_req, _p, { s }) => json({ pending: await s.core.checkNow() }, 202));

  // Also at /api/v1/log: content blockers (Edge on Android) silently drop requests to ".../activity".
  for (const path of ['/api/v1/log', '/api/v1/activity']) r.on('GET', path, (req, _p, { s }) => {
    const raw = new URL(req.url).searchParams.get('cursor');
    const cursor = raw === null ? null : Number(raw);
    if (cursor !== null && !Number.isInteger(cursor)) return apiError('invalid', 400, { field: 'cursor' });
    return json(s.activity.list(cursor));
  });

  r.on('POST', '/api/v1/needs-you/:id/:action', (_req, { id, action }, { s, session }) => {
    const item = s.needsYou.get(id!);
    if (!item) return apiError('not_found', 404);
    switch (action) {
      case 'dismiss':
        s.needsYou.resolve(item.id);
        return json({ ok: true });
      case 'retry': {
        if (item.kind !== 'job_failed') return apiError('invalid', 400, { field: 'action' });
        s.core.retryJob(Number(item.params.job_id));
        s.needsYou.resolve(item.id);
        return json({ ok: true });
      }
      case 'reconnect': {
        if (item.kind !== 'connection_broken') return apiError('invalid', 400, { field: 'action' });
        const role = item.params.role;
        if (role !== 'main' && role !== 'sender') return apiError('invalid', 400, { field: 'action' });
        return beginLink(s, session, role, false);
      }
      default:
        return apiError('invalid', 400, { field: 'action' });
    }
  });

  r.on('GET', '/api/v1/connections', async (_req, _p, { s }) => {
    const views = await s.connections.views();
    // Without the invitations feature nothing lands; with it, its own route answers (invitations/routes.ts).
    return json({ connections: views, invitations_land: null });
  });

  // Connects or reconnects a Google account. Body `{ replace: true }` allows a different
  // account than the one linked now (its change-detection state is dropped on success);
  // without it, a reconnect must bring back the same account.
  r.on('POST', '/api/v1/connections/:role/reconnect', async (req, { role }, { s, session }) => {
    if (role !== 'main' && role !== 'sender') return apiError('invalid', 400, { field: 'role' });
    const body = await readBody<{ replace?: unknown }>(req);
    if (s.connections.get(role)) s.connections.setPending(role, 'reconnect');
    return beginLink(s, session, role, body?.replace === true);
  });

  appearanceRoutes(r);

  r.on('GET', '/api/v1/push/vapid-key', (_req, _p, { s }) => json({ key: s.env.VAPID_PUBLIC_KEY }));

  r.on('POST', '/api/v1/push/subscriptions', async (req, _p, { s, session }) => {
    const body = await readBody<{ endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }>(req);
    const sub = await parseSubscription(body);
    if (typeof sub === 'string') return apiError('invalid', 400, { field: sub });
    const hash = await lookupHash(s.keys, 'push', sub.endpoint);
    const sealed = await sealJson(s.keys, sub, pushSubContext(hash));
    const existing = s.sql.one<{ id: string }>('SELECT id FROM push_subscriptions WHERE endpoint_hash = ?', hash);
    const id = existing?.id ?? randomToken(12);
    s.sql.run(
      `INSERT INTO push_subscriptions (id, endpoint_hash, subscription_sealed, session_id, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint_hash) DO UPDATE SET subscription_sealed = excluded.subscription_sealed, session_id = excluded.session_id`,
      id, hash, sealed, session.id, s.now()
    );
    // At most MAX_PUSH_SUBSCRIPTIONS devices (old browsers and reinstalls pile up): the
    // oldest go. Keeps one push to every device within a single tick's budget.
    s.sql.run(
      `DELETE FROM push_subscriptions WHERE id NOT IN (SELECT id FROM push_subscriptions ORDER BY created_at DESC, id LIMIT ?)`,
      MAX_PUSH_SUBSCRIPTIONS
    );
    return json({ id }, existing ? 200 : 201);
  });

  r.on('DELETE', '/api/v1/push/subscriptions', async (req, _p, { s }) => {
    const body = await readBody<{ endpoint?: unknown }>(req);
    if (!body || typeof body.endpoint !== 'string') return apiError('invalid', 400, { field: 'endpoint' });
    const n = s.sql.run('DELETE FROM push_subscriptions WHERE endpoint_hash = ?', await lookupHash(s.keys, 'push', body.endpoint));
    return n > 0 ? json({ ok: true }) : apiError('not_found', 404);
  });

  r.on('POST', '/api/v1/push/test', async (req, _p, { s, session }) => {
    const body = await readBody<{ endpoint?: unknown }>(req);
    const row = typeof body?.endpoint === 'string'
      ? s.sql.one<{ id: string; endpoint_hash: string; subscription_sealed: string }>('SELECT * FROM push_subscriptions WHERE endpoint_hash = ?',
          await lookupHash(s.keys, 'push', body.endpoint))
      : s.sql.one<{ id: string; endpoint_hash: string; subscription_sealed: string }>(
          'SELECT * FROM push_subscriptions WHERE session_id = ? ORDER BY created_at DESC LIMIT 1', session.id);
    if (!row) return apiError('not_found', 404, { params: { reason: 'no_subscription' } });
    if (!s.rateLimit(`push-test:${session.id}`, 5, 60_000)) return apiError('rate_limited', 429);
    const sub = await openJson<PushSubscriptionKeys>(s.keys, row.subscription_sealed, pushSubContext(row.endpoint_hash));
    const vapid = { publicKey: s.env.VAPID_PUBLIC_KEY, privateKey: s.env.VAPID_PRIVATE_KEY, subject: s.env.VAPID_SUBJECT ?? 'mailto:noreply@example.invalid' };
    s.countApi('push');
    const result = await sendPush(s.fetch, sub, { kind: 'test' }, vapid, s.now(), { ttlSeconds: 60, urgency: 'high' });
    if (result.status === 'gone') s.sql.run('DELETE FROM push_subscriptions WHERE id = ?', row.id);
    log.info('push_test', { status: result.status, http: result.push_service_status });
    return json({
      status: result.status,
      push_service_status: result.push_service_status,
      detail_code: result.status === 'delivered' ? null : result.status === 'gone' ? 'subscription_expired' : result.status,
    });
  });

  r.on('GET', '/api/v1/sessions', async (_req, _p, { s, session }) => json({ sessions: await s.sessions.list(), current_id: session.id }));
  r.on('DELETE', '/api/v1/sessions/:id', (_req, { id }, { s }) => s.sessions.revoke(id!) ? json({ ok: true }) : apiError('not_found', 404));
  r.on('POST', '/api/v1/sessions/revoke-all', (_req, _p, { s, session }) => json({ revoked: s.sessions.revokeAll(session.id) }));

  r.on('GET', '/api/v1/system', (_req, _p, { s }) => {
    const month = new Date(s.now()).toISOString().slice(0, 7);
    return json({
      queue: s.jobs.list(100).map((j) => ({
        id: j.id, kind: j.kind, status: j.status, due_at: j.due_at, attempts: j.attempts,
        max_attempts: j.max_attempts, last_error_code: j.last_error_code, last_error_at: j.last_error_at,
      })),
      runs: s.sql.all('SELECT * FROM runs ORDER BY id DESC LIMIT 20'),
      api_usage: s.sql.all('SELECT api, count FROM api_usage WHERE month = ?', month),
      calendars: s.sql.all('SELECT calendar_key, role, mode, last_checked_at, last_changed_at, last_error_code FROM calendar_sync'),
    });
  });

  for (const path of LATER) {
    const h = () => apiError('not_implemented', 501);
    for (const m of ['GET', 'POST', 'PATCH', 'DELETE']) r.on(m, `/api/v1/${path}`, h);
  }

  return r;
}

async function parseSubscription(
  body: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null
): Promise<PushSubscriptionKeys | string> {
  if (!body || typeof body.endpoint !== 'string' || !isAllowedPushEndpoint(body.endpoint)) return 'endpoint';
  const { p256dh, auth } = body.keys ?? {};
  try {
    if (typeof p256dh !== 'string' || !(await isValidP256(b64Decode(p256dh)))) return 'keys.p256dh';
    if (typeof auth !== 'string' || b64Decode(auth).length !== 16) return 'keys.auth';
  } catch {
    return 'keys';
  }
  return { endpoint: body.endpoint, p256dh, auth };
}

// ---- Entry point -----------------------------------------------------------------

export async function handleApi(request: Request, s: ApiServices, router: Router<ApiContext>): Promise<Response> {
  const url = new URL(request.url);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  try {
    if (url.pathname.startsWith('/auth/')) {
      if (!s.rateLimit(`auth:${await sha256Hex(ip)}`, 30, 60_000)) return apiError('rate_limited', 429);
      return await handleAuth(request, url, s);
    }
    if (url.pathname === '/manifest.webmanifest') {
      // Public (the browser fetches it without cookies); reveals only the theme and its colours.
      if (request.method !== 'GET' && request.method !== 'HEAD') return apiError('method_not_allowed', 405);
      if (!s.rateLimit(`manifest:${await sha256Hex(ip)}`, 60, 60_000)) return apiError('rate_limited', 429);
      return manifestResponse(s.sql);
    }
    if (!url.pathname.startsWith('/api/v1/')) return apiError('not_found', 404);
    if (!s.rateLimit(`api:${await sha256Hex(ip)}`, 600, 60_000)) return apiError('rate_limited', 429);
    if (!originAllowed(request, s.env.PUBLIC_ORIGIN)) return apiError('forbidden', 403, { params: { reason: 'origin' } });

    const token = readCookie(request, SESSION_COOKIE);
    const session = await s.sessions.validate(token);
    if (!session || !token) return apiError('unauthorized', 401);

    const match = router.match(request.method, url.pathname);
    if (match === null) return apiError('not_found', 404);
    if (match === 'method_not_allowed') return apiError('method_not_allowed', 405);
    return await match.handler(request, match.params, { s, session, sessionToken: token });
  } catch (err) {
    log.error('request_failed', { path: url.pathname.slice(0, 60), code: err instanceof AppError ? err.code : 'internal_error' });
    return apiError('internal_error', 500);
  }
}

async function handleAuth(request: Request, url: URL, s: ApiServices): Promise<Response> {
  if (url.pathname === '/auth/google/start' && request.method === 'GET') return startOAuth(request, url, s);
  if (url.pathname === '/auth/google/callback' && request.method === 'GET') return finishOAuth(request, url, s);
  if (url.pathname === '/auth/logout' && request.method === 'POST') {
    if (!originAllowed(request, s.env.PUBLIC_ORIGIN)) return apiError('forbidden', 403, { params: { reason: 'origin' } });
    const session = await s.sessions.validate(readCookie(request, SESSION_COOKIE));
    if (session) s.sessions.revoke(session.id);
    return new Response(null, { status: 204, headers: { 'Set-Cookie': clearSessionCookie() } });
  }
  return apiError('not_found', 404);
}

function redirectUri(s: ApiServices): string {
  return `${s.env.PUBLIC_ORIGIN}/auth/google/callback`;
}

/**
 * GET /auth/google/start is for signing in only. Linking main or sender changes what the
 * brain writes to, so it starts from an authenticated same-origin POST (beginLink), never
 * from a link another site could send the browser to.
 */
async function startOAuth(_request: Request, url: URL, s: ApiServices): Promise<Response> {
  if (url.searchParams.get('role') !== 'signin') return apiError('invalid', 400, { field: 'role' });
  const { state, location } = await createFlow(s, 'signin', null, false, undefined);
  return redirect(location, [oauthCookie(state)]);
}

/** Starts linking `role` for a signed-in session; answers `{ url }` for the browser to open. */
async function beginLink(s: ApiServices, session: SessionRow, role: ConnectionRole, replace: boolean): Promise<Response> {
  const existing = s.connections.get(role);
  // Reconnecting: point Google's account chooser at the account already linked.
  const loginHint = existing && !replace ? await s.connections.email(role) : undefined;
  const { state, location } = await createFlow(s, role, session.id, replace, loginHint ?? undefined);
  return json({ url: location }, 200, { 'Set-Cookie': oauthCookie(state) });
}

async function createFlow(
  s: ApiServices, role: OAuthRole, sessionId: string | null, replace: boolean, loginHint: string | undefined
): Promise<{ state: string; location: string }> {
  const state = randomToken(32);
  const verifier = randomToken(32);
  const stateHash = await sha256Hex(state);
  s.sql.run(
    'INSERT INTO oauth_states (state_hash, role, verifier_sealed, session_id, expires_at, replace_account) VALUES (?, ?, ?, ?, ?, ?)',
    stateHash, role, await seal(s.keys, verifier, `oauth_states/${stateHash}/verifier`), sessionId, s.now() + OAUTH_TTL_MS, replace ? 1 : 0
  );
  const location = await buildAuthUrl({
    clientId: s.env.GOOGLE_CLIENT_ID, redirectUri: redirectUri(s), role, state, verifier,
    ...(loginHint ? { loginHint } : {}),
  });
  return { state, location };
}

/** Binds the flow to this browser: the callback must carry the same state in the cookie and the URL. */
function oauthCookie(state: string): string {
  return `${OAUTH_COOKIE}=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${OAUTH_TTL_MS / 1000}`;
}

const clearOAuthCookie = `${OAUTH_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

function authFailed(reason: string, to = '/'): Response {
  log.warn('oauth_failed', { reason });
  return redirect(`${to}?auth_error=${encodeURIComponent(reason)}`, [clearOAuthCookie]);
}

async function finishOAuth(request: Request, url: URL, s: ApiServices): Promise<Response> {
  if (url.searchParams.get('error')) return authFailed('denied');
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const cookieState = readCookie(request, OAUTH_COOKIE);
  if (!state || !code || !cookieState || !timingSafeEqual(state, cookieState)) return authFailed('state_mismatch');

  const stateHash = await sha256Hex(state);
  const pending = s.sql.one<{ role: OAuthRole; verifier_sealed: string; session_id: string | null; expires_at: number; replace_account: number }>(
    'SELECT * FROM oauth_states WHERE state_hash = ?', stateHash
  );
  s.sql.run('DELETE FROM oauth_states WHERE state_hash = ?', stateHash); // one-time
  if (!pending || pending.expires_at < s.now()) return authFailed('state_expired');
  const verifier = await open(s.keys, pending.verifier_sealed, `oauth_states/${stateHash}/verifier`);

  try {
    s.countApi('oauth');
    const tokens = await exchangeCode(s.fetch, {
      clientId: s.env.GOOGLE_CLIENT_ID, clientSecret: s.env.GOOGLE_CLIENT_SECRET,
      code, redirectUri: redirectUri(s), verifier,
    });
    const identity = identityFromIdToken(tokens.id_token, s.env.GOOGLE_CLIENT_ID, s.now());
    const subHash = await lookupHash(s.keys, 'google-sub', identity.sub);

    if (pending.role === 'signin') {
      if (!isAllowed(s.env.ALLOWED_ACCOUNTS, identity)) return authFailed('not_allowed');
      const now = s.now();
      s.sql.run(
        `INSERT INTO accounts (sub_hash, email_sealed, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(sub_hash) DO UPDATE SET email_sealed = excluded.email_sealed, last_seen_at = excluded.last_seen_at`,
        subHash, await seal(s.keys, identity.email, `accounts/${subHash}/email`), now, now
      );
      const device = request.headers.get('User-Agent');
      const { token } = await s.sessions.create(subHash, device ? deviceHint(device) : null);
      return redirect('/', [sessionCookie(token), clearOAuthCookie]);
    }

    // Linking main or sender: the same signed-in session must finish what it started.
    const session = await s.sessions.validate(readCookie(request, SESSION_COOKIE));
    if (!session || session.id !== pending.session_id) return authFailed('session_mismatch', '/settings');
    const role: ConnectionRole = pending.role;
    const other = s.connections.get(role === 'main' ? 'sender' : 'main');
    if (other && other.sub_hash === subHash) return authFailed('same_account', '/settings');
    // A reconnect must bring back the account already linked; another account only
    // through the explicit "replace account" flow.
    const existing = s.connections.get(role);
    const switching = existing !== null && existing.sub_hash !== subHash;
    if (switching && pending.replace_account !== 1) return authFailed('different_account', '/settings');
    const missing = missingScopes(tokens.scope, scopesFor(role));
    if (missing.length > 0) return authFailed('missing_scopes', '/settings');
    await s.connections.link(role, subHash, identity, tokens);
    await s.core.accountLinked(role, switching);
    s.jobs.enqueue('core.connection.linked', { role }, { key: `linked:${role}` });
    return redirect(`/settings?linked=${role}`, [clearOAuthCookie]);
  } catch (err) {
    const reason = err instanceof AppError ? String(err.params.reason ?? err.code) : 'internal_error';
    return authFailed(reason, pending.role === 'signin' ? '/' : '/settings');
  }
}

export { isAllowed };

/** "Chrome on Android" style hint for the device list; nothing more identifying. */
function deviceHint(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'unknown';
  return `${browser} on ${os}`;
}
