/**
 * Per-account HMAC key cache for the unlocked vault (spec §3.2 "Performance").
 *
 * Importing a key means decoding the Base32 secret and calling crypto.subtle.importKey, so it
 * happens once per account and the CryptoKey is reused for every code: the current step, the
 * next step and each HOTP counter. Entries hold a Promise<CryptoKey>, so concurrent callers share
 * one import. Keys are non-extractable and sign-only. Call clearKeyCache() on lock.
 */

import { hotpFromKey, importHmacKey } from './totp.js';

/**
 * @typedef {Object} CodeAccount  the Account fields this module reads
 * @property {string} id
 * @property {number} updatedAt  bumped on every account change
 * @property {string} secret     canonical Base32
 * @property {string} algorithm  'SHA1' | 'SHA256' | 'SHA512'
 * @property {number} digits     6, 7 or 8
 */

/**
 * account id → its single cache entry. `cacheKey` is `${id}:${updatedAt}:${algorithm}`, so an
 * edited account (new updatedAt) or a changed algorithm never reuses an old key.
 * @type {Map<string, { cacheKey: string, secret: string, promise: Promise<CryptoKey> }>}
 */
const cache = new Map();

/**
 * @param {CodeAccount} account
 * @returns {Promise<CryptoKey>}
 */
function keyFor(account) {
  const { id, updatedAt, algorithm, secret } = account;
  if (typeof id !== 'string' || id === '' || !Number.isFinite(updatedAt)) {
    // An unsaved draft has no stable identity; caching it could hand one draft another's key.
    return importHmacKey(secret, algorithm);
  }
  const cacheKey = `${id}:${updatedAt}:${algorithm}`;
  const cached = cache.get(id);
  // Also comparing the secret is a cheap safety net in case a secret ever changes without an
  // updatedAt bump: a wrong code is the worst failure an authenticator can have.
  if (cached && cached.cacheKey === cacheKey && cached.secret === secret) return cached.promise;

  const entry = { cacheKey, secret, promise: importHmacKey(secret, algorithm) };
  cache.set(id, entry); // one entry per account: this evicts any stale key for the same id
  entry.promise.catch(() => {
    // A failed import must not stick: forget it so a later call retries. The caller still
    // receives the rejection through its own await.
    if (cache.get(id) === entry) cache.delete(id);
  });
  return entry.promise;
}

/**
 * The code of an account for one counter value.
 * TOTP: pass timeStep(now, account.period), or that + 1 for the upcoming code.
 * HOTP: pass account.counter.
 * @param {CodeAccount} account
 * @param {number} counterOrStep
 * @returns {Promise<string>}  zero-padded code with account.digits digits
 */
export async function codeAt(account, counterOrStep) {
  if (!account || typeof account !== 'object') throw new TypeError('codeAt needs an account.');
  const key = await keyFor(account);
  return hotpFromKey(key, counterOrStep, account.digits);
}

/**
 * Drops every cached key (on lock and when leaving demo mode). This releases our references so
 * the garbage collector can reclaim the keys; like all memory clearing in JavaScript it is
 * best-effort, which is why the keys are non-extractable in the first place.
 */
export function clearKeyCache() {
  cache.clear();
}
