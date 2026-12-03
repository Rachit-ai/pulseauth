/**
 * PulseAuth vault (spec §4, contract §3): the ONLY module that reads or writes the encrypted
 * envelope in localStorage, and the only holder of the derived AES key.
 *
 * Envelope at localStorage "pulseauth:vault" (binary fields are standard, padded Base64):
 *   { app: "PulseAuth", version: 1,
 *     kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600000 },
 *     salt: <16 bytes>, iv: <12 bytes>, ciphertext: <AES-GCM output, ends with a 16-byte tag> }
 * The plaintext is JSON.stringify(payload) with payload = { schema: 1, accounts, meta }, so issuer
 * names, account names, secrets, counters and timestamps exist only inside the ciphertext.
 *
 * Crypto, deliberately small and boring, WebCrypto only:
 *   passphrase --NFKC--> UTF-8 --PBKDF2-HMAC-SHA-256(16-byte random salt, iterations)-->
 *   AES-256-GCM key (non-extractable, usages encrypt/decrypt)
 *   --encrypt(fresh random 12-byte IV on EVERY write)--> ciphertext.
 * GCM authenticates the ciphertext, so a wrong passphrase, any flipped bit in iv / ciphertext /
 * tag and undecodable plaintext all fail identically; the UI shows one message for all of them.
 *
 * Writes (create, save, passphrase change, iteration upgrade) run one at a time on a single
 * promise chain, and each ends in exactly ONE localStorage.setItem of a complete envelope string,
 * so storage only ever holds the old complete envelope or the new one. Before writing, a save
 * checks that storage still holds the envelope this tab last wrote or read; if another tab
 * changed it, the save is refused instead of silently overwriting newer data.
 *
 * Nothing here deletes or replaces data except wipe() and createVault(…, { overwrite: true }),
 * which the UI calls only after a typed confirmation. Damaged or unsupported envelopes are
 * reported (and exportBackup() copies them out as found), never repaired or removed automatically.
 *
 * Memory hygiene is best-effort: lock() drops the only reference to the CryptoKey and temporary
 * byte arrays (encoded passphrase, plaintext) are zero-filled after use, but JavaScript cannot
 * wipe strings (the passphrase, the JSON text) or force garbage collection.
 */
import { newAccountId, sanitizeAccount } from './accounts.js';

export const VAULT_KEY = 'pulseauth:vault';
export const DEFAULT_ITERATIONS = 600000;
export const MIN_ITERATIONS = 100000;
export const MAX_ITERATIONS = 5000000;
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
export const GENERIC_UNLOCK_ERROR = 'Incorrect passphrase or damaged vault';

const APP_NAME = 'PulseAuth';
const FORMAT_VERSION = 1;
const PAYLOAD_SCHEMA = 1;
const KDF_NAME = 'PBKDF2';
const KDF_HASH = 'SHA-256';
const SALT_BYTES = 16;
const IV_BYTES = 12; // 96-bit IV: the size AES-GCM is specified and optimised for
const GCM_TAG_BYTES = 16; // WebCrypto's default 128-bit tag, appended to the ciphertext
const PROBE_KEY = '__pulseauth_probe__';

const MSG_STORAGE_UNAVAILABLE =
  'Browser storage is unavailable or disabled (some private-browsing modes block it), so the vault could not be saved.';
const MSG_STORAGE_FULL =
  'Browser storage is full, so the vault could not be saved. Private-browsing windows can also cause this: free up space or use a normal window, then try again.';
const MSG_STORAGE_READ =
  'Browser storage is unavailable or disabled (some private-browsing modes block it), so the vault could not be read.';
const MSG_STORAGE_ERASE = 'The vault could not be erased because browser storage is unavailable or disabled.';
const MSG_CHANGED_ELSEWHERE =
  'Not saved: the vault was changed in another tab or window. Lock and unlock to load the latest version.';
const MSG_REPLACED = 'Not saved: the vault was replaced or erased before this change could be written.';
const MSG_LOCKED = 'The vault is locked. Unlock it and try again.';

/**
 * @typedef {'BAD_PASSPHRASE'|'UNSUPPORTED_VERSION'|'CORRUPT'|'NO_VAULT'|'LOCKED'|'STORAGE'|
 *           'INVALID_BACKUP'|'NO_CRYPTO'|'EXISTS'} VaultErrorCode
 */
/** @typedef {import('./accounts.js').Account} Account */
/**
 * @typedef {Object} Payload
 * @property {1} schema
 * @property {Account[]} accounts
 * @property {{ createdAt: number, lastBackupAt: number|null, updatedAt: number }} meta
 */
