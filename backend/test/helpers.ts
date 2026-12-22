import { DatabaseSync } from 'node:sqlite';
import type { Sql, SqlValue } from '../src/brain/sql';
import type { Env } from '../src/env';
import { BrainCore, type AlarmApi } from '../src/brain/brain-core';
import type { Feature } from '../src/brain/features';
import { b64urlEncode } from '../src/util/encoding';

/** node:sqlite behind the brain's Sql interface (same SQLite dialect as Durable Objects). */
export function nodeSql(): Sql {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    all<T>(query: string, ...params: SqlValue[]): T[] {
      return db.prepare(query).all(...params) as T[];
    },
    one<T>(query: string, ...params: SqlValue[]): T | null {
      return (db.prepare(query).get(...params) as T | undefined) ?? null;
    },
    run(query: string, ...params: SqlValue[]): number {
      return Number(db.prepare(query).run(...params).changes);
    },
    transaction<T>(fn: () => T): T {
      if (depth > 0) return fn();
      depth++;
      db.exec('BEGIN');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      } finally {
        depth--;
      }
    },
  };
}

export function randomKeyB64(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
}

export const ORIGIN = 'https://calendar-helper.test';

export async function testEnv(overrides: Partial<Env> = {}): Promise<Env> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    BRAIN: {} as DurableObjectNamespace,
    GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'secret',
    MASTER_KEYS: JSON.stringify({ 1: randomKeyB64() }),
    LOOKUP_KEY: randomKeyB64(),
    VAPID_PUBLIC_KEY: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)),
    VAPID_PRIVATE_KEY: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer)),
    VAPID_SUBJECT: 'mailto:test@example.invalid',
    PUBLIC_ORIGIN: ORIGIN,
    ALLOWED_ACCOUNTS: 'owner@example.com',
    ...overrides,
  };
}

export class FakeAlarm implements AlarmApi {
  at: number | null = null;
  async get() { return this.at; }
  async set(at: number) { this.at = at; }
}

export class Clock {
  constructor(public t = Date.UTC(2026, 11, 21, 12, 0, 0)) {}
  now = () => this.t;
  advance(ms: number) { this.t += ms; }
}

export async function makeCore(opts: {
  fetch: typeof fetch;
  features?: Feature[];
  env?: Partial<Env>;
  clock?: Clock;
  budgetPerTick?: number;
  sql?: Sql;
}) {
  const clock = opts.clock ?? new Clock();
  const alarm = new FakeAlarm();
  const env = await testEnv(opts.env);
  const sql = opts.sql ?? nodeSql();
  const core = new BrainCore({
    sql, env, alarm, fetch: opts.fetch, now: clock.now,
    features: opts.features ?? [],
    ...(opts.budgetPerTick !== undefined ? { budgetPerTick: opts.budgetPerTick } : {}),
  });
  return { core, clock, alarm, env, sql };
}
