import { b64Decode, buf, utf8 } from '../util/encoding';

/**
 * Key handling. Two secrets, each 256 bits, every working key derived from them with
 * HKDF-SHA-256 and a purpose label, so no key is ever used for two jobs.
 *
 *  - MASTER_KEYS, JSON {"<version>": "<base64>"}, for encryption ("seal"). The highest
 *    version seals; older versions stay readable, which is how a key is rotated: add
 *    version n+1, re-seal over time, then drop version n.
 *  - LOOKUP_KEY, one base64 key, for keyed lookup hashes and derived Google event IDs.
 *    These must stay the same for the lifetime of the data (event IDs can't be renamed
 *    in Google), so this key is never rotated and is independent of MASTER_KEYS.
 */
export type SealPurpose = 'seal-aes-gcm' | 'seal-xchacha';
export type LookupPurpose = 'lookup' | 'event-id';

export class KeyRing {
  private readonly masters = new Map<number, Uint8Array>();
  private readonly cache = new Map<string, Promise<Uint8Array>>();
  private readonly lookupMaster: Uint8Array;
  readonly current: number;

  constructor(masterKeysJson: string, lookupKeyB64: string | undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(masterKeysJson);
    } catch {
      throw new Error('MASTER_KEYS is not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('MASTER_KEYS must be a JSON object');
    for (const [v, b64] of Object.entries(parsed as Record<string, unknown>)) {
      const version = Number(v);
      if (!Number.isInteger(version) || version < 1 || typeof b64 !== 'string') {
        throw new Error('MASTER_KEYS entries must be "<positive int>": "<base64>"');
      }
      const key = b64Decode(b64);
      if (key.length !== 32) throw new Error(`MASTER_KEYS version ${version} is not 32 bytes`);
      this.masters.set(version, key);
    }
    if (this.masters.size === 0) throw new Error('MASTER_KEYS is empty');
    const versions = [...this.masters.keys()];
    this.current = Math.max(...versions);

    if (!lookupKeyB64) throw new Error('LOOKUP_KEY is not set');
    let lookup: Uint8Array;
    try {
      lookup = b64Decode(lookupKeyB64);
    } catch {
      throw new Error('LOOKUP_KEY is not base64');
    }
    if (lookup.length !== 32) throw new Error('LOOKUP_KEY is not 32 bytes');
    this.lookupMaster = lookup;
  }

  has(version: number): boolean {
    return this.masters.has(version);
  }

  /** 32 raw bytes for a sealing purpose, derived from master key `version`. */
  derive(purpose: SealPurpose, version: number): Promise<Uint8Array> {
    return this.cached(`${purpose}:${version}`, () => {
      const master = this.masters.get(version);
      if (!master) return Promise.reject(new Error(`unknown key version ${version}`));
      return hkdf(master, `calendar-helper/${purpose}/v${version}`, 32);
    });
  }

  /** 32 raw bytes for a lookup purpose, derived from LOOKUP_KEY. */
  deriveLookup(purpose: LookupPurpose): Promise<Uint8Array> {
    return this.cached(`${purpose}:lookup`, () => hkdf(this.lookupMaster, `calendar-helper/${purpose}/v1`, 32));
  }

  private cached(cacheKey: string, make: () => Promise<Uint8Array>): Promise<Uint8Array> {
    let p = this.cache.get(cacheKey);
    if (!p) {
      p = make();
      this.cache.set(cacheKey, p);
    }
    return p;
  }
}

/** HKDF-SHA-256 with an all-zero salt (the master key is already uniformly random). */
export async function hkdf(ikm: Uint8Array, info: string | Uint8Array, length: number, salt?: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', buf(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: buf(salt ?? new Uint8Array(32)),
      info: buf(typeof info === 'string' ? utf8(info) : info),
    },
    key,
    length * 8
  );
  return new Uint8Array(bits);
}