/**
 * @typedef {Object} Envelope
 * @property {'PulseAuth'} app
 * @property {1} version
 * @property {{ name: 'PBKDF2', hash: 'SHA-256', iterations: number }} kdf
 * @property {string} salt
 * @property {string} iv
 * @property {string} ciphertext
 */

/** @type {Record<VaultErrorCode, string>} */
const DEFAULT_MESSAGES = {
  BAD_PASSPHRASE: GENERIC_UNLOCK_ERROR,
  UNSUPPORTED_VERSION: "This vault was created by a newer version of PulseAuth and can't be opened here.",
  CORRUPT: "The stored vault is damaged and can't be opened.",
  NO_VAULT: 'There is no vault on this device.',
  LOCKED: MSG_LOCKED,
  STORAGE: MSG_STORAGE_UNAVAILABLE,
  INVALID_BACKUP: 'This file is not a valid PulseAuth backup.',
  NO_CRYPTO:
    'This browser does not provide the Web Crypto API here. Open PulseAuth over HTTPS in an up-to-date browser.',
  EXISTS:
    'A vault already exists on this device (it may have been created in another tab). Unlock it, or restore a backup to replace it.',
};

export class VaultError extends Error {
  /**
   * @param {VaultErrorCode} code
   * @param {string} [message] plain-language text; never contains secrets or passphrases
   */
  constructor(code, message) {
    super(message || DEFAULT_MESSAGES[code] || 'Vault error.');
    this.name = 'VaultError';
    /** @type {VaultErrorCode} */
    this.code = code;
  }
}

// ---------------------------------------------------------------------------------------------
// Module-private state. The CryptoKey lives ONLY here: never exported, never put on a global,
// never serialised, never handed to React.
// ---------------------------------------------------------------------------------------------

/**
 * Key material of the unlocked vault, or null while locked.
 * @type {{ key: CryptoKey, saltB64: string, iterations: number, lineage: number } | null}
 */
let keyState = null;
/** Bumped whenever the stored vault is replaced (createVault) or erased (wipe). */
let lineage = 0;
/** Bumped by every lock(); an unlock or passphrase change that straddles a lock is abandoned. */
let lockEpoch = 0;
/**
 * The envelope string this module last wrote or read, and its salt (neither is secret: both are
 * in localStorage anyway). Used to refuse writes over data another tab changed.
 * @type {{ text: string, saltB64: string } | null}
 */
let known = null;
/** navigator.storage.persist() is requested once per page session, after the first write. */
let persistRequested = false;
/** Single promise chain that serialises every operation that writes the envelope. */
let queue = Promise.resolve();
/** Test hook: undefined = use globalThis.localStorage. */
let storageOverride;

// ---------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------

/**
 * Test hook: use `storage` (any object with getItem/setItem/removeItem) instead of
 * globalThis.localStorage; pass null/undefined to go back to the default. Switching storage also
 * locks the vault, so no key or cached envelope from the old storage leaks into the new one.
 * @param {Storage|null|undefined} storage
 */
export function setStorage(storage) {
  storageOverride = storage === null || storage === undefined ? undefined : storage;
  lock();
  known = null;
}

/** @returns {Storage|null} */
function getStorage() {
  if (storageOverride !== undefined) return storageOverride;
  try {
    // Merely reading `localStorage` throws in some sandboxed iframes and with storage blocked.
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** @returns {string|null} the stored envelope text; throws VaultError('STORAGE') */
function readRaw() {
  const storage = getStorage();
  if (!storage) throw new VaultError('STORAGE', MSG_STORAGE_READ);
  try {
    return storage.getItem(VAULT_KEY);
  } catch {
    throw new VaultError('STORAGE', MSG_STORAGE_READ);
  }
}

/** @param {unknown} err */
function isQuotaError(err) {
  const name = /** @type {{ name?: unknown }} */ (err)?.name;
  const code = /** @type {{ code?: unknown }} */ (err)?.code;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22;
}

/**
 * The single write path: ONE setItem of a complete envelope string.
 * @param {string} text
 */
function writeRaw(text) {
  const storage = getStorage();
  if (!storage) throw new VaultError('STORAGE', MSG_STORAGE_UNAVAILABLE);
  try {
    storage.setItem(VAULT_KEY, text);
  } catch (err) {
    throw new VaultError('STORAGE', isQuotaError(err) ? MSG_STORAGE_FULL : MSG_STORAGE_UNAVAILABLE);
  }
}

/** Asks the browser not to evict our storage; once per page session, fire-and-forget. */
function requestPersistence() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    const pending = globalThis.navigator?.storage?.persist?.();
    if (pending && typeof pending.then === 'function') pending.then(undefined, () => {});
  } catch {
    // Unsupported or refused: persistence is only an optimisation.
  }
}

