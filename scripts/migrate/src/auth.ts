import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TokenSource } from './google';
import type { Account, StoredToken, TokenStore } from './tokens';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const S = 'https://www.googleapis.com/auth/';

/** The old account gets read-only access; the new one can only touch events and calendars this app creates. */
export const SCOPES: Record<Account, string[]> = {
  old: [`${S}calendar.readonly`],
  new: [`${S}calendar.events`, `${S}calendar.app.created`, `${S}calendar.calendarlist.readonly`],
};

/** Scopes the old account must never grant: anything that can write. */
const WRITE_SCOPES = [`${S}calendar`, `${S}calendar.events`, `${S}calendar.app.created`, `${S}calendar.calendars`];

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

const b64url = (b: Buffer) => b.toString('base64url');

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export function authUrl(client: OAuthClient, account: Account, redirectUri: string, challenge: string, state: string, loginHint: string): string {
  const q = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES[account].join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent select_account',
    login_hint: loginHint,
  });
  return `${AUTH_URL}?${q}`;
}

function openBrowser(url: string): void {
  try {
    const [cmd, args] =
      process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).unref();
  } catch {
    // The URL is printed as well.
  }
}

/** Waits for Google to redirect the browser back to a one-shot local server. */
function waitForCode(expectedState: string, timeoutMs: number): Promise<{ redirectUri: string; code: Promise<string> }> {
  return new Promise((resolveStart, rejectStart) => {
    let finish: (code: string) => void;
    let fail: (e: Error) => void;
    const code = new Promise<string>((res, rej) => {
      finish = res;
      fail = rej;
    });
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname !== '/') {
        res.writeHead(404).end();
        return;
      }
      const err = u.searchParams.get('error');
      const got = u.searchParams.get('code');
      const ok = !err && got && u.searchParams.get('state') === expectedState;
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ok ? '<p>Signed in. You can close this tab and go back to the terminal.</p>' : '<p>Sign-in did not complete. Go back to the terminal.</p>');
      clearTimeout(timer);
      server.close();
      if (ok) finish(got!);
      else fail(new Error(err ? `Google refused the sign-in: ${err}` : 'Sign-in answer did not match (state check failed)'));
    });
    const timer = setTimeout(() => {
      server.close();
      fail(new Error('Timed out waiting for the browser sign-in'));
    }, timeoutMs);
    server.on('error', rejectStart);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolveStart({ redirectUri: `http://127.0.0.1:${port}`, code });
    });
  });
}

async function tokenRequest(fetchFn: typeof fetch, params: Record<string, string>): Promise<{ access_token: string; expires_in: number; refresh_token?: string; scope?: string }> {
  const res = await fetchFn(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const body = (await res.json().catch(() => ({}))) as { error?: string; access_token?: string; expires_in?: number; refresh_token?: string; scope?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google token request failed: ${res.status} ${body.error ?? ''}`.trim());
  return body as { access_token: string; expires_in: number; refresh_token?: string; scope?: string };
}

/** Installed-app sign-in with PKCE on a loopback redirect. Checks the signed-in account and the granted scopes. */
export async function signIn(client: OAuthClient, account: Account, expectedEmail: string, store: TokenStore, fetchFn: typeof fetch = fetch): Promise<void> {
  const { verifier, challenge } = pkcePair();
  const state = b64url(randomBytes(16));
  const { redirectUri, code } = await waitForCode(state, 5 * 60000);
  const url = authUrl(client, account, redirectUri, challenge, state, expectedEmail);
  console.log(`\nSign in as ${expectedEmail} (${account} account). A browser tab should open; if not, open this link:\n\n${url}\n`);
  openBrowser(url);
  const tok = await tokenRequest(fetchFn, {
    code: await code,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  });
  if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app from the account (myaccount.google.com/permissions) and run auth again.');
  const granted = (tok.scope ?? '').split(' ');
  const missing = SCOPES[account].filter((s) => !granted.includes(s));
  if (missing.length) throw new Error(`Some access was not granted (tick every box on Google's screen): ${missing.join(', ')}`);
  if (account === 'old' && granted.some((s) => WRITE_SCOPES.includes(s))) throw new Error('The old account granted write access; refusing. Revoke it and sign in again.');
  const email = await whoAmI(fetchFn, tok.access_token);
  if (email.toLowerCase() !== expectedEmail.toLowerCase()) throw new Error(`Signed in as a different account than ${expectedEmail}. Run auth again and pick the right one.`);
  store.put(account, { email, refreshToken: tok.refresh_token, scope: tok.scope ?? '', savedAt: new Date().toISOString() });
}

/** The account's primary calendar id is its email address. */
export async function whoAmI(fetchFn: typeof fetch, accessToken: string): Promise<string> {
  const res = await fetchFn('https://www.googleapis.com/calendar/v3/users/me/calendarList/primary', { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Could not read the primary calendar (${res.status})`);
  return ((await res.json()) as { id: string }).id;
}

/** Access tokens from a stored refresh token, cached until a minute before expiry. */
export class RefreshingTokens implements TokenSource {
  private cached?: { token: string; until: number };
  constructor(
    private readonly client: OAuthClient,
    private readonly stored: StoredToken,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  async get(fresh = false): Promise<string> {
    if (!fresh && this.cached && Date.now() < this.cached.until) return this.cached.token;
    const tok = await tokenRequest(this.fetchFn, {
      client_id: this.client.clientId,
      client_secret: this.client.clientSecret,
      refresh_token: this.stored.refreshToken,
      grant_type: 'refresh_token',
    });
    this.cached = { token: tok.access_token, until: Date.now() + (tok.expires_in - 60) * 1000 };
    return tok.access_token;
  }
}
