import { describe, it, expect } from 'vitest';
import { encryptPayload, vapidAuthorization, isAllowedPushEndpoint, sendPush, MAX_PAYLOAD_BYTES } from '../src/push/webpush';
import { hkdf } from '../src/crypto/keys';
import { b64Decode, b64urlEncode, buf, concatBytes, fromUtf8, utf8 } from '../src/util/encoding';

// RFC 8291, Appendix A
const V = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

async function privateKeyFrom(d: string, pub: string): Promise<CryptoKey> {
  const p = b64Decode(pub);
  return crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', d, x: b64urlEncode(p.subarray(1, 33)), y: b64urlEncode(p.subarray(33, 65)), ext: true },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
}

/** The receiving side of RFC 8291, to check round trips with random keys. */
async function decrypt(body: Uint8Array, uaPrivate: CryptoKey, uaPublic: Uint8Array, auth: Uint8Array): Promise<string> {
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', buf(asPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, uaPrivate, 256));
  const ikm = await hkdf(secret, concatBytes(utf8('WebPush: info\u0000'), uaPublic, asPublic), 32, auth);
  const cek = await hkdf(ikm, utf8('Content-Encoding: aes128gcm\u0000'), 16, salt);
  const nonce = await hkdf(ikm, utf8('Content-Encoding: nonce\u0000'), 12, salt);
  const key = await crypto.subtle.importKey('raw', buf(cek), 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(ct)));
  expect(plain[plain.length - 1]).toBe(2);
  return fromUtf8(plain.subarray(0, -1));
}

describe('RFC 8291 payload encryption', () => {
  it('matches the RFC 8291 appendix A test vector', async () => {
    const body = await encryptPayload(utf8(V.plaintext), V.uaPublic, V.auth, {
      asPrivateKey: await privateKeyFrom(V.asPrivate, V.asPublic),
      asPublicRaw: b64Decode(V.asPublic),
      salt: b64Decode(V.salt),
    });
    expect(b64urlEncode(body)).toBe(V.body);
  });

  it('round-trips with freshly generated keys', async () => {
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const uaPublic = new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer);
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const body = await encryptPayload(utf8('{"kind":"test"}'), b64urlEncode(uaPublic), b64urlEncode(auth));
    expect(await decrypt(body, ua.privateKey, uaPublic, auth)).toBe('{"kind":"test"}');
  });

  it('refuses a payload that would not fit the 4096-byte message', async () => {
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const uaPublic = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer));
    const fits = await encryptPayload(new Uint8Array(MAX_PAYLOAD_BYTES), uaPublic, V.auth);
    expect(fits.length).toBe(4096);
    await expect(encryptPayload(new Uint8Array(MAX_PAYLOAD_BYTES + 1), uaPublic, V.auth)).rejects.toThrow(/too large/);
  });

  it('rejects malformed subscription keys', async () => {
    await expect(encryptPayload(utf8('x'), 'AAAA', V.auth)).rejects.toThrow();
  });
});

describe('VAPID', () => {
  it('signs an ES256 JWT for the push service origin that verifies with the public key', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
    const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', {
      publicKey: b64urlEncode(raw), privateKey: b64urlEncode(pkcs8), subject: 'mailto:test@example.invalid',
    }, Date.UTC(2026, 11, 21));
    const m = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
    expect(m).not.toBeNull();
    const claims = JSON.parse(fromUtf8(b64Decode(m[2]!)));
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey,
      buf(b64Decode(m[3]!)), buf(utf8(`${m[1]}.${m[2]}`)));
    expect(ok).toBe(true);
  });

  it('only accepts https endpoints of known push services', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/x')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/x')).toBe(true);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://user:pw@fcm.googleapis.com/x')).toBe(false);
  });

  it('never follows a redirect, and sends the VAPID key as unpadded base64url', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pubRaw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    const vapid = {
      publicKey: Buffer.from(pubRaw).toString('base64'), // standard alphabet, padded
      privateKey: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer)),
      subject: 'mailto:x@example.invalid',
    };
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const p256dh = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer));
    let seen: RequestInit | undefined;
    const fetcher: typeof fetch = async (_u, init) => {
      seen = init;
      return new Response(null, { status: 201 });
    };
    await sendPush(fetcher, { endpoint: 'https://fcm.googleapis.com/x', p256dh, auth: V.auth }, { kind: 'test' }, vapid, Date.now());
    // Workers reject redirect: 'error' outright (it threw on every push live); 'manual' never follows.
    expect(seen!.redirect).toBe('manual');
    const k = /k=([^,\s]+)/.exec(new Headers(seen!.headers).get('Authorization')!)![1]!;
    expect(k).toBe(b64urlEncode(pubRaw));
    expect(k).not.toMatch(/[=+/]/);
  });

  it('a redirect from the push service is a refusal, not delivered', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const vapid = {
      publicKey: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)),
      privateKey: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer)),
      subject: 'mailto:x@example.invalid',
    };
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const p256dh = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer));
    const fetcher: typeof fetch = async () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/' } });
    const r = await sendPush(fetcher, { endpoint: 'https://fcm.googleapis.com/x', p256dh, auth: V.auth }, { kind: 'test' }, vapid, Date.now());
    expect(r).toEqual({ status: 'rejected', push_service_status: 302 });
  });
});