/** → true when storage accepts a write (probe key set, then removed). */
export function storageAvailable() {
  try {
    const storage = getStorage();
    if (!storage) return false;
    storage.setItem(PROBE_KEY, '1');
    storage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** → true when an envelope is stored (even a damaged one); false if storage throws. */
export function hasVault() {
  try {
    const storage = getStorage();
    return !!storage && storage.getItem(VAULT_KEY) !== null;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Base64 (standard alphabet, padded) and randomness
// ---------------------------------------------------------------------------------------------

/** @param {Uint8Array} bytes */
function bytesToBase64(bytes) {
  let binary = '';
  // Chunked so String.fromCharCode never receives more arguments than the engine allows.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(binary);
}

/**
 * Strict standard Base64: A–Z a–z 0–9 + /, length a multiple of 4, '=' only as 1–2 trailing pad
 * characters, no whitespace. (atob alone is lenient: it ignores whitespace and missing padding.)
 * @param {unknown} text
 */
function isStrictBase64(text) {
  if (typeof text !== 'string' || text.length % 4 !== 0) return false;
  let end = text.length;
  if (end > 0 && text.charCodeAt(end - 1) === 61) end -= 1; // '='
  if (end > 0 && text.charCodeAt(end - 1) === 61) end -= 1;
  for (let i = 0; i < end; i += 1) {
    const c = text.charCodeAt(i);
    const valid =
      (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47;
    if (!valid) return false;
  }
  return true;
}

/** @param {unknown} text → Uint8Array, or null when not strict standard Base64 */
function base64ToBytes(text) {
  if (!isStrictBase64(text)) return null;
  let binary;
  try {
    binary = atob(/** @type {string} */ (text));
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** @returns {Crypto} the global WebCrypto object, or throws VaultError('NO_CRYPTO') */
function webCrypto() {
  const api = globalThis.crypto;
  if (!api || !api.subtle || typeof api.getRandomValues !== 'function') {
    throw new VaultError('NO_CRYPTO');
  }
  return api;
}

/** @param {number} length → CSPRNG bytes (never Math.random) */
function randomBytes(length) {
  return webCrypto().getRandomValues(new Uint8Array(length));
}

// ---------------------------------------------------------------------------------------------
// Key derivation and AES-GCM
// ---------------------------------------------------------------------------------------------

/**
 * PBKDF2-HMAC-SHA-256 → non-extractable AES-256-GCM key.
 * @param {string} passphrase
 * @param {Uint8Array} salt 16 random bytes
 * @param {number} iterations
 * @returns {Promise<CryptoKey>}
 */
async function deriveKey(passphrase, salt, iterations) {
  const { subtle } = webCrypto();
  // NFKC: the same visible passphrase must give the same key on every device and keyboard
  // (precomposed "é" vs "e" + combining accent, full-width digits from an IME, …).
  const passphraseBytes = new TextEncoder().encode(passphrase.normalize('NFKC'));
  try {
    const material = await subtle.importKey('raw', passphraseBytes, 'PBKDF2', false, ['deriveKey']);
    return await subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material,
      { name: 'AES-GCM', length: 256 },
      false, // non-extractable: the raw key can never be read back out of WebCrypto
      ['encrypt', 'decrypt'],
    );
  } finally {
    // WebCrypto copied the bytes when importKey was called; zero our copy (best-effort).
    passphraseBytes.fill(0);
  }
}

/**
 * Encrypts JSON.stringify(payload) under a FRESH random 96-bit IV. Reusing an IV with the same
 * key would break GCM, so the IV is generated here and nowhere else. (Random IVs are safe far
 * beyond any realistic number of saves per key; a passphrase change starts a new key anyway.)
 * @param {CryptoKey} key
 * @param {Payload} payload
 * @returns {Promise<{ iv: Uint8Array, ciphertext: Uint8Array }>}
 */
async function encryptPayload(key, payload) {
  const { subtle } = webCrypto();
  const iv = randomBytes(IV_BYTES);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  try {
    const ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
    return { iv, ciphertext };
  } finally {
    plaintext.fill(0);
  }
}

/**
 * Decrypts and parses the payload. Throws on a wrong key, any tampering (GCM tag mismatch),
 * invalid UTF-8, invalid JSON or an invalid payload shape.
 * @param {CryptoKey} key
 * @param {Uint8Array} iv
 * @param {Uint8Array} ciphertext
 * @returns {Promise<Payload>}
 */
async function decryptPayload(key, iv, ciphertext) {
  const { subtle } = webCrypto();
  const plaintext = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext));
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    return normalizePayload(JSON.parse(json));
  } finally {
    plaintext.fill(0);
  }
}

function badPassphrase() {
  return new VaultError('BAD_PASSPHRASE', GENERIC_UNLOCK_ERROR);
}

/**
 * Derives the key for `env` and decrypts it. EVERY failure (wrong passphrase, tampered or
 * truncated data, bad JSON, bad payload) becomes the same BAD_PASSPHRASE error, because AES-GCM
 * cannot tell them apart and the UI must not pretend it can. NO_CRYPTO is reported as itself.
 * @param {unknown} passphrase
 * @param {{ salt: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array, iterations: number }} env
 * @returns {Promise<{ key: CryptoKey, payload: Payload }>}
 */
async function openEnvelope(passphrase, env) {
  webCrypto();
  if (typeof passphrase !== 'string' || passphrase.length === 0) throw badPassphrase();
  try {
    const key = await deriveKey(passphrase, env.salt, env.iterations);
    const payload = await decryptPayload(key, env.iv, env.ciphertext);
    return { key, payload };
  } catch {
    throw badPassphrase();
  }
}

// ---------------------------------------------------------------------------------------------
// Envelope structure
// ---------------------------------------------------------------------------------------------

/** @param {unknown} value */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function isTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Structural validation of an envelope; no crypto. Each failure has its own plain-language message.
 * @param {unknown} obj
 * @param {'vault'|'backup'} kind  stored vault → code CORRUPT; backup file → INVALID_BACKUP
 */
function validateEnvelope(obj, kind) {
  const isBackup = kind === 'backup';
  const subject = isBackup ? 'This backup' : 'The stored vault';
  /** @param {string} message */
  const fail = (message) => new VaultError(isBackup ? 'INVALID_BACKUP' : 'CORRUPT', message);

  if (!isPlainObject(obj)) {
    throw fail(
      isBackup
        ? 'This file contains JSON, but not a PulseAuth backup.'
        : 'The stored vault data is not in PulseAuth format.',
    );
  }
  if (obj.app !== APP_NAME) {
    // Never echo obj.app: it is arbitrary text from the file.
    throw fail(
      isBackup
        ? 'This file is not a PulseAuth backup: it does not say it was made by PulseAuth.'
        : 'The stored vault data was not written by PulseAuth.',
    );
  }
  if (obj.version !== FORMAT_VERSION) {
    if (typeof obj.version === 'number' && Number.isFinite(obj.version) && obj.version > FORMAT_VERSION) {
      throw new VaultError(
        'UNSUPPORTED_VERSION',
        `This ${isBackup ? 'backup' : 'vault'} was created by a newer version of PulseAuth (version ${obj.version}) and can't be opened here.`,
      );
    }
    throw fail(`${subject} has an unknown format version.`);
  }

  const kdf = obj.kdf;
  if (!isPlainObject(kdf) || kdf.name !== KDF_NAME || kdf.hash !== KDF_HASH) {
    throw fail(`${subject} uses an unsupported key derivation (PulseAuth uses PBKDF2 with SHA-256).`);
  }
  const iterations = kdf.iterations;
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw fail(
      `${subject} has an invalid iteration count: it must be a whole number from ${MIN_ITERATIONS.toLocaleString('en-US')} to ${MAX_ITERATIONS.toLocaleString('en-US')}.`,
    );
  }

  const salt = base64ToBytes(obj.salt);
  if (!salt || salt.length !== SALT_BYTES) {
    throw fail(`${subject} has an invalid salt (expected ${SALT_BYTES} bytes of Base64).`);
  }
  const iv = base64ToBytes(obj.iv);
  if (!iv || iv.length !== IV_BYTES) {
    throw fail(`${subject} has an invalid IV (expected ${IV_BYTES} bytes of Base64).`);
  }
  const ciphertext = base64ToBytes(obj.ciphertext);
  if (!ciphertext) {
    throw fail(`${subject} has missing or damaged encrypted data (it is not valid Base64).`);
  }
  if (ciphertext.length < GCM_TAG_BYTES) {
    // Even an empty plaintext produces a 16-byte authentication tag.
    throw fail(`${subject} has incomplete encrypted data (too short to be valid).`);
  }

  /** @type {Envelope} */
  const envelope = {
    app: APP_NAME,
    version: FORMAT_VERSION,
    kdf: { name: KDF_NAME, hash: KDF_HASH, iterations },
    salt: /** @type {string} */ (obj.salt),
    iv: /** @type {string} */ (obj.iv),
    ciphertext: /** @type {string} */ (obj.ciphertext),
  };
  return { envelope, iterations, salt, iv, ciphertext, saltB64: envelope.salt };
}

/** @param {string} text the stored string → validated envelope parts (CORRUPT / UNSUPPORTED_VERSION) */
function parseStoredEnvelope(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new VaultError('CORRUPT', 'The stored vault is not valid JSON.');
  }
  return validateEnvelope(obj, 'vault');
}

/**
 * @param {number} iterations
 * @param {string} saltB64
 * @param {Uint8Array} iv
 * @param {Uint8Array} ciphertext
 */
function serializeEnvelope(iterations, saltB64, iv, ciphertext) {
  /** @type {Envelope} */
  const envelope = {
    app: APP_NAME,
    version: FORMAT_VERSION,
    kdf: { name: KDF_NAME, hash: KDF_HASH, iterations },
    salt: saltB64,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
  };
  return JSON.stringify(envelope);
}

// ---------------------------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------------------------

/**
 * A new, empty payload.
 * @param {number} [now]
 * @returns {Payload}
 */
export function emptyPayload(now = Date.now()) {
  return { schema: PAYLOAD_SCHEMA, accounts: [], meta: { createdAt: now, lastBackupAt: null, updatedAt: now } };
}

/**
 * Validates and coerces a (decrypted or about-to-be-encrypted) payload. Every account goes through
 * accounts.sanitizeAccount(); demo samples (demoSample: true) are dropped because they must never
 * be persisted; duplicate ids get a fresh id; meta gets defaults. Throws VaultError('CORRUPT').
 * @param {unknown} obj
 * @returns {Payload}
 */
export function normalizePayload(obj) {
  if (!isPlainObject(obj)) throw new VaultError('CORRUPT', 'The vault contents are not in the expected format.');
  if (obj.schema !== PAYLOAD_SCHEMA) throw new VaultError('CORRUPT', 'The vault contents use an unknown schema.');
  if (!Array.isArray(obj.accounts)) throw new VaultError('CORRUPT', 'The vault contents have no account list.');

  const ids = new Set();
  /** @type {Account[]} */
  const accounts = [];
  obj.accounts.forEach((item, index) => {
    if (isPlainObject(item) && item.demoSample === true) return;
    let account;
    try {
      account = sanitizeAccount(item);
    } catch {
      // Never echo account data: it may contain the secret.
      throw new VaultError('CORRUPT', `Account ${index + 1} in the vault is damaged.`);
    }
    if (ids.has(account.id)) account = { ...account, id: newAccountId() };
    ids.add(account.id);
    accounts.push(account);
  });

  const meta = isPlainObject(obj.meta) ? obj.meta : {};
  const createdAt = isTimestamp(meta.createdAt) ? meta.createdAt : Date.now();
  const lastBackupAt = isTimestamp(meta.lastBackupAt) ? meta.lastBackupAt : null;
  const updatedAt = isTimestamp(meta.updatedAt) ? meta.updatedAt : createdAt;
  return { schema: PAYLOAD_SCHEMA, accounts, meta: { createdAt, lastBackupAt, updatedAt } };
}

// ---------------------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------------------

/**
 * Runs `task` after every previously queued vault write has settled.
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function enqueue(task) {
  const run = queue.then(task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** @param {unknown} passphrase */
function assertNewPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new TypeError('A non-empty passphrase is required.');
  }
}

