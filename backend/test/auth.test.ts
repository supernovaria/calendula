import { describe, it, expect, beforeEach } from 'vitest';
import { exchangeCode, identityFromIdToken, pkceChallenge, refreshAccessToken } from '../src/auth/google-oauth';
import { ABSOLUTE_TIMEOUT_MS, IDLE_TIMEOUT_MS } from '../src/auth/sessions';
import { BrainCore } from '../src/brain/brain-core';
import { isAllowed } from '../src/api/routes';
import { b64urlEncode, utf8 } from '../src/util/encoding';
import { FakeGoogle } from './fake-google';
import { Clock, FakeAlarm, makeCore, nodeSql, testEnv } from './helpers';
import { callback, get, link, NEW_ACCOUNT, OLD_ACCOUNT, OWNER, send, signIn, start, startLink, jsonOf } from './flows';

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;

beforeEach(async () => {
  g = new FakeGoogle();
  ({ core, clock } = await makeCore({ fetch: g.fetch }));
});

const sessionCookie = (t: string) => `__Host-ch_session=${t}`;

describe('sign-in', () => {
  it('starts with PKCE (S256), a one-time state, and a browser-binding cookie', async () => {
    const s = await start(core, 'signin');
    expect(s.res.status).toBe(302);
    expect(s.location).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    expect(new URL(s.location).searchParams.get('code_challenge_method')).toBe('S256');
    expect(s.scope).toBe('openid email');
    expect(s.oauthCookie).toBe(s.state);
    const setCookie = s.res.headers.getSetCookie()[0]!;
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);
  });

  it('signs in an allowed account with a session cookie whose value is not stored', async () => {
    const token = await signIn(core, g);
    expect(token.length).toBeGreaterThanOrEqual(43);
    const me = await jsonOf(get(core, '/api/v1/me', sessionCookie(token)));
    expect(me.account.email).toBe(OWNER.email);
    expect(JSON.stringify(core.sql.all('SELECT * FROM sessions'))).not.toContain(token);
    expect(JSON.stringify(core.sql.all('SELECT * FROM accounts'))).not.toContain(OWNER.email);
  });

  it('refuses accounts not on the allow list', async () => {
    const s = await start(core, 'signin');
    const code = g.issueCode({ sub: '9', email: 'stranger@example.com' }, s.challenge);
    const res = await callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}`);
    expect(res.headers.get('Location')).toBe('/?auth_error=not_allowed');
  });

  it('refuses a callback whose state differs from the browser cookie (login CSRF)', async () => {
    const mine = await start(core, 'signin');
    const theirs = await start(core, 'signin');
    const code = g.issueCode(OWNER, theirs.challenge);
    const res = await callback(core, `code=${code}&state=${theirs.state}`, `__Host-ch_oauth=${mine.oauthCookie}`);
    expect(res.headers.get('Location')).toBe('/?auth_error=state_mismatch');
  });

  it('accepts a state only once and only for 10 minutes', async () => {
    const s = await start(core, 'signin');
    const code = g.issueCode(OWNER, s.challenge);
    await callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}`);
    const again = await callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}`);
    expect(again.headers.get('Location')).toBe('/?auth_error=state_expired');

    const late = await start(core, 'signin');
    clock.advance(11 * 60_000);
    const code2 = g.issueCode(OWNER, late.challenge);
    const res = await callback(core, `code=${code2}&state=${late.state}`, `__Host-ch_oauth=${late.oauthCookie}`);
    expect(res.headers.get('Location')).toBe('/?auth_error=state_expired');
  });

  it('fails when the PKCE verifier does not match', async () => {
    const s = await start(core, 'signin');
    const code = g.issueCode(OWNER, await pkceChallenge('some-other-verifier'));
    const res = await callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}`);
    expect(res.headers.get('Location')).toBe('/?auth_error=token_400');
  });

  it('allow list matches account IDs or emails, case-insensitively', () => {
    expect(isAllowed('Owner@Example.com', OWNER)).toBe(true);
    expect(isAllowed(' 1001 ,x@y.z', OWNER)).toBe(true);
    expect(isAllowed('', OWNER)).toBe(false);
  });
});

