import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { open, seal } from '../crypto/seal';
import { randomToken, sha256Hex } from '../crypto/random';
import { lookupHash } from '../crypto/lookup';

/**
 * Sessions: a random 256-bit token in an HttpOnly cookie. Only its SHA-256 is stored,
 * so a database leak can't be turned into a signed-in browser. No JWTs, so nothing here
 * depends on public-key crypto.
 */
export const SESSION_COOKIE = '__Host-ch_session';
export const IDLE_TIMEOUT_MS = 14 * 24 * 3600_000;
export const ABSOLUTE_TIMEOUT_MS = 90 * 24 * 3600_000;
const TOUCH_EVERY_MS = 5 * 60_000;

export interface SessionRow {
  id: string;
  token_hash: string;
  account_hash: string;
  device_sealed: string | null;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

/** ALLOWED_ACCOUNTS lists Google account IDs ("sub") or verified emails. */
export function isAllowed(allowed: string, identity: { sub: string; email: string }): boolean {
  const list = allowedList(allowed);
  return list.includes(identity.sub.toLowerCase()) || list.includes(identity.email.toLowerCase());
}

function allowedList(allowed: string): string[] {
  return allowed.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

export class Sessions {
  /** account hash → still on ALLOWED_ACCOUNTS. The list only changes with a deploy, which starts a new instance. */
  private readonly allowedCache = new Map<string, boolean>();

  constructor(
    private readonly sql: Sql,
    private readonly keys: KeyRing,
    private readonly now: () => number,
    private readonly allowedAccounts: string,
  ) {}

  async create(accountHash: string, deviceHint: string | null): Promise<{ id: string; token: string }> {
    const id = randomToken(12);
    const token = randomToken(32);
    const now = this.now();
    this.sql.run(
      `INSERT INTO sessions (id, token_hash, account_hash, device_sealed, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id, await sha256Hex(token), accountHash,
      deviceHint ? await seal(this.keys, deviceHint.slice(0, 120), `sessions/${id}/device`) : null,
      now, now
    );
    return { id, token };
  }

  /** The live session for a cookie value, or null. Refreshes last_seen at most every 5 minutes. */
  async validate(token: string | undefined): Promise<SessionRow | null> {
    if (!token || token.length < 40 || token.length > 64) return null;
    const row = this.sql.one<SessionRow>('SELECT * FROM sessions WHERE token_hash = ?', await sha256Hex(token));
    if (!row || row.revoked_at !== null) return null;
    const now = this.now();
    if (now - row.last_seen_at > IDLE_TIMEOUT_MS || now - row.created_at > ABSOLUTE_TIMEOUT_MS) return null;
    // An account taken off ALLOWED_ACCOUNTS loses its sessions at once.
    if (!(await this.accountAllowed(row.account_hash))) return null;
    if (now - row.last_seen_at > TOUCH_EVERY_MS) {
      this.sql.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now, row.id);
      row.last_seen_at = now;
    }
    return row;
  }

  private async accountAllowed(accountHash: string): Promise<boolean> {
    const known = this.allowedCache.get(accountHash);
    if (known !== undefined) return known;
    let ok = false;
    const list = allowedList(this.allowedAccounts);
    for (const entry of list) {
      if ((await lookupHash(this.keys, 'google-sub', entry)) === accountHash) ok = true;
    }
    if (!ok) {
      const account = this.sql.one<{ email_sealed: string }>('SELECT email_sealed FROM accounts WHERE sub_hash = ?', accountHash);
      if (account) {
        const email = await open(this.keys, account.email_sealed, `accounts/${accountHash}/email`);
        ok = list.includes(email.toLowerCase());
      }
    }
    this.allowedCache.set(accountHash, ok);
    return ok;
  }

  async list(): Promise<Array<{ id: string; device: string | null; created_at: number; last_seen_at: number }>> {
    const now = this.now();
    const rows = this.sql.all<SessionRow>(
      'SELECT * FROM sessions WHERE revoked_at IS NULL AND last_seen_at > ? AND created_at > ? ORDER BY last_seen_at DESC',
      now - IDLE_TIMEOUT_MS, now - ABSOLUTE_TIMEOUT_MS
    );
    return Promise.all(rows.map(async (r) => ({
      id: r.id,
      device: r.device_sealed ? await open(this.keys, r.device_sealed, `sessions/${r.id}/device`) : null,
      created_at: r.created_at,
      last_seen_at: r.last_seen_at,
    })));
  }

  /** Signs a device out; its push subscription goes too (a lost phone stops getting alerts). */
  revoke(id: string): boolean {
    const n = this.sql.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', this.now(), id);
    if (n > 0) this.sql.run('DELETE FROM push_subscriptions WHERE session_id = ?', id);
    return n > 0;
  }

  revokeAll(exceptId?: string): number {
    const n = this.sql.run(
      'UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND id != ?',
      this.now(), exceptId ?? ''
    );
    this.sql.run('DELETE FROM push_subscriptions WHERE session_id IS NULL OR session_id != ?', exceptId ?? '');
    return n;
  }

  purgeExpired(): number {
    const now = this.now();
    return this.sql.run(
      'DELETE FROM sessions WHERE revoked_at IS NOT NULL OR last_seen_at < ? OR created_at < ?',
      now - IDLE_TIMEOUT_MS, now - ABSOLUTE_TIMEOUT_MS
    );
  }
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(ABSOLUTE_TIMEOUT_MS / 1000)}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