/**
 * Structural check of the stored vault, without decrypting anything.
 * @returns {{ state: 'none'|'ok'|'damaged'|'unsupported', message?: string, iterations?: number }}
 */
export function inspectVault() {
  let text;
  try {
    text = readRaw();
  } catch {
    return { state: 'none' };
  }
  if (text === null) return { state: 'none' };
  try {
    return { state: 'ok', iterations: parseStoredEnvelope(text).iterations };
  } catch (err) {
    if (err instanceof VaultError && err.code === 'UNSUPPORTED_VERSION') {
      return { state: 'unsupported', message: err.message };
    }
    return { state: 'damaged', message: err instanceof VaultError ? err.message : DEFAULT_MESSAGES.CORRUPT };
  }
}

/**
 * Creates (or, with overwrite, replaces) the vault: fresh 16-byte salt, DEFAULT_ITERATIONS, fresh
 * IV, ONE setItem. On success the derived key stays in memory (the vault is unlocked).
 * @param {string} passphrase
 * @param {Payload} [payload]
 * @param {{ overwrite?: boolean }} [options]
 * @returns {Promise<Payload>} the normalized payload that was encrypted
 */
export async function createVault(passphrase, payload = emptyPayload(), { overwrite = false } = {}) {
  assertNewPassphrase(passphrase);
  webCrypto();
  const normalized = normalizePayload(payload);
  if (!overwrite && hasVault()) throw new VaultError('EXISTS');

  return enqueue(async () => {
    if (!overwrite && hasVault()) throw new VaultError('EXISTS');
    const salt = randomBytes(SALT_BYTES);
    const key = await deriveKey(passphrase, salt, DEFAULT_ITERATIONS);
    const { iv, ciphertext } = await encryptPayload(key, normalized);
    const saltB64 = bytesToBase64(salt);
    const text = serializeEnvelope(DEFAULT_ITERATIONS, saltB64, iv, ciphertext);
    // Check again after the slow derivation: another tab may have created a vault meanwhile.
    if (!overwrite && hasVault()) throw new VaultError('EXISTS');
    writeRaw(text);

    // A new vault identity: saves still queued for the previous vault must not land on this one.
    lineage += 1;
    keyState = { key, saltB64, iterations: DEFAULT_ITERATIONS, lineage };
    known = { text, saltB64 };
    requestPersistence();
    return normalized;
  });
}

