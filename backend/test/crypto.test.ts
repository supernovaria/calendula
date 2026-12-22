import { describe, it, expect } from 'vitest';
import { KeyRing } from '../src/crypto/keys';
import { seal, open, SealError } from '../src/crypto/seal';
import { lookupHash, deriveEventId } from '../src/crypto/lookup';
import { randomKeyB64 } from './helpers';

const k1 = randomKeyB64();
const k2 = randomKeyB64();
const lk = randomKeyB64();

describe('seal / open', () => {
  const keys = new KeyRing(JSON.stringify({ 1: k1 }), lk);

  it('round-trips single and double layers', async () => {
    for (const mode of ['s', 'd'] as const) {
      const sealed = await seal(keys, 'refresh-token-ä✓', 'connections/main/refresh_token', mode);
      expect(sealed.startsWith(`s1.1.${mode}.`)).toBe(true);
      expect(sealed).not.toContain('refresh');
      expect(await open(keys, sealed, 'connections/main/refresh_token')).toBe('refresh-token-ä✓');
    }
  });

  it('uses a fresh nonce each time', async () => {
    expect(await seal(keys, 'x', 'c')).not.toBe(await seal(keys, 'x', 'c'));
  });

  it('rejects a value moved to another row or field', async () => {
    const sealed = await seal(keys, 'secret', 'connections/main/refresh_token', 'd');
    await expect(open(keys, sealed, 'connections/sender/refresh_token')).rejects.toThrow(SealError);
    await expect(open(keys, sealed, 'connections/main/email')).rejects.toThrow(SealError);
  });

  it('rejects tampering anywhere in the ciphertext', async () => {
    const sealed = await seal(keys, 'secret', 'c', 'd');
    const body = sealed.split('.')[3]!;
    // Not the very last character: its low bits are base64 padding and may decode to the same bytes.
    for (const i of [0, 5, 20, body.length - 3]) {
      const flipped = body.slice(0, i) + (body[i] === 'A' ? 'B' : 'A') + body.slice(i + 1);
      await expect(open(keys, `s1.1.d.${flipped}`, 'c')).rejects.toThrow(SealError);
    }
  });

  it('refuses a single-sealed value where a double-sealed one is expected', async () => {
    const single = await seal(keys, 'forged', 'c', 's');
    await expect(open(keys, single, 'c', 'd')).rejects.toMatchObject({ code: 'auth_failed' });
    expect(await open(keys, await seal(keys, 'ok', 'c', 'd'), 'c', 'd')).toBe('ok');
  });

  it('rejects downgrading a double-sealed value to single by editing the header', async () => {
    const sealed = await seal(keys, 'secret', 'c', 'd');
    await expect(open(keys, sealed.replace('.d.', '.s.'), 'c')).rejects.toThrow(SealError);
  });

  it('rejects malformed input and unknown key versions', async () => {
    await expect(open(keys, 'nope', 'c')).rejects.toMatchObject({ code: 'malformed' });
    const sealed = await seal(keys, 'secret', 'c');
    await expect(open(keys, sealed.replace('s1.1.', 's1.9.'), 'c')).rejects.toMatchObject({ code: 'unknown_key' });
  });

  it('rotates: new values use the newest key, old values stay readable', async () => {
    const old = await seal(keys, 'old', 'c');
    const rotated = new KeyRing(JSON.stringify({ 1: k1, 2: k2 }), lk);
    expect(await open(rotated, old, 'c')).toBe('old');
    const fresh = await seal(rotated, 'new', 'c');
    expect(fresh.startsWith('s1.2.')).toBe(true);
    await expect(open(keys, fresh, 'c')).rejects.toMatchObject({ code: 'unknown_key' });
  });

  it('refuses bad MASTER_KEYS', () => {
    expect(() => new KeyRing('{}', lk)).toThrow();
    expect(() => new KeyRing('{"1":"c2hvcnQ="}', lk)).toThrow(/32 bytes/);
    expect(() => new KeyRing('not json', lk)).toThrow();
  });
});

describe('keyed hashes', () => {
  it('are stable, domain-separated, and survive a full rotation of the sealing keys', async () => {
    const a = new KeyRing(JSON.stringify({ 1: k1 }), lk);
    const b = new KeyRing(JSON.stringify({ 1: k1, 2: k2 }), lk);
    const c = new KeyRing(JSON.stringify({ 2: k2 }), lk); // version 1 dropped
    const h = await lookupHash(a, 'calendar', 'main|primary');
    const id = await deriveEventId(a, 'travel', 'x');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await lookupHash(b, 'calendar', 'main|primary')).toBe(h);
    expect(await lookupHash(c, 'calendar', 'main|primary')).toBe(h);
    expect(await deriveEventId(c, 'travel', 'x')).toBe(id);
    expect(await lookupHash(a, 'push', 'main|primary')).not.toBe(h);
    expect(await lookupHash(new KeyRing(JSON.stringify({ 1: k1 }), k2), 'calendar', 'main|primary')).not.toBe(h);
  });

  it('refuse a missing or short LOOKUP_KEY', () => {
    expect(() => new KeyRing(JSON.stringify({ 1: k1 }), undefined)).toThrow(/LOOKUP_KEY/);
    expect(() => new KeyRing(JSON.stringify({ 1: k1 }), 'c2hvcnQ=')).toThrow(/32 bytes/);
  });

  it('derive event IDs Google accepts (lowercase base32hex, 5–1024 chars)', async () => {
    const keys = new KeyRing(JSON.stringify({ 1: k1 }), lk);
    const id = await deriveEventId(keys, 'invitations', 'source-1/event-9');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(id).toHaveLength(34);
    expect(await deriveEventId(keys, 'invitations', 'source-1/event-9')).toBe(id);
    expect(await deriveEventId(keys, 'travel', 'source-1/event-9')).not.toBe(id);
  });
});