describe('ID token checks', () => {
  const tok = (claims: Record<string, unknown>) =>
    `x.${b64urlEncode(utf8(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'cid', sub: 's', email: 'e@x', email_verified: true, exp: 2e9, ...claims })))}.y`;
  const now = Date.UTC(2026, 0, 1);

  it('accepts a valid token and uses sub as identity', () => {
    expect(identityFromIdToken(tok({}), 'cid', now)).toEqual({ sub: 's', email: 'e@x' });
    expect(identityFromIdToken(tok({ aud: ['cid', 'other'], azp: 'cid' }), 'cid', now).sub).toBe('s');
  });

  it('turns an unreadable or token-less token response into a retryable error', async () => {
    const opts = { clientId: 'c', clientSecret: 's', refreshToken: 'r' };
    const html: typeof fetch = async () => new Response('<html>proxy</html>', { status: 200 });
    const empty: typeof fetch = async () => new Response('{"expires_in":3600}', { status: 200 });
    await expect(refreshAccessToken(html, opts)).rejects.toMatchObject({ code: 'google_error', retryable: true });
    await expect(refreshAccessToken(empty, opts)).rejects.toMatchObject({ code: 'google_error', params: { reason: 'bad_token_response' } });
    await expect(exchangeCode(empty, { clientId: 'c', clientSecret: 's', code: 'x', redirectUri: 'r', verifier: 'v' }))
      .rejects.toMatchObject({ code: 'oauth_failed', params: { reason: 'bad_token_response' } });
  });
  it.each([
    [{ iss: 'https://evil.example' }, 'bad_issuer'],
    [{ aud: 'other' }, 'bad_audience'],
    [{ exp: 1 }, 'expired'],
    [{ email_verified: false }, 'email_unverified'],
    [{ sub: '' }, 'no_sub'],
    [{ email: '' }, 'email_unverified'],
    [{ aud: ['cid', 'other'] }, 'bad_audience'], // several audiences need azp = us
    [{ aud: ['cid', 'other'], azp: 'other' }, 'bad_audience'],
    [{ azp: 'other' }, 'bad_audience'],
  ])('rejects %o', (claims, reason) => {
    expect(() => identityFromIdToken(tok(claims), 'cid', now)).toThrow(expect.objectContaining({ params: { reason } }));
  });
});