/**
 * Re-derives at DEFAULT_ITERATIONS with a new salt and re-saves (fresh IV, one setItem).
 * Returns the new key state, or null on ANY failure, in which case the old key and the old
 * envelope stay exactly as they were.
 * @param {string} passphrase
 * @param {Payload} payload
 * @param {string} previousText the envelope string that was just decrypted
 * @param {number} startEpoch
 */
async function upgradeIterations(passphrase, payload, previousText, startEpoch) {
  try {
    const salt = randomBytes(SALT_BYTES);
    const key = await deriveKey(passphrase, salt, DEFAULT_ITERATIONS);
    const { iv, ciphertext } = await encryptPayload(key, payload);
    const saltB64 = bytesToBase64(salt);
    const text = serializeEnvelope(DEFAULT_ITERATIONS, saltB64, iv, ciphertext);
    // Don't re-key a vault that was locked meanwhile, and never clobber a concurrent change.
    if (lockEpoch !== startEpoch || readRaw() !== previousText) return null;
    writeRaw(text);
    known = { text, saltB64 };
    requestPersistence();
    return { key, saltB64, iterations: DEFAULT_ITERATIONS, lineage };
  } catch {
    return null;
  }
}

/**
 * Unlocks the stored vault.
 * - No vault → NO_VAULT; structurally invalid envelope → CORRUPT; newer format → UNSUPPORTED_VERSION.
 * - Wrong passphrase, tampering, bad JSON → BAD_PASSPHRASE with GENERIC_UNLOCK_ERROR.
 * - Stored iterations below DEFAULT_ITERATIONS → silently re-derived with a new salt and re-saved;
 *   if that upgrade fails the unlock still succeeds with the old key and envelope.
 * Nothing is ever deleted or overwritten because of a failure.
 * @param {string} passphrase
 * @returns {Promise<Payload>}
 */
