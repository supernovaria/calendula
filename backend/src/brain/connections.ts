import { AppError, type Budget } from './errors';
import type { NeedsYou } from './activity';
import type { Sql } from './sql';
import type { Env } from '../env';
import type { KeyRing } from '../crypto/keys';
import { open, seal } from '../crypto/seal';
import { refreshAccessToken, type GoogleIdentity, type TokenResponse } from '../auth/google-oauth';
import type { ConnectionRole } from '../google/types';

/**
 * The linked Google accounts. Refresh tokens are double-sealed at rest; access tokens
 * live only in memory and are refreshed (one budgeted request) when they're about to
 * expire. A revoked grant marks the connection "needs_reconnect" and raises a
 * "Needs you" item instead of retrying forever.
 */
export interface ConnectionRow {
  role: ConnectionRole;
  sub_hash: string;
  email_sealed: string;
  refresh_token_sealed: string;
  scopes: string;
  status: 'ok' | 'needs_reconnect';
  last_error_code: string | null;
  connected_at: number;
  pending_kind: string | null;
  pending_since: number | null;
}

export interface ConnectionView {
  role: ConnectionRole;
  connected: boolean;
  email: string | null;
  status: 'ok' | 'needs_reconnect' | 'not_connected';
  last_error_code: string | null;
  connected_at: number | null;
  pending: { kind: string; since: number } | null;
}

const ctx = (role: string, field: string) => `connections/${role}/${field}`;
const REUSE_MARGIN_MS = 5 * 60_000;
const PENDING_TTL_MS = 15 * 60_000;

export class Connections {
  private readonly cache = new Map<ConnectionRole, { token: string; expiresAt: number }>();

  constructor(private readonly deps: {
    sql: Sql;
    keys: KeyRing;
    env: Env;
    fetch: typeof fetch;
    now: () => number;
    needsYou: NeedsYou;
    count: (api: 'oauth') => void;
  }) {}

  get(role: ConnectionRole): ConnectionRow | null {
    return this.deps.sql.one<ConnectionRow>('SELECT * FROM connections WHERE role = ?', role);
  }

  isUsable(role: ConnectionRole): boolean {
    return this.get(role)?.status === 'ok';
  }

  async link(role: ConnectionRole, subHash: string, identity: GoogleIdentity, tokens: TokenResponse): Promise<void> {
    if (!tokens.refresh_token) throw new AppError('oauth_failed', false, { reason: 'no_refresh_token' });
    const { sql, keys } = this.deps;
    const now = this.deps.now();
    this.cache.delete(role); // never reuse a token of the account linked before
    sql.run(
      `INSERT INTO connections (role, sub_hash, email_sealed, refresh_token_sealed, scopes, status, last_error_code, connected_at, pending_kind, pending_since)
       VALUES (?, ?, ?, ?, ?, 'ok', NULL, ?, NULL, NULL)
       ON CONFLICT(role) DO UPDATE SET sub_hash = excluded.sub_hash, email_sealed = excluded.email_sealed,
         refresh_token_sealed = excluded.refresh_token_sealed, scopes = excluded.scopes, status = 'ok',
         last_error_code = NULL, connected_at = excluded.connected_at, pending_kind = NULL, pending_since = NULL`,
      role, subHash,
      await seal(keys, identity.email, ctx(role, 'email')),
      await seal(keys, tokens.refresh_token, ctx(role, 'refresh_token'), 'd'),
      tokens.scope ?? '', now
    );
    if (tokens.access_token) {
      this.cache.set(role, { token: tokens.access_token, expiresAt: now + (tokens.expires_in ?? 3600) * 1000 });
    }
    this.deps.needsYou.resolveWhere('connection_broken', { role });
  }

  /** The linked account's email, or null. */
  async email(role: ConnectionRole): Promise<string | null> {
    const row = this.get(role);
    return row ? open(this.deps.keys, row.email_sealed, ctx(role, 'email')) : null;
  }

  setPending(role: ConnectionRole, kind: string | null): void {
    this.deps.sql.run('UPDATE connections SET pending_kind = ?, pending_since = ? WHERE role = ?',
      kind, kind ? this.deps.now() : null, role);
  }

  /**
   * A reconnect only waits as long as its sign-in can still finish (the OAuth state lives
   * 10 minutes). One abandoned on Google's pages is forgotten after that, so it can't stick.
   */
  private livePending(row: ConnectionRow): { kind: string; since: number } | null {
    if (!row.pending_kind) return null;
    const since = row.pending_since ?? 0;
    if (this.deps.now() - since > PENDING_TTL_MS) {
      this.setPending(row.role, null);
      return null;
    }
    return { kind: row.pending_kind, since };
  }

  invalidate(role: ConnectionRole): void {
    this.cache.delete(role);
  }

  /** A valid access token; refreshing costs one request from `budget`. */
  async accessToken(role: ConnectionRole, budget: Budget): Promise<string> {
    const now = this.deps.now();
    const cached = this.cache.get(role);
    if (cached && cached.expiresAt - now > REUSE_MARGIN_MS) return cached.token;

    const row = this.get(role);
    if (!row) throw new AppError('token_revoked', false, { role });
    if (row.status !== 'ok') throw new AppError('token_revoked', false, { role });
    const refreshToken = await open(this.deps.keys, row.refresh_token_sealed, ctx(role, 'refresh_token'), 'd');
    budget.take();
    this.deps.count('oauth');
    try {
      const res = await refreshAccessToken(this.deps.fetch, {
        clientId: this.deps.env.GOOGLE_CLIENT_ID,
        clientSecret: this.deps.env.GOOGLE_CLIENT_SECRET,
        refreshToken,
      });
      this.cache.set(role, { token: res.access_token, expiresAt: now + (res.expires_in ?? 3600) * 1000 });
      if (res.refresh_token && res.refresh_token !== refreshToken) {
        this.deps.sql.run('UPDATE connections SET refresh_token_sealed = ? WHERE role = ?',
          await seal(this.deps.keys, res.refresh_token, ctx(role, 'refresh_token'), 'd'), role);
      }
      return res.access_token;
    } catch (err) {
      if (err instanceof AppError && err.code === 'token_revoked') {
        this.deps.sql.run(`UPDATE connections SET status = 'needs_reconnect', last_error_code = 'token_revoked' WHERE role = ?`, role);
        this.deps.needsYou.add('connection_broken', { role });
      }
      throw err;
    }
  }

  async views(): Promise<ConnectionView[]> {
    const out: ConnectionView[] = [];
    for (const role of ['main', 'sender'] as const) {
      const row = this.get(role);
      out.push(row
        ? {
            role,
            connected: true,
            email: await open(this.deps.keys, row.email_sealed, ctx(role, 'email')),
            status: row.status,
            last_error_code: row.last_error_code,
            connected_at: row.connected_at,
            pending: this.livePending(row),
          }
        : { role, connected: false, email: null, status: 'not_connected', last_error_code: null, connected_at: null, pending: null });
    }
    return out;
  }
}
