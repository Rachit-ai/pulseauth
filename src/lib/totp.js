/**
 * HOTP (RFC 4226) and TOTP (RFC 6238) on WebCrypto HMAC: the code-generation core of PulseAuth.
 *
 * Codes must match Google Authenticator digit for digit, so this is the textbook pipeline,
 * step for step (spec §3.2):
 *   1. T = floor(unixMs / 1000 / period)          TOTP only; HOTP uses its counter directly
 *   2. message = T as an 8-byte big-endian unsigned integer
 *   3. mac = HMAC-SHA-1 / SHA-256 / SHA-512(key, message)
 *   4. offset = low 4 bits of the last MAC byte   ("dynamic truncation", RFC 4226 §5.3)
 *   5. code = (31-bit big-endian integer at mac[offset]) mod 10^digits, left-padded with zeros
 *
 * Only `globalThis.crypto.subtle` is used, so the same code runs in browsers and in Node ≥ 20.
 */

import { decodeBase32 } from './base32.js';

/** @typedef {'SHA1'|'SHA256'|'SHA512'} Algorithm  otpauth / storage spelling */

/** The supported algorithms, in the otpauth / storage spelling. */
export const SUPPORTED_ALGORITHMS = Object.freeze(['SHA1', 'SHA256', 'SHA512']);

/** otpauth spelling → WebCrypto spelling, mapped explicitly. */
const WEBCRYPTO_NAMES = Object.freeze({ SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' });

/** Keeps error messages readable when a QR code carries a huge or odd algorithm value. */
function quoteForMessage(value) {
  const chars = Array.from(String(value));
  return chars.length > 24 ? `${chars.slice(0, 24).join('')}…` : chars.join('');
}

/**
 * Accepts SHA1, SHA-1, sha256, Sha-512 … in any letter case (with or without the hyphen and
 * ignoring surrounding spaces) and returns the otpauth spelling. A missing value means SHA1,
 * the otpauth default.
 * @param {unknown} value
 * @returns {Algorithm}
 */
export function normalizeAlgorithm(value) {
  if (value === undefined || value === null || value === '') return 'SHA1';
  const match = typeof value === 'string' ? /^SHA-?(1|256|512)$/i.exec(value.trim()) : null;
  if (!match) throw new Error(`Unsupported algorithm "${quoteForMessage(value)}"`);
  return /** @type {Algorithm} */ (`SHA${match[1]}`);
}

/**
 * @param {unknown} algorithm  any spelling accepted by normalizeAlgorithm
 * @returns {'SHA-1'|'SHA-256'|'SHA-512'}
 */
export function webCryptoHash(algorithm) {
  return WEBCRYPTO_NAMES[normalizeAlgorithm(algorithm)];
}

function assertDigits(digits) {
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) {
    throw new RangeError('Digits must be an integer from 6 to 8.');
  }
}

function assertCounter(counter) {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new RangeError('Counter must be a non-negative safe integer.');
  }
}

function assertPeriod(period) {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new RangeError('Period must be a positive whole number of seconds.');
  }
}

function assertTimestamp(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp < 0) {
    throw new RangeError('Timestamp must be a non-negative number of milliseconds.');
  }
}

/**
 * The HOTP message: the counter as an 8-byte big-endian unsigned integer (RFC 4226 §5.2).
 * JavaScript bitwise operators work on 32 bits, so the counter (up to 2^53 − 1) is written as
 * a high word, floor(counter / 2^32), and a low word, counter >>> 0 (= counter mod 2^32).
 * @param {number} counter  non-negative safe integer
 * @returns {ArrayBuffer}
 */
export function counterBytes(counter) {
  assertCounter(counter);
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer); // DataView writes big-endian unless told otherwise
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  return buffer;
}

/**
 * Imports an HMAC key for HOTP/TOTP. The CryptoKey is non-extractable and can only sign, so
 * page script cannot read the raw secret back out of it.
 * @param {string|Uint8Array} secret  Base32 text (lenient, see base32.js) or raw key bytes
 * @param {unknown} [algorithm]       any spelling accepted by normalizeAlgorithm (default SHA1)
 * @returns {Promise<CryptoKey>}
 */