export async function unlock(passphrase) {
  webCrypto();
  const startEpoch = lockEpoch;
  return enqueue(async () => {
    const text = readRaw();
    if (text === null) throw new VaultError('NO_VAULT');
    const env = parseStoredEnvelope(text);
    const { key, payload } = await openEnvelope(passphrase, env);

    let state = { key, saltB64: env.saltB64, iterations: env.iterations, lineage };
    known = { text, saltB64: env.saltB64 };
    if (env.iterations < DEFAULT_ITERATIONS) {
      const upgraded = await upgradeIterations(/** @type {string} */ (passphrase), payload, text, startEpoch);
      if (upgraded) state = upgraded;
    }
    if (lockEpoch !== startEpoch) {
      throw new VaultError('LOCKED', 'The vault was locked before unlocking finished. Try again.');
    }
    keyState = state;
    return payload;
  });
}

/**
 * Encrypts and stores `payload` under the current key with a fresh IV and the same salt.
 * The key is captured when save() is called, so a save requested just before an auto-lock
 * still lands. Rejects with LOCKED (no key, or the vault was replaced / changed in another tab),
 * STORAGE (setItem failed; the previous envelope is untouched) or CORRUPT (invalid payload).
 * @param {Payload} payload
 * @returns {Promise<Payload>} the normalized payload that was written
 */
