import { AppError } from '../brain/errors';
import { b64urlEncode, b64Decode, fromUtf8 } from '../util/encoding';
import { sha256 } from '../crypto/random';

/** What each OAuth flow asks Google for. */
export type OAuthRole = 'signin' | 'main' | 'sender';

const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.app.created',
];
/** The main account may recolour its calendars (calendarList.patch, colorRgbFormat): Google answers 401 to that
 * with only calendarlist.readonly + app.created (tested live 2026-12-21). The sender only needs to read its list. */
const LIST_SCOPE: Record<'main' | 'sender', string> = {
  main: 'https://www.googleapis.com/auth/calendar.calendarlist',
  sender: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
};

export function scopesFor(role: OAuthRole): string[] {
  return role === 'signin' ? ['openid', 'email'] : ['openid', 'email', ...CALENDAR_SCOPES, LIST_SCOPE[role]];
}

/** PKCE S256 challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return b64urlEncode(await sha256(verifier));
}

export async function buildAuthUrl(opts: {
  clientId: string;
  redirectUri: string;
  role: OAuthRole;
  state: string;
  verifier: string;
  /** The account to preselect, when reconnecting an account already linked. */
  loginHint?: string;
}): Promise<string> {
  const linking = opts.role !== 'signin';
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: scopesFor(opts.role).join(' '),
    state: opts.state,
    code_challenge: await pkceChallenge(opts.verifier),
    code_challenge_method: 'S256',
    ...(linking ? { access_type: 'offline', prompt: 'consent select_account' } : { prompt: 'select_account' }),
    ...(opts.loginHint ? { login_hint: opts.loginHint } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export interface TokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
}

/**
 * Checks the ID token's claims. Its signature isn't verified: it came straight from
 * Google's token endpoint over TLS in exchange for our client secret and PKCE verifier,
 * which OpenID Connect Core 3.1.3.7 allows in place of signature validation.
 */
export function identityFromIdToken(idToken: string | undefined, clientId: string, nowMs: number): GoogleIdentity {
  if (!idToken) throw new AppError('oauth_failed', false, { reason: 'no_id_token' });
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new AppError('oauth_failed', false, { reason: 'bad_id_token' });
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(fromUtf8(b64Decode(parts[1]!))) as Record<string, unknown>;
  } catch {
    throw new AppError('oauth_failed', false, { reason: 'bad_id_token' });
  }
  const iss = claims.iss;
  if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
    throw new AppError('oauth_failed', false, { reason: 'bad_issuer' });
  }
  const aud = claims.aud;
  if (aud !== clientId && !(Array.isArray(aud) && aud.includes(clientId))) {
    throw new AppError('oauth_failed', false, { reason: 'bad_audience' });
  }
  // OIDC Core 3.1.3.7 (4, 5): with several audiences, azp must be us; when present, always.
  if ((Array.isArray(aud) && claims.azp !== clientId) || (claims.azp !== undefined && claims.azp !== clientId)) {
    throw new AppError('oauth_failed', false, { reason: 'bad_audience' });
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < nowMs) {
    throw new AppError('oauth_failed', false, { reason: 'expired' });
  }
  if (typeof claims.sub !== 'string' || !claims.sub) throw new AppError('oauth_failed', false, { reason: 'no_sub' });
  if (claims.email_verified !== true || typeof claims.email !== 'string' || !claims.email) {
    throw new AppError('oauth_failed', false, { reason: 'email_unverified' });
  }
  return { sub: claims.sub, email: claims.email };
}

export async function exchangeCode(
  fetcher: typeof fetch,
  opts: { clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string }
): Promise<TokenResponse> {
  const res = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      code: opts.code,
      redirect_uri: opts.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: opts.verifier,
    }).toString(),
  });
  if (!res.ok) throw new AppError('oauth_failed', false, { reason: `token_${res.status}` });
  const data = await tokenBody(res);
  if (!data) throw new AppError('oauth_failed', false, { reason: 'bad_token_response' });
  return data;
}

/** The token endpoint's JSON, or null when it can't be read or has no access token. */
async function tokenBody(res: Response): Promise<TokenResponse | null> {
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const t = data as Partial<TokenResponse>;
  if (typeof t.access_token !== 'string' || t.access_token.length === 0) return null;
  if (t.expires_in !== undefined && (typeof t.expires_in !== 'number' || !Number.isFinite(t.expires_in))) return null;
  return t as TokenResponse;
}

/** Refreshes an access token. `invalid_grant` means the grant was revoked or expired. */
export async function refreshAccessToken(
  fetcher: typeof fetch,
  opts: { clientId: string; clientSecret: string; refreshToken: string }
): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
        refresh_token: opts.refreshToken,
        grant_type: 'refresh_token',
      }).toString(),
    });
  } catch {
    throw new AppError('google_error', true, { http: 0 });
  }
  if (res.ok) {
    const data = await tokenBody(res);
    if (!data) throw new AppError('google_error', true, { http: res.status, reason: 'bad_token_response' });
    return data;
  }
  let error = '';
  try {
    error = ((await res.json()) as { error?: string }).error ?? '';
  } catch {
    // ignore
  }
  if (error === 'invalid_grant') throw new AppError('token_revoked', false);
  throw new AppError('google_error', res.status >= 500 || res.status === 429, { http: res.status });
}

/** Scopes from `required` that weren't granted. */
export function missingScopes(granted: string | undefined, required: string[]): string[] {
  const have = new Set((granted ?? '').split(/\s+/).filter(Boolean));
  return required.filter((s) => !have.has(s) && s !== 'openid' && s !== 'email');
}