describe('linking Google accounts', () => {
  it('needs a signed-in session', async () => {
    const res = await send(core, 'POST', '/api/v1/connections/main/reconnect', undefined, {});
    expect(res.status).toBe(401);
  });

  it('cannot be started by a link or another site, only by a same-origin POST', async () => {
    const session = await signIn(core, g);
    for (const role of ['main', 'sender']) {
      const res = await get(core, `/auth/google/start?role=${role}`, sessionCookie(session));
      expect(res.status).toBe(400);
      expect(res.headers.getSetCookie().join()).not.toContain('__Host-ch_oauth');
    }
    expect((await startLink(core, 'main', session, {}, 'https://evil.example')).res.status).toBe(403);
    expect(core.sql.all('SELECT * FROM oauth_states')).toHaveLength(0);
  });

  it('links main and sender, asking for calendar scopes and offline access', async () => {
    const session = await signIn(core, g);
    const s = await startLink(core, 'main', session);
    expect(s.res.status).toBe(200);
    expect(s.oauthCookie).not.toBe('');
    const params = new URL(s.location).searchParams;
    expect(params.get('access_type')).toBe('offline');
    expect(params.get('scope')).toContain('calendar.app.created');
    expect(params.get('login_hint')).toBeNull(); // nothing linked yet

    expect((await link(core, g, session, 'main', NEW_ACCOUNT)).headers.get('Location')).toBe('/settings?linked=main');
    expect((await link(core, g, session, 'sender', OLD_ACCOUNT)).headers.get('Location')).toBe('/settings?linked=sender');
    const { connections } = await jsonOf(get(core, '/api/v1/connections', sessionCookie(session)));
    expect(connections.map((c: { role: string; email: string; status: string }) => [c.role, c.email, c.status]))
      .toEqual([['main', NEW_ACCOUNT.email, 'ok'], ['sender', OLD_ACCOUNT.email, 'ok']]);
    const stored = JSON.stringify(core.sql.all('SELECT * FROM connections'));
    expect(stored).not.toContain('rt-');
    expect(stored).not.toContain(NEW_ACCOUNT.email);
    expect(stored).toMatch(/s1\.1\.d\./); // refresh tokens double-sealed
  });

  it('refuses the same Google account as both main and sender', async () => {
    const session = await signIn(core, g);
    await link(core, g, session, 'main', NEW_ACCOUNT);
    const res = await link(core, g, session, 'sender', NEW_ACCOUNT);
    expect(res.headers.get('Location')).toBe('/settings?auth_error=same_account');
  });

  it('a reconnect preselects the linked account and refuses a different one', async () => {
    const session = await signIn(core, g);
    await link(core, g, session, 'main', NEW_ACCOUNT);
    const s = await startLink(core, 'main', session);
    expect(new URL(s.location).searchParams.get('login_hint')).toBe(NEW_ACCOUNT.email);

    const third = { sub: '4004', email: 'work@example.com' };
    const res = await link(core, g, session, 'main', third);
    expect(res.headers.get('Location')).toBe('/settings?auth_error=different_account');
    const { connections } = await jsonOf(get(core, '/api/v1/connections', sessionCookie(session)));
    expect(connections[0]).toMatchObject({ role: 'main', email: NEW_ACCOUNT.email });

    // The same account again is fine.
    expect((await link(core, g, session, 'main', NEW_ACCOUNT)).headers.get('Location')).toBe('/settings?linked=main');
  });

  it('"replace account" links a different account and drops the old one\'s sync state', async () => {
    const session = await signIn(core, g);
    await link(core, g, session, 'main', NEW_ACCOUNT);
    core.sql.run(`INSERT INTO calendar_sync (calendar_key, role, calendar_sealed, mode) VALUES ('k-main', 'main', 'x', 'incremental')`);
    core.sql.run(`INSERT INTO calendar_sync (calendar_key, role, calendar_sealed, mode) VALUES ('k-sender', 'sender', 'x', 'incremental')`);
    core.jobs.enqueue('core.sync.check', { key: 'k-main' }, { key: 'sync:k-main' });
    const s = await startLink(core, 'main', session, { replace: true });
    expect(new URL(s.location).searchParams.get('login_hint')).toBeNull();

    const third = { sub: '4004', email: 'work@example.com' };
    expect((await link(core, g, session, 'main', third, { replace: true })).headers.get('Location')).toBe('/settings?linked=main');
    const { connections } = await jsonOf(get(core, '/api/v1/connections', sessionCookie(session)));
    expect(connections[0]).toMatchObject({ role: 'main', email: third.email });
    expect(core.sql.all<{ calendar_key: string }>('SELECT calendar_key FROM calendar_sync').map((r) => r.calendar_key)).toEqual(['k-sender']);
    expect(core.jobs.hasQueued('sync:k-main')).toBe(false);
  });

  it('refuses a grant without the calendar scopes', async () => {
    const session = await signIn(core, g);
    g.grantedScope = 'openid email';
    const res = await link(core, g, session, 'main', NEW_ACCOUNT);
    expect(res.headers.get('Location')).toBe('/settings?auth_error=missing_scopes');
  });

  it('refuses to finish a link started by a different session', async () => {
    const a = await signIn(core, g);
    const b = await signIn(core, g);
    const s = await startLink(core, 'main', a);
    const code = g.issueCode(NEW_ACCOUNT, s.challenge);
    const res = await callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}; __Host-ch_session=${b}`);
    expect(res.headers.get('Location')).toBe('/settings?auth_error=session_mismatch');
  });
});

describe('sessions and request checks', () => {
  it('401 without a session, 403 for a cross-origin change', async () => {
    expect((await get(core, '/api/v1/status')).status).toBe(401);
    const token = await signIn(core, g);
    expect((await send(core, 'POST', '/api/v1/sessions/revoke-all', sessionCookie(token), {}, 'https://evil.example')).status).toBe(403);
    expect((await send(core, 'POST', '/api/v1/sessions/revoke-all', sessionCookie(token), {}, null)).status).toBe(403);
    expect((await send(core, 'POST', '/api/v1/sessions/revoke-all', sessionCookie(token), {})).status).toBe(200);
  });

  it('expires after 14 idle days', async () => {
    const token = await signIn(core, g);
    clock.advance(IDLE_TIMEOUT_MS - 60_000);
    expect((await get(core, '/api/v1/me', sessionCookie(token))).status).toBe(200);
    clock.advance(IDLE_TIMEOUT_MS + 60_000);
    expect((await get(core, '/api/v1/me', sessionCookie(token))).status).toBe(401);
  });

  it('lists devices and signs out one or all others', async () => {
    const a = await signIn(core, g);
    const b = await signIn(core, g);
    const list = await jsonOf(get(core, '/api/v1/sessions', sessionCookie(a)));
    expect(list.sessions).toHaveLength(2);
    const other = list.sessions.find((s: { id: string }) => s.id !== list.current_id).id;
    expect((await send(core, 'DELETE', `/api/v1/sessions/${other}`, sessionCookie(a))).status).toBe(200);
    expect((await get(core, '/api/v1/me', sessionCookie(b))).status).toBe(401);
    expect((await send(core, 'POST', '/auth/logout', sessionCookie(a))).status).toBe(204);
    expect((await get(core, '/api/v1/me', sessionCookie(a))).status).toBe(401);
  });

  it('drops a device\'s push subscription when the device is signed out', async () => {
    const a = await signIn(core, g);
    const b = await signIn(core, g);
    const c = await signIn(core, g);
    const ids = (await jsonOf(get(core, '/api/v1/sessions', sessionCookie(a)))).sessions.map((s: { id: string }) => s.id);
    for (const id of ids) {
      core.sql.run(`INSERT INTO push_subscriptions (id, endpoint_hash, subscription_sealed, session_id, created_at) VALUES (?, ?, 'x', ?, 0)`, `p-${id}`, `h-${id}`, id);
    }
    const subs = () => core.sql.all<{ session_id: string }>('SELECT session_id FROM push_subscriptions').length;
    const idOf = async (t: string) => (await jsonOf(get(core, '/api/v1/me', sessionCookie(t)))).session_id;
    const bId = await idOf(b);
    await send(core, 'DELETE', `/api/v1/sessions/${bId}`, sessionCookie(a));
    expect(subs()).toBe(2);
    await send(core, 'POST', '/auth/logout', sessionCookie(c));
    expect(subs()).toBe(1);
    await signIn(core, g);
    core.sql.run(`INSERT INTO push_subscriptions (id, endpoint_hash, subscription_sealed, session_id, created_at) VALUES ('p-x', 'h-x', 'x', 'gone', 0)`);
    await send(core, 'POST', '/api/v1/sessions/revoke-all', sessionCookie(a), {});
    expect(core.sql.all<{ session_id: string }>('SELECT session_id FROM push_subscriptions')).toEqual([{ session_id: await idOf(a) }]);
  });

  it('does not list sessions past their absolute lifetime', async () => {
    const a = await signIn(core, g);
    await signIn(core, g);
    core.sql.run('UPDATE sessions SET created_at = created_at - ? WHERE token_hash != (SELECT token_hash FROM sessions ORDER BY rowid LIMIT 1)', ABSOLUTE_TIMEOUT_MS + 1);
    expect((await jsonOf(get(core, '/api/v1/sessions', sessionCookie(a)))).sessions).toHaveLength(1);
  });

  it('ends existing sessions of an account taken off ALLOWED_ACCOUNTS', async () => {
    const env = await testEnv({ ALLOWED_ACCOUNTS: `${OWNER.sub}, other@example.com` }); // by account ID
    const sql = nodeSql();
    const first = new BrainCore({ sql, env, alarm: new FakeAlarm(), fetch: g.fetch, now: clock.now });
    const token = await signIn(first, g);
    expect((await get(first, '/api/v1/me', sessionCookie(token))).status).toBe(200);
    const redeployed = new BrainCore({ sql, env: { ...env, ALLOWED_ACCOUNTS: 'other@example.com' }, alarm: new FakeAlarm(), fetch: g.fetch, now: clock.now });
    expect((await get(redeployed, '/api/v1/me', sessionCookie(token))).status).toBe(401);
    const byEmail = new BrainCore({ sql, env: { ...env, ALLOWED_ACCOUNTS: OWNER.email.toUpperCase() }, alarm: new FakeAlarm(), fetch: g.fetch, now: clock.now });
    expect((await get(byEmail, '/api/v1/me', sessionCookie(token))).status).toBe(200);
  });

  it('answers errors in the agreed shape', async () => {
    const token = await signIn(core, g);
    expect(await jsonOf(get(core, '/api/v1/nope', sessionCookie(token)))).toEqual({ error: { code: 'not_found' } });
    expect(await jsonOf(get(core, '/api/v1/sources', sessionCookie(token)))).toEqual({ error: { code: 'not_implemented' } });
    const bad = await send(core, 'POST', '/api/v1/push/subscriptions', sessionCookie(token), { endpoint: 'http://x' });
    expect(await bad.json()).toEqual({ error: { code: 'invalid', field: 'endpoint' } });
  });

  it('rate-limits sign-in attempts', async () => {
    let last = 0;
    for (let i = 0; i < 35; i++) last = (await get(core, '/auth/google/start?role=signin')).status;
    expect(last).toBe(429);
  });
});
