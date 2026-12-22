import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type Account = 'old' | 'new';

export interface StoredToken {
  email: string;
  refreshToken: string;
  scope: string;
  savedAt: string;
}

interface Sealed {
  iv: string;
  tag: string;
  data: string;
}

export function parseKey(b64: string | undefined): Buffer {
  const key = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new Error(`MIGRATE_TOKEN_KEY must be 32 random bytes in base64. For example: ${randomBytes(32).toString('base64')}`);
  }
  return key;
}

export function seal(key: Buffer, plain: string, aad: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function open(key: Buffer, s: Sealed, aad: string): string {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8');
}

/** Refresh tokens, AES-256-GCM encrypted at rest; the account name is bound in as associated data. */
export class TokenStore {
  constructor(
    private readonly path: string,
    private readonly key: Buffer
  ) {}

  private readAll(): Partial<Record<Account, Sealed>> {
    return existsSync(this.path) ? (JSON.parse(readFileSync(this.path, 'utf8')) as Partial<Record<Account, Sealed>>) : {};
  }

  get(account: Account): StoredToken | undefined {
    const s = this.readAll()[account];
    if (!s) return undefined;
    try {
      return JSON.parse(open(this.key, s, `token:${account}`)) as StoredToken;
    } catch {
      throw new Error(`Stored sign-in for the ${account} account can't be decrypted (was MIGRATE_TOKEN_KEY changed?). Run auth again.`);
    }
  }

  put(account: Account, t: StoredToken): void {
    const all = this.readAll();
    all[account] = seal(this.key, JSON.stringify(t), `token:${account}`);
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(`${this.path}.tmp`, JSON.stringify(all, null, 1), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
  }
}
