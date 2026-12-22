import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { b64Decode, b64urlEncode, buf, concatBytes, fromUtf8, utf8 } from '../util/encoding';
import { randomBytes } from './random';
import type { KeyRing } from './keys';

/**
 * Encryption at rest.
 *
 * Format: `s1.<keyVersion>.<s|d>.<base64url(nonce || ciphertext)>`
 *
 *  s ("single"): AES-256-GCM (Web Crypto).
 *  d ("double"): XChaCha20-Poly1305 inside AES-256-GCM, with independent keys. Used only
 *     for the crown jewels (Google refresh tokens, home address): if one cipher family is
 *     ever broken, these stay sealed. Small values only, so the pure-JS layer costs
 *     microseconds.
 *
 * Every layer authenticates the same associated data: the format version, key version,
 * layer mode and a caller-supplied context such as "connections/main/refresh_token".
 * So a value can't be moved to another row or field, and a double-sealed value can't be
 * downgraded to single by editing the header.
 */
export type SealMode = 's' | 'd';

export class SealError extends Error {
  constructor(public readonly code: 'malformed' | 'unknown_key' | 'auth_failed') {
    super(`sealed value rejected: ${code}`);
    this.name = 'SealError';
  }
}

function aad(version: number, mode: SealMode, context: string): Uint8Array {
  return utf8(`s1|${version}|${mode}|${context}`);
}

async function aesKey(keys: KeyRing, version: number): Promise<CryptoKey> {
  const raw = await keys.derive('seal-aes-gcm', version);
  return crypto.subtle.importKey('raw', buf(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(keys: KeyRing, plaintext: string, context: string, mode: SealMode = 's'): Promise<string> {
  const version = keys.current;
  const ad = aad(version, mode, context);
  let inner = utf8(plaintext);
  if (mode === 'd') {
    const xkey = await keys.derive('seal-xchacha', version);
    const xnonce = randomBytes(24);
    inner = concatBytes(xnonce, xchacha20poly1305(xkey, xnonce, ad).encrypt(inner));
  }
  const nonce = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: buf(nonce), additionalData: buf(ad) },
    await aesKey(keys, version),
    buf(inner)
  ));
  return `s1.${version}.${mode}.${b64urlEncode(concatBytes(nonce, ct))}`;
}

/**
 * Opens a sealed value. Pass `expectedMode` 'd' for the crown jewels: a value that should
 * be double-sealed but says "s" is refused, so a forged single-layer value never gets
 * past the XChaCha20-Poly1305 check.
 */
export async function open(keys: KeyRing, sealed: string, context: string, expectedMode?: SealMode): Promise<string> {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 's1') throw new SealError('malformed');
  const version = Number(parts[1]);
  const mode = parts[2];
  if (!Number.isInteger(version) || (mode !== 's' && mode !== 'd')) throw new SealError('malformed');
  if (expectedMode && mode !== expectedMode) throw new SealError('auth_failed');
  if (!keys.has(version)) throw new SealError('unknown_key');
  let body: Uint8Array;
  try {
    body = b64Decode(parts[3]!);
  } catch {
    throw new SealError('malformed');
  }
  if (body.length < 12 + 16) throw new SealError('malformed');
  const ad = aad(version, mode, context);

  let inner: Uint8Array;
  try {
    inner = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: buf(body.subarray(0, 12)), additionalData: buf(ad) },
      await aesKey(keys, version),
      buf(body.subarray(12))
    ));
  } catch {
    throw new SealError('auth_failed');
  }
  if (mode === 'd') {
    if (inner.length < 24 + 16) throw new SealError('malformed');
    try {
      const xkey = await keys.derive('seal-xchacha', version);
      inner = xchacha20poly1305(xkey, inner.subarray(0, 24), ad).decrypt(inner.subarray(24));
    } catch {
      throw new SealError('auth_failed');
    }
  }
  return fromUtf8(inner);
}

/** Seals JSON-serialisable data. */
export async function sealJson(keys: KeyRing, value: unknown, context: string, mode: SealMode = 's'): Promise<string> {
  return seal(keys, JSON.stringify(value), context, mode);
}

export async function openJson<T>(keys: KeyRing, sealed: string, context: string, expectedMode?: SealMode): Promise<T> {
  return JSON.parse(await open(keys, sealed, context, expectedMode)) as T;
}