export function save(payload) {
  const captured = keyState;
  if (!captured) return Promise.reject(new VaultError('LOCKED'));
  let normalized;
  try {
    normalized = normalizePayload(payload);
  } catch (err) {
    return Promise.reject(err);
  }

  return enqueue(async () => {
    if (captured.lineage !== lineage) throw new VaultError('LOCKED', MSG_REPLACED);
    // A passphrase change queued ahead of this save may have re-keyed the vault: use the live key
    // when there is one; if the vault was locked meanwhile, finish with the key captured above.
    const state = keyState ?? captured;
    const { iv, ciphertext } = await encryptPayload(state.key, normalized);
    const text = serializeEnvelope(state.iterations, state.saltB64, iv, ciphertext);

    // Last check and the write run synchronously together, so nothing in this tab can interleave.
    if (!known || readRaw() !== known.text) throw new VaultError('LOCKED', MSG_CHANGED_ELSEWHERE);
    if (state.saltB64 !== known.saltB64) throw new VaultError('LOCKED', MSG_LOCKED);
    writeRaw(text);
    known = { text, saltB64: state.saltB64 };
    requestPersistence();
    return normalized;
  });
}

/**
 * Forgets the module-private CryptoKey and abandons any unlock / passphrase change still in
 * progress. Dropping the reference lets the key be garbage-collected; JavaScript offers no way to
 * zero memory on demand, so this is best-effort like every in-browser wipe.
 */
export function lock() {
  keyState = null;
  lockEpoch += 1;
}

export function isUnlocked() {
  return keyState !== null;
}

/**
 * Checks a passphrase against the stored vault (derive with its salt/iterations, test-decrypt).
 * Changes nothing; any failure → false.
 * @param {string} passphrase
 * @returns {Promise<boolean>}
 */
