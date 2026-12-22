import { hkdf } from '../crypto/keys';
import { randomBytes } from '../crypto/random';
import { b64Decode, b64urlEncode, buf, concatBytes, utf8 } from '../util/encoding';

/**
 * Web Push with payload encryption (RFC 8291, "aes128gcm" content coding, RFC 8188) and
 * VAPID (RFC 8292). The old worker sent payloads unencrypted, which every push service
 * rejects; that's why push never worked there.
 *
 * Note: Web Push key agreement is elliptic-curve (P-256) by standard; there's no
 * post-quantum option in browsers. Payloads are short-lived and carry no titles or
 * addresses beyond what the alert itself shows.
 */
export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string; // base64url, 65-byte uncompressed P-256 point
  auth: string;   // base64url, 16 bytes
}

/**
 * Sealing context of a stored subscription. Bound to the endpoint's keyed hash, which is
 * the row's unique key, so two concurrent subscribes of one endpoint can't leave a value
 * sealed for one row id under another.
 */
export const pushSubContext = (endpointHash: string) => `push_subscriptions/${endpointHash}`;

/** A P-256 public key Web Crypto accepts (65 bytes is not enough: it must be on the curve). */
export async function isValidP256(raw: Uint8Array): Promise<boolean> {
  if (raw.length !== 65) return false;
  try {
    await crypto.subtle.importKey('raw', buf(raw), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    return true;
  } catch {
    return false;
  }
}

const RECORD_SIZE = 4096;
/**
 * RFC 8291 section 4: a push message body is at most 4096 bytes. One record with an
 * 86-byte header, a 16-byte tag and the 1-byte delimiter leaves 3993 bytes of payload.
 */
export const MAX_PAYLOAD_BYTES = 3993;

/** For tests: fixed sender key pair and salt (RFC 8291 appendix A). */
export interface EncryptOverrides {
  asPrivateKey?: CryptoKey;
  asPublicRaw?: Uint8Array;
  salt?: Uint8Array;
}

export async function encryptPayload(
  plaintext: Uint8Array,
  uaPublicB64: string,
  authB64: string,
  overrides: EncryptOverrides = {}
): Promise<Uint8Array> {
  const uaPublic = b64Decode(uaPublicB64);
  const authSecret = b64Decode(authB64);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('invalid subscription keys');
  if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error('push payload too large');

  let asPrivate = overrides.asPrivateKey;
  let asPublic = overrides.asPublicRaw;
  if (!asPrivate || !asPublic) {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
  }
  const salt = overrides.salt ?? randomBytes(16);

  const uaKey = await crypto.subtle.importKey('raw', buf(uaPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdhParams(uaKey), asPrivate, 256));

  const keyInfo = concatBytes(utf8('WebPush: info\u0000'), uaPublic, asPublic);
  const ikm = await hkdf(ecdhSecret, keyInfo, 32, authSecret);
  const cek = await hkdf(ikm, utf8('Content-Encoding: aes128gcm\u0000'), 16, salt);
  const nonce = await hkdf(ikm, utf8('Content-Encoding: nonce\u0000'), 12, salt);

  const key = await crypto.subtle.importKey('raw', buf(cek), 'AES-GCM', false, ['encrypt']);
  const record = concatBytes(plaintext, new Uint8Array([2])); // single, last record
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(record)));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concatBytes(header, ciphertext);
}

export interface VapidKeys {
  publicKey: string;  // base64url raw public point
  privateKey: string; // base64url PKCS8
  subject: string;    // mailto: or https:
}

export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, nowMs: number): Promise<string> {
  const audience = new URL(endpoint).origin;
  const header = b64urlEncode(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(utf8(JSON.stringify({
    aud: audience,
    exp: Math.floor(nowMs / 1000) + 12 * 3600,
    sub: vapid.subject,
  })));
  const input = `${header}.${claims}`;
  const key = await crypto.subtle.importKey('pkcs8', buf(b64Decode(vapid.privateKey)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, buf(utf8(input))));
  // k must be unpadded base64url; the secret may have been pasted in another base64 flavour.
  return `vapid t=${input}.${b64urlEncode(sig)}, k=${b64urlEncode(b64Decode(vapid.publicKey))}`;
}

export interface PushResult {
  /** delivered | gone (subscription expired, delete it) | rejected | network_error */
  status: 'delivered' | 'gone' | 'rejected' | 'network_error';
  push_service_status: number;
}

export async function sendPush(
  fetcher: typeof fetch,
  sub: PushSubscriptionKeys,
  payload: unknown,
  vapid: VapidKeys,
  nowMs: number,
  opts: { ttlSeconds?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' } = {}
): Promise<PushResult> {
  const body = await encryptPayload(utf8(JSON.stringify(payload)), sub.p256dh, sub.auth);
  // Outside the try: a broken VAPID key is our fault, not an unreachable push service.
  const authorization = await vapidAuthorization(sub.endpoint, vapid, nowMs);
  let res: Response;
  try {
    res = await fetcher(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(opts.ttlSeconds ?? 86400),
        Urgency: opts.urgency ?? 'normal',
      },
      body: buf(body),
      // Never carry the message (and its VAPID token) somewhere else. Workers only offer
      // 'follow' or 'manual' ('error' throws), so a redirect comes back as a 3xx: rejected below.
      redirect: 'manual',
    });
  } catch {
    return { status: 'network_error', push_service_status: 0 };
  }
  if (res.status === 404 || res.status === 410) return { status: 'gone', push_service_status: res.status };
  if (res.ok) return { status: 'delivered', push_service_status: res.status };
  return { status: 'rejected', push_service_status: res.status };
}

/** Only https endpoints on the known push services, default port, no credentials (no SSRF via subscriptions). */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return false;
  const host = url.hostname;
  return (
    host === 'fcm.googleapis.com' ||
    host === 'updates.push.services.mozilla.com' ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.notify.windows.com') ||
    host === 'web.push.apple.com' ||
    host.endsWith('.push.apple.com')
  );
}

/** Standard `{ name: 'ECDH', public }`; workers-types spells the key `$public`, the runtime wants `public`. */
function ecdhParams(publicKey: CryptoKey): SubtleCryptoDeriveKeyAlgorithm {
  return { name: 'ECDH', public: publicKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
}
