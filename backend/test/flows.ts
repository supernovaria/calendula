import type { BrainCore } from '../src/brain/brain-core';
import type { ConnectionRole } from '../src/google/types';
import type { FakeGoogle, FakeIdentity } from './fake-google';
import { ORIGIN } from './helpers';

export const OWNER: FakeIdentity = { sub: '1001', email: 'owner@example.com' };
export const NEW_ACCOUNT: FakeIdentity = { sub: '2002', email: 'new@example.com' };
export const OLD_ACCOUNT: FakeIdentity = { sub: '3003', email: 'old@example.com' };

export function cookieValue(res: Response, name: string): string | undefined {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const [k, v] = pair!.split('=');
    if (k === name) return v;
  }
  return undefined;
}

export function get(core: BrainCore, path: string, cookie?: string): Promise<Response> {
  return core.fetch(new Request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} }));
}

export function send(core: BrainCore, method: string, path: string, cookie?: string, body?: unknown, origin: string | null = ORIGIN): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return core.fetch(new Request(`${ORIGIN}${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));
}

/** GET /auth/google/start (sign-in); returns what the browser and Google would see. */
export async function start(core: BrainCore, role: string, sessionCookie?: string) {
  const res = await get(core, `/auth/google/start?role=${role}`, sessionCookie ? `__Host-ch_session=${sessionCookie}` : undefined);
  return flowOf(res, res.headers.get('Location') ?? '');
}

/** POST /api/v1/connections/:role/reconnect, the way the app starts linking an account. */
export async function startLink(core: BrainCore, role: string, session: string, body: unknown = {}, origin: string | null = ORIGIN) {
  const res = await send(core, 'POST', `/api/v1/connections/${role}/reconnect`, `__Host-ch_session=${session}`, body, origin);
  const data = res.status === 200 ? ((await res.clone().json()) as { url?: string }) : {};
  return flowOf(res, data.url ?? '');
}

function flowOf(res: Response, location: string) {
  const url = location.startsWith('http') ? new URL(location) : null;
  return {
    res,
    location,
    state: url?.searchParams.get('state') ?? '',
    challenge: url?.searchParams.get('code_challenge') ?? '',
    scope: url?.searchParams.get('scope') ?? '',
    oauthCookie: cookieValue(res, '__Host-ch_oauth') ?? '',
  };
}

export async function callback(core: BrainCore, query: string, cookies: string): Promise<Response> {
  return get(core, `/auth/google/callback?${query}`, cookies);
}

export async function signIn(core: BrainCore, g: FakeGoogle, identity: FakeIdentity = OWNER): Promise<string> {
  const s = await start(core, 'signin');
  const code = g.issueCode(identity, s.challenge);
  const res = await callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}`);
  const token = cookieValue(res, '__Host-ch_session');
  if (!token) throw new Error(`sign-in failed: ${res.headers.get('Location')}`);
  return token;
}

export async function link(
  core: BrainCore, g: FakeGoogle, session: string, role: ConnectionRole, identity: FakeIdentity, opts: { replace?: boolean } = {}
): Promise<Response> {
  const s = await startLink(core, role, session, opts.replace ? { replace: true } : {});
  const code = g.issueCode(identity, s.challenge);
  return callback(core, `code=${code}&state=${s.state}`, `__Host-ch_oauth=${s.oauthCookie}; __Host-ch_session=${session}`);
}

/** Parses a JSON response (workers-types types Response.json() as unknown). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function jsonOf(res: Response | Promise<Response>): Promise<any> {
  return (await res).json();
}