export async function importHmacKey(secret, algorithm) {
  const hash = webCryptoHash(algorithm);
  const decodedHere = typeof secret === 'string';
  const keyBytes = decodedHere ? decodeBase32(secret) : secret;
  if (!(keyBytes instanceof Uint8Array)) {
    throw new TypeError('Secret must be Base32 text or a Uint8Array.');
  }
  if (keyBytes.length === 0) throw new RangeError('Secret is empty.');
  try {
    return await globalThis.crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'HMAC', hash },
      false, // non-extractable
      ['sign'],
    );
  } finally {
    // importKey keeps its own copy of the key bytes, so the copy we decoded can be zeroed.
    // Wiping memory from JavaScript is best-effort only: the Base32 string it came from is
    // immutable and the garbage collector may have moved or copied data, so this narrows the
    // window of exposure rather than guaranteeing erasure. Caller-owned arrays are left alone.
    if (decodedHere) keyBytes.fill(0);
  }
}

/**
 * One HOTP value from an already imported HMAC key.
 * @param {CryptoKey} key       from importHmacKey
 * @param {number} counter      HOTP counter, or the TOTP time step T
 * @param {number} [digits=6]   6, 7 or 8
 * @returns {Promise<string>}   zero-padded code, e.g. "007081"
 */