export async function verifyPassphrase(passphrase) {
  try {
    const text = readRaw();
    if (text === null) return false;
    await openEnvelope(passphrase, parseStoredEnvelope(text));
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-encrypts `payload` under a new passphrase: verify current against the stored envelope →
 * new 16-byte salt → new key at DEFAULT_ITERATIONS → fresh IV → ONE setItem → only then swap the
 * in-memory key. Requires the vault to be unlocked. If the vault is locked, replaced or changed in
 * another tab before the write, nothing is written.
 * The work factor never goes down: should the stored count already be above DEFAULT_ITERATIONS
 * (raised by a newer release), that higher count is kept.
 * @param {string} currentPassphrase
 * @param {string} newPassphrase
 * @param {Payload} payload  the latest committed payload
 * @returns {Promise<Payload>} the normalized payload that was written
 */
export async function changePassphrase(currentPassphrase, newPassphrase, payload) {
  assertNewPassphrase(newPassphrase);
  webCrypto();
  if (!keyState) throw new VaultError('LOCKED');
  const normalized = normalizePayload(payload);
  const startEpoch = lockEpoch;
  const startLineage = lineage;

  return enqueue(async () => {
    const text = readRaw();
    if (text === null) throw new VaultError('NO_VAULT');
    if (!known || text !== known.text) throw new VaultError('LOCKED', MSG_CHANGED_ELSEWHERE);
    const env = parseStoredEnvelope(text);
    await openEnvelope(currentPassphrase, env); // BAD_PASSPHRASE when the current one is wrong

    const iterations = Math.max(DEFAULT_ITERATIONS, env.iterations);
    const salt = randomBytes(SALT_BYTES);
    const key = await deriveKey(newPassphrase, salt, iterations);
    const { iv, ciphertext } = await encryptPayload(key, normalized);
    const saltB64 = bytesToBase64(salt);
    const nextText = serializeEnvelope(iterations, saltB64, iv, ciphertext);

    if (lockEpoch !== startEpoch || lineage !== startLineage || !keyState) {
      throw new VaultError('LOCKED', 'The vault was locked before the passphrase change finished. Nothing was changed.');
    }
    if (readRaw() !== text) throw new VaultError('LOCKED', MSG_CHANGED_ELSEWHERE);
    writeRaw(nextText);
    // Swap only now that the new envelope is safely stored.
    keyState = { key, saltB64, iterations, lineage };
    known = { text: nextText, saltB64 };
    requestPersistence();
    return normalized;
  });
}

/**
 * `pulseauth-backup-YYYY-MM-DD-HHmm.json` in local time.
 * @param {Date} [now]
 * @param {string} [prefix] e.g. 'pulseauth-safety-backup'
 */
export function backupFilename(now = new Date(), prefix = 'pulseauth-backup') {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `${prefix}-${date}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}

/**
 * Backup = the STORED envelope (still encrypted; works while locked) + exportedAt.
 *
 * Stored data that is damaged or was written by a newer PulseAuth is exported as found instead
 * (a JSON object keeps all of its fields plus exportedAt; anything else is copied verbatim) and
 * flagged `damaged: true`. The safety backup taken before a Replace import therefore never drops
 * data that a repair or a newer version could still open. Nothing is decrypted here.
 * Throws NO_VAULT (nothing stored) or STORAGE (storage unreadable).
 * @param {Date} [now]
 * @returns {{ filename: string, json: string, damaged: boolean }}
 */
export function exportBackup(now = new Date()) {
  const text = readRaw();
  if (text === null) throw new VaultError('NO_VAULT', 'There is no vault on this device to back up.');
  const exportedAt = now.toISOString();
  let found = null;
  try {
    found = JSON.parse(text);
  } catch {
    found = null;
  }
  let json;
  let damaged = false;
  try {
    json = JSON.stringify({ ...validateEnvelope(found, 'vault').envelope, exportedAt }, null, 2);
  } catch {
    damaged = true;
    json = isPlainObject(found) ? JSON.stringify({ ...found, exportedAt }, null, 2) : text;
  }
  return { filename: backupFilename(now), json, damaged };
}

/**
 * Validates a backup file BEFORE any passphrase is requested. Throws INVALID_BACKUP (or
 * UNSUPPORTED_VERSION for a newer format) with a specific plain-language message.
 * @param {string} text file contents
 * @param {number} [byteLength] file size in bytes (e.g. File.size)
 * @returns {Envelope} the envelope without exportedAt
 */
export function parseBackup(text, byteLength = typeof text === 'string' ? text.length : 0) {
  if (typeof text !== 'string') {
    throw new VaultError('INVALID_BACKUP', 'This file could not be read as text.');
  }
  const size = Number.isFinite(byteLength) ? byteLength : text.length;
  if (size > MAX_BACKUP_BYTES || text.length > MAX_BACKUP_BYTES) {
    throw new VaultError('INVALID_BACKUP', 'This file is larger than 5 MB, far too big to be a PulseAuth backup.');
  }
  let obj;
  try {
    obj = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new VaultError('INVALID_BACKUP', 'This file is not valid JSON, so it is not a PulseAuth backup.');
  }
  return validateEnvelope(obj, 'backup').envelope;
}

/**
 * Decrypts a backup envelope (from parseBackup) and returns its payload. Never touches storage or
 * the in-memory key. Any decryption failure → BAD_PASSPHRASE with GENERIC_UNLOCK_ERROR.
 * @param {Envelope} envelope
 * @param {string} passphrase the backup's passphrase
 * @returns {Promise<Payload>}
 */
export async function importBackup(envelope, passphrase) {
  const env = validateEnvelope(envelope, 'backup');
  const { payload } = await openEnvelope(passphrase, env);
  return payload;
}

/**
 * Erases the stored vault and locks. The UI calls this only after a typed confirmation.
 * Throws STORAGE if storage refuses the removal.
 */
export function wipe() {
  lock();
  // Saves still queued for the erased vault must never recreate it.
  lineage += 1;
  known = null;
  const storage = getStorage();
  if (!storage) throw new VaultError('STORAGE', MSG_STORAGE_ERASE);
  try {
    storage.removeItem(VAULT_KEY);
  } catch {
    throw new VaultError('STORAGE', MSG_STORAGE_ERASE);
  }
}

/**
 * Calls `callback(event)` when ANOTHER tab or window changes the vault (or clears storage), so
 * this tab can lock instead of risking an overwrite of newer data. No-op outside browsers.
 * @param {(event: StorageEvent) => void} callback
 * @returns {() => void} unsubscribe
 */
export function onExternalChange(callback) {
  const target = globalThis.window;
  if (!target || typeof target.addEventListener !== 'function' || typeof callback !== 'function') {
    return () => {};
  }
  /** @param {StorageEvent} event */
  const handler = (event) => {
    if (event.key === VAULT_KEY || event.key === null) callback(event);
  };
  target.addEventListener('storage', handler);
  return () => target.removeEventListener('storage', handler);
}
