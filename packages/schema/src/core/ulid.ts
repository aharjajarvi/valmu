// ULID identifiers (spec § 5: every table has `id` (ULID)). 26 characters of Crockford base 32:
// 10 for the time in milliseconds, 16 for 80 random bits. The time comes from the caller's clock,
// so a test with an injected clock gets IDs with that time. Shared by server and client (the
// offline queue of spec § 3.3 uses client-generated IDs).

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_MAX = 2 ** 48 - 1;

/** A ULID: exactly 26 characters of the Crockford base-32 alphabet, upper case, first character 0–7. */
export const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID_PATTERN.test(value);
}

/** Fills `bytes` with random values. The default is the platform's cryptographic generator. */
export type RandomBytes = (bytes: Uint8Array) => void;

const cryptoRandom: RandomBytes = (bytes) => {
  // Web Crypto: in browsers and in Node.js 19 and later.
  const webCrypto = (globalThis as { crypto?: { getRandomValues(b: Uint8Array): Uint8Array } }).crypto;
  if (!webCrypto) throw new Error('no Web Crypto random source');
  webCrypto.getRandomValues(bytes);
};

/** The 10-character time part of a ULID for a time in milliseconds since 1970 (UTC). */
export function ulidTime(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0 || ms > TIME_MAX) throw new RangeError(`ULID time out of range: ${ms}`);
  let t = ms;
  let out = '';
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[t % 32] + out;
    t = Math.floor(t / 32);
  }
  return out;
}

/** A new ULID for the time `now`. IDs made in the same millisecond are not ordered among themselves. */
export function ulid(now: Date, random: RandomBytes = cryptoRandom): string {
  const bytes = new Uint8Array(16);
  random(bytes);
  let tail = '';
  // 16 characters × 5 bits = 80 bits; each character takes the low 5 bits of one random byte.
  for (const b of bytes) tail += CROCKFORD[b & 31];
  return ulidTime(now.getTime()) + tail;
}