export async function hotpFromKey(key, counter, digits = 6) {
  assertDigits(digits);
  const message = counterBytes(counter);
  const mac = await globalThis.crypto.subtle.sign('HMAC', key, message);
  // Dynamic truncation (RFC 4226 §5.3): the low nibble of the last byte picks a 4-byte window
  // (offset 0–15, so it always fits even in a 20-byte SHA-1 MAC). Masking the top bit avoids
  // signed/unsigned ambiguity. The RFC uses the same rule for SHA-256 and SHA-512 MACs.
  const offset = new Uint8Array(mac)[mac.byteLength - 1] & 0x0f;
  const binary = new DataView(mac).getUint32(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/**
 * @param {{ secret: string|Uint8Array, counter: number, algorithm?: string, digits?: number }} options
 * @returns {Promise<string>}
 */
export async function hotp({ secret, counter, algorithm = 'SHA1', digits = 6 } = {}) {
  // Validate the cheap inputs first so a bad call never decodes or imports the secret.
  assertDigits(digits);
  assertCounter(counter);
  const key = await importHmacKey(secret, algorithm);
  return hotpFromKey(key, counter, digits);
}

/**
 * @param {{ secret: string|Uint8Array, period?: number, timestamp?: number, algorithm?: string, digits?: number }} options
 *   `timestamp` is in milliseconds since the Unix epoch; `period` in seconds.
 * @returns {Promise<string>}
 */
export async function totp({
  secret,
  period = 30,
  timestamp = Date.now(),
  algorithm = 'SHA1',
  digits = 6,
} = {}) {
  return hotp({ secret, counter: timeStep(timestamp, period), algorithm, digits });
}

/**
 * RFC 6238 time step T, using exactly the spec's expression.
 * @param {number} timestamp     ms since the Unix epoch
 * @param {number} [period=30]   seconds
 * @returns {number}
 */
export function timeStep(timestamp, period = 30) {
  assertTimestamp(timestamp);
  assertPeriod(period);
  return Math.floor(timestamp / 1000 / period);
}

/**
 * Whole seconds left in the current step, from `period` (just rolled over) down to 1. This is
 * the number shown inside the countdown ring.
 * @param {number} timestamp     ms since the Unix epoch
 * @param {number} [period=30]   seconds
 * @returns {number}
 */
export function secondsRemaining(timestamp, period = 30) {
  assertTimestamp(timestamp);
  assertPeriod(period);
  return period - (Math.floor(timestamp / 1000) % period);
}

/**
 * Milliseconds left in the current step, in (0, period × 1000]. Drives the ring's progress.
 * @param {number} timestamp     ms since the Unix epoch
 * @param {number} [period=30]   seconds
 * @returns {number}
 */
export function msRemaining(timestamp, period = 30) {
  assertTimestamp(timestamp);
  assertPeriod(period);
  return period * 1000 - (timestamp % (period * 1000));
}

/**
 * Freezes a list and each of its entries, so callers cannot alter the published vectors.
 * @template T
 * @param {T[]} list
 * @returns {ReadonlyArray<Readonly<T>>}
 */
const freezeAll = (list) => Object.freeze(list.map((entry) => Object.freeze(entry)));

/**
 * The published test vectors (spec §3.3). The keys are the public RFC test keys, not user data.
 * - `secrets`: the keys as ASCII text, exactly as printed in the RFCs.
 * - `base32Secrets`: the same keys in Base32, the form the app stores and decodes.
 * - `hotp`: RFC 4226 Appendix D: SHA1 key, 6 digits.
 * - `totp`: RFC 6238 Appendix B: 8 digits, 30-second period, `time` in Unix SECONDS.
 */
export const TEST_VECTORS = Object.freeze({
  secrets: Object.freeze({
    SHA1: '12345678901234567890',
    SHA256: '12345678901234567890123456789012',
    SHA512: '1234567890123456789012345678901234567890123456789012345678901234',
  }),
  base32Secrets: Object.freeze({
    SHA1: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    SHA256: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA',
    SHA512:
      'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA',
  }),
  hotp: freezeAll([
    { counter: 0, expected: '755224' },
    { counter: 1, expected: '287082' },
    { counter: 2, expected: '359152' },
    { counter: 3, expected: '969429' },
    { counter: 4, expected: '338314' },
    { counter: 5, expected: '254676' },
    { counter: 6, expected: '287922' },
    { counter: 7, expected: '162583' },
    { counter: 8, expected: '399871' },
    { counter: 9, expected: '520489' },
  ]),
  totp: freezeAll([
    { time: 59, algorithm: 'SHA1', expected: '94287082' },
    { time: 59, algorithm: 'SHA256', expected: '46119246' },
    { time: 59, algorithm: 'SHA512', expected: '90693936' },
    { time: 1111111109, algorithm: 'SHA1', expected: '07081804' },
    { time: 1111111109, algorithm: 'SHA256', expected: '68084774' },
    { time: 1111111109, algorithm: 'SHA512', expected: '25091201' },
    { time: 1111111111, algorithm: 'SHA1', expected: '14050471' },
    { time: 1111111111, algorithm: 'SHA256', expected: '67062674' },
    { time: 1111111111, algorithm: 'SHA512', expected: '99943326' },
    { time: 1234567890, algorithm: 'SHA1', expected: '89005924' },
    { time: 1234567890, algorithm: 'SHA256', expected: '91819424' },
    { time: 1234567890, algorithm: 'SHA512', expected: '93441116' },
    { time: 2000000000, algorithm: 'SHA1', expected: '69279037' },
    { time: 2000000000, algorithm: 'SHA256', expected: '90698825' },
    { time: 2000000000, algorithm: 'SHA512', expected: '38618901' },
    { time: 20000000000, algorithm: 'SHA1', expected: '65353130' },
    { time: 20000000000, algorithm: 'SHA256', expected: '77737706' },
    { time: 20000000000, algorithm: 'SHA512', expected: '47863826' },
  ]),
});

/**
 * @typedef {Object} SelfTestResult
 * @property {string} id        stable id, e.g. "hotp-3" or "totp-sha256-1111111109"
 * @property {string} label     human-readable description
 * @property {string} expected  the code published in the RFC
 * @property {string} actual    the code computed here, or "error" if computing it failed
 * @property {boolean} pass
 */

/**
 * Runs all 28 published vectors (10 HOTP + 18 TOTP) through the same path the app uses for
 * real accounts: Base32 secret → importHmacKey → timeStep → hotpFromKey. Never throws; a
 * failure is reported on the affected vector as `actual: 'error'`, `pass: false`.
 * @returns {Promise<SelfTestResult[]>}
 */
export async function selfTest() {
  /** @type {Map<string, Promise<CryptoKey>>} one imported key per algorithm */
  const keys = new Map();
  const keyFor = (algorithm) => {
    if (!keys.has(algorithm)) {
      keys.set(algorithm, importHmacKey(TEST_VECTORS.base32Secrets[algorithm], algorithm));
    }
    return keys.get(algorithm);
  };

  const cases = [
    ...TEST_VECTORS.hotp.map(({ counter, expected }) => ({
      id: `hotp-${counter}`,
      label: `RFC 4226 · HOTP SHA-1 · counter ${counter}`,
      expected,
      compute: async () => hotpFromKey(await keyFor('SHA1'), counter, 6),
    })),
    ...TEST_VECTORS.totp.map(({ time, algorithm, expected }) => ({
      id: `totp-${algorithm.toLowerCase()}-${time}`,
      label: `RFC 6238 · TOTP ${WEBCRYPTO_NAMES[algorithm]} · t = ${time}`,
      expected,
      compute: async () => hotpFromKey(await keyFor(algorithm), timeStep(time * 1000, 30), 8),
    })),
  ];

  return Promise.all(
    cases.map(async ({ compute, ...entry }) => {
      let actual;
      try {
        actual = await compute();
      } catch {
        actual = 'error';
      }
      return { ...entry, actual, pass: actual === entry.expected };
    }),
  );
}
