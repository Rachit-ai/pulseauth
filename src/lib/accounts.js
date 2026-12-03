/**
 * Account helpers for PulseAuth (contract §2–3).
 *
 * Pure functions only: no storage, no DOM, no network. Every form or parser result goes through
 * validateDraft(), and every account that reaches the vault goes through sanitizeAccount(), so the
 * rules for what a usable account looks like live in exactly one place.
 */
import { Base32Error, normalizeSecret, secretBits, WEAK_SECRET_BITS } from './base32.js';
import { normalizeAlgorithm } from './totp.js';
import { MAX_LABEL_LENGTH } from './otpauth.js';

/** @typedef {'SHA1'|'SHA256'|'SHA512'} Algorithm */
/**
 * @typedef {Object} Account
 * @property {string} id            crypto.randomUUID()
 * @property {'totp'|'hotp'} type
 * @property {string} issuer        may be '' (but issuer or name should be non-empty)
 * @property {string} name          may be ''
 * @property {string} secret        canonical Base32: uppercase, unpadded, no spaces/hyphens
 * @property {Algorithm} algorithm
 * @property {6|7|8} digits
 * @property {number} period        integer 1–300 (TOTP); stored as 30 for HOTP
 * @property {number} counter       safe integer ≥ 0 (HOTP); stored as 0 for TOTP
 * @property {boolean} pinned
 * @property {number} createdAt     ms since epoch
 * @property {number} updatedAt     ms since epoch; bumped on every change
 * @property {boolean} [demoSample] only on in-memory demo samples; never persisted
 */
/**
 * @typedef {Object} Draft
 * @property {'totp'|'hotp'} type
 * @property {string} issuer
 * @property {string} name
 * @property {string} secret
 * @property {Algorithm} algorithm
 * @property {number} digits
 * @property {number} period
 * @property {number} counter
 * @property {string[]} warnings    non-blocking notices (weak secret, …)
 */

export const ACCOUNT_DEFAULTS = Object.freeze({
  type: 'totp',
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  counter: 0,
});

const DIGIT_CHOICES = [6, 7, 8];
const MIN_PERIOD = 1;
const MAX_PERIOD = 300;
const MAX_ID_LENGTH = 128;

/**
 * Non-blocking notice for keys under WEAK_SECRET_BITS. Word for word the text otpauth.js attaches
 * to parsed drafts, so a review form that shows both the parser's and validateDraft()'s warnings
 * can de-duplicate them by text (kept local: it is not part of otpauth.js's contract API).
 */
const WEAK_SECRET_WARNING =
  'This key is shorter than 80 bits. It will work, but the service issued a weak key.';

/**
 * The three public sample accounts of spec §4.5. None of these keys protects anything real:
 * JBSWY3DPEHPK3PXP is a widely published example secret (not an RFC key) that every
 * authenticator turns into the same codes, and GEZDGNBVGY3TQOJQ… is the Base32 form of the
 * RFC 4226 test key "12345678901234567890" (shows 755224, then 287082 after Generate Next).
 */
const DEMO_SAMPLES = Object.freeze([
  Object.freeze({
    type: 'totp',
    issuer: 'Demo Verify',
    name: 'demo@pulseauth.local',
    secret: 'JBSWY3DPEHPK3PXP',
  }),
  Object.freeze({
    type: 'totp',
    issuer: 'GitHub',
    name: 'octocat@example.com',
    secret: 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U',
  }),
  Object.freeze({
    type: 'hotp',
    issuer: 'RFC Test (HOTP)',
    name: 'rfc4226@example.com',
    secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  }),
]);

// ---------------------------------------------------------------------------------------------
// Small internal helpers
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
 * Case- and diacritic-insensitive comparison form: NFD splits "é" into "e" + U+0301, the
 * combining marks are dropped, then lower-case and collapse whitespace.
 * @param {unknown} value
 */
function foldText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses a whole number from a form value (string or number). Empty → fallback; anything that is
 * not a plain non-negative decimal integer string or a safe integer number → NaN.
 * @param {unknown} value
 * @param {number} fallback
 */
function parseWholeNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : Number.NaN;
  if (typeof value !== 'string') return Number.NaN;
  const text = value.trim();
  if (text === '') return fallback;
  if (!/^\d+$/.test(text)) return Number.NaN;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
}

/** @param {unknown} value → 'totp' | 'hotp' | null (null = unrecognised) */
function parseType(value) {
  if (value === undefined || value === null || value === '') return ACCOUNT_DEFAULTS.type;
  const type = String(value).trim().toLowerCase();
  return type === 'totp' || type === 'hotp' ? type : null;
}

/**
 * Stored labels are kept exactly as written; only non-string junk is coerced, and text beyond
 * MAX_LABEL_LENGTH (which forms and parsers never produce, but a hand-made backup could) is cut
 * without splitting a surrogate pair.
 * @param {unknown} value
 */
function toLabel(value) {
  let text = '';
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
  if (text.length <= MAX_LABEL_LENGTH) return text;
  let end = MAX_LABEL_LENGTH;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // high surrogate: keep the pair together
  return text.slice(0, end);
}

/** Canonical Base32 form of a secret, or '' when it is not valid Base32. */
function canonicalSecret(value) {
  try {
    return normalizeSecret(String(value ?? ''));
  } catch {
    return '';
  }
}

/** Duplicate key used by mergeAccounts: same type and same canonical secret. */
function secretKey(account) {
  return `${account?.type}:${canonicalSecret(account?.secret)}`;
}

/** @type {Intl.Collator|null} */
let collator = null;

/** Same ordering as a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }). */
function compareText(a, b) {
  if (!collator) collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  return collator.compare(a, b);
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * New random account id. crypto.randomUUID() where available; otherwise an RFC 4122 version-4
 * UUID built from crypto.getRandomValues (some Safari versions have WebCrypto but no
 * randomUUID). Never Math.random.
 * @returns {string}
 */
export function newAccountId() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Validates raw form fields (strings or numbers) and builds a Draft.
 *
 * @param {{ type?: unknown, issuer?: unknown, name?: unknown, secret?: unknown,
 *           algorithm?: unknown, digits?: unknown, period?: unknown, counter?: unknown }} fields
 * @returns {{ ok: boolean,
 *             errors: { type?: string, issuer?: string, name?: string, secret?: string,
 *                       algorithm?: string, digits?: string, period?: string, counter?: string },
 *             draft: Draft|null, warnings: string[] }}
 */
export function validateDraft(fields) {
  const input = isPlainObject(fields) ? fields : {};
  /** @type {Record<string, string>} */
  const errors = {};
  /** @type {string[]} */
  const warnings = [];

  const type = parseType(input.type);
  if (!type) errors.type = 'Choose TOTP (time-based) or HOTP (counter-based).';

  const issuer = String(input.issuer ?? '').trim();
  const name = String(input.name ?? '').trim();
  // Measured in UTF-16 code units, like otpauth.js's truncation and an input's maxLength.
  if (issuer.length > MAX_LABEL_LENGTH) {
    errors.issuer = `Issuer must be ${MAX_LABEL_LENGTH} characters or fewer.`;
  }
  if (name.length > MAX_LABEL_LENGTH) {
    errors.name = `Account name must be ${MAX_LABEL_LENGTH} characters or fewer.`;
  }
  if (!issuer && !name) errors.issuer = 'Enter an issuer or an account name.';

  let secret = '';
  try {
    secret = normalizeSecret(String(input.secret ?? ''));
    if (secretBits(secret) < WEAK_SECRET_BITS) warnings.push(WEAK_SECRET_WARNING);
  } catch (err) {
    errors.secret =
      err instanceof Base32Error && err.message
        ? err.message
        : 'Enter a valid Base32 secret (letters A–Z and digits 2–7).';
  }

  /** @type {Algorithm} */
  let algorithm = /** @type {Algorithm} */ (ACCOUNT_DEFAULTS.algorithm);
  try {
    algorithm = /** @type {Algorithm} */ (normalizeAlgorithm(input.algorithm));
  } catch {
    errors.algorithm = 'Choose SHA-1, SHA-256 or SHA-512.';
  }

  const digits = parseWholeNumber(input.digits, ACCOUNT_DEFAULTS.digits);
  if (!DIGIT_CHOICES.includes(digits)) errors.digits = 'Digits must be 6, 7 or 8.';

  let period = ACCOUNT_DEFAULTS.period;
  let counter = ACCOUNT_DEFAULTS.counter;
  if (type === 'totp') {
    period = parseWholeNumber(input.period, ACCOUNT_DEFAULTS.period);
    if (!(period >= MIN_PERIOD && period <= MAX_PERIOD)) {
      errors.period = `Period must be a whole number of seconds from ${MIN_PERIOD} to ${MAX_PERIOD}.`;
    }
  } else if (type === 'hotp') {
    counter = parseWholeNumber(input.counter, ACCOUNT_DEFAULTS.counter);
    if (!(counter >= 0)) errors.counter = 'Counter must be a whole number, 0 or higher.';
  }

  const ok = Object.keys(errors).length === 0;
  /** @type {Draft|null} */
  const draft = ok
    ? {
        type: /** @type {'totp'|'hotp'} */ (type),
        issuer,
        name,
        secret,
        algorithm,
        digits,
        period: type === 'totp' ? period : ACCOUNT_DEFAULTS.period,
        counter: type === 'hotp' ? counter : 0,
        warnings: [...warnings],
      }
    : null;
  return { ok, errors, draft, warnings };
}

/**
 * Coerces and validates a stored account (vault payload, backup, merge input).
 * Anything that would change the generated codes (type, secret, algorithm, digits, period,
 * counter) must be valid or this throws; cosmetic fields are coerced instead (labels to strings
 * of at most MAX_LABEL_LENGTH, pinned to a boolean, missing timestamps/ids filled in). Unknown
 * fields, including demoSample, are dropped. Error messages never echo the secret.
 * @param {unknown} obj
 * @returns {Account}
 */
export function sanitizeAccount(obj) {
  if (!isPlainObject(obj)) throw new Error('Account data is not an object.');

  const type = parseType(obj.type);
  if (!type) throw new Error('Account type must be "totp" or "hotp".');

  let secret;
  try {
    secret = normalizeSecret(String(obj.secret ?? ''));
  } catch {
    throw new Error('Account secret is not valid Base32.');
  }

  let algorithm;
  try {
    algorithm = /** @type {Algorithm} */ (normalizeAlgorithm(obj.algorithm));
  } catch {
    throw new Error('Account algorithm is not supported.');
  }

  const digits = parseWholeNumber(obj.digits, ACCOUNT_DEFAULTS.digits);
  if (!DIGIT_CHOICES.includes(digits)) throw new Error('Account digits must be 6, 7 or 8.');

  let period = ACCOUNT_DEFAULTS.period;
  let counter = 0;
  if (type === 'totp') {
    period = parseWholeNumber(obj.period, ACCOUNT_DEFAULTS.period);
    if (!(period >= MIN_PERIOD && period <= MAX_PERIOD)) {
      throw new Error('Account period must be 1–300 seconds.');
    }
  } else {
    counter = parseWholeNumber(obj.counter, ACCOUNT_DEFAULTS.counter);
    if (!(counter >= 0)) throw new Error('Account counter must be a whole number of 0 or more.');
  }

  const createdAt = isTimestamp(obj.createdAt) ? obj.createdAt : Date.now();
  const updatedAt = isTimestamp(obj.updatedAt) ? obj.updatedAt : createdAt;
  const id =
    typeof obj.id === 'string' && obj.id.length > 0 && obj.id.length <= MAX_ID_LENGTH
      ? obj.id
      : newAccountId();

  return {
    id,
    type,
    issuer: toLabel(obj.issuer),
    name: toLabel(obj.name),
    secret,
    algorithm,
    digits: /** @type {6|7|8} */ (digits),
    period,
    counter,
    pinned: obj.pinned === true,
    createdAt,
    updatedAt,
  };
}

/**
 * Turns a validated Draft into a new Account: fresh id, unpinned, createdAt = updatedAt = now.
 * Strips warnings, demoSample and anything else that is not part of the Account shape.
 * @param {Draft} draft
 * @param {number} [now]
 * @returns {Account}
 */
export function createAccount(draft, now = Date.now()) {
  if (!isPlainObject(draft)) throw new TypeError('createAccount needs a draft object.');
  const stamp = isTimestamp(now) ? now : Date.now();
  return sanitizeAccount({
    id: newAccountId(),
    type: draft.type,
    issuer: String(draft.issuer ?? '').trim(),
    name: String(draft.name ?? '').trim(),
    secret: draft.secret,
    algorithm: draft.algorithm,
    digits: draft.digits,
    period: draft.period,
    counter: draft.counter,
    pinned: false,
    createdAt: stamp,
    updatedAt: stamp,
  });
}

/**
 * Finds the first account with the same canonical secret, and the first with the same normalized
 * issuer + name (case-, diacritic- and whitespace-insensitive). `excludeId` skips the account
 * being edited.
 * @param {Account[]} accounts
 * @param {{ secret?: unknown, issuer?: unknown, name?: unknown }} draft
 * @param {string|null} [excludeId]
 * @returns {{ bySecret: Account|null, byLabel: Account|null }}
 */
export function findDuplicates(accounts, draft, excludeId = null) {
  /** @type {{ bySecret: Account|null, byLabel: Account|null }} */
  const result = { bySecret: null, byLabel: null };
  if (!Array.isArray(accounts) || !isPlainObject(draft)) return result;

  const secret = canonicalSecret(draft.secret);
  const issuer = foldText(draft.issuer);
  const name = foldText(draft.name);
  const hasLabel = issuer !== '' || name !== '';

  for (const account of accounts) {
    if (!isPlainObject(account)) continue;
    if (excludeId !== null && excludeId !== undefined && account.id === excludeId) continue;
    if (!result.bySecret && secret !== '' && canonicalSecret(account.secret) === secret) {
      result.bySecret = account;
    }
    if (
      !result.byLabel &&
      hasLabel &&
      foldText(account.issuer) === issuer &&
      foldText(account.name) === name
    ) {
      result.byLabel = account;
    }
    if (result.bySecret && result.byLabel) break;
  }
  return result;
}

/**
 * Merges imported accounts into the current list (backup "Merge").
 * - Existing accounts keep their order; new ones are appended in incoming order.
 * - An incoming account is skipped when the result already has the same type + secret
 *   (this also de-duplicates within `incoming`), when it is a demo sample, or when it is unusable.
 * - An incoming account whose id is already taken gets a new id.
 * - Added accounts get updatedAt = now (they changed in this vault now).
 * @param {Account[]} existing
 * @param {Account[]} incoming
 * @param {number} [now]
 * @returns {{ accounts: Account[], added: number, skipped: number }}
 */
export function mergeAccounts(existing, incoming, now = Date.now()) {
  const stamp = isTimestamp(now) ? now : Date.now();
  const accounts = Array.isArray(existing) ? existing.slice() : [];
  const ids = new Set(accounts.map((account) => account?.id));
  const keys = new Set(accounts.map(secretKey));
  let added = 0;
  let skipped = 0;

  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (isPlainObject(item) && item.demoSample === true) {
      skipped += 1;
      continue;
    }
    let account;
    try {
      account = sanitizeAccount(item);
    } catch {
      skipped += 1;
      continue;
    }
    const key = secretKey(account);
    if (keys.has(key)) {
      skipped += 1;
      continue;
    }
    const id = ids.has(account.id) ? newAccountId() : account.id;
    const merged = { ...account, id, updatedAt: stamp };
    accounts.push(merged);
    ids.add(id);
    keys.add(key);
    added += 1;
  }
  return { accounts, added, skipped };
}

/**
 * New array: pinned first, then issuer A–Z, then name A–Z (locale-aware, case/diacritic
 * insensitive, numeric). An account without an issuer sorts by its name. Remaining ties fall back
 * to creation time and id so the order never depends on the input order.
 * @param {Account[]} accounts
 * @returns {Account[]}
 */
export function sortAccounts(accounts) {
  const list = Array.isArray(accounts) ? accounts.slice() : [];
  return list.sort((a, b) => {
    const pinned = Number(b?.pinned === true) - Number(a?.pinned === true);
    if (pinned !== 0) return pinned;

    const nameA = String(a?.name ?? '').trim();
    const nameB = String(b?.name ?? '').trim();
    const issuerA = String(a?.issuer ?? '').trim() || nameA;
    const issuerB = String(b?.issuer ?? '').trim() || nameB;

    const byIssuer = compareText(issuerA, issuerB);
    if (byIssuer !== 0) return byIssuer;
    const byName = compareText(nameA, nameB);
    if (byName !== 0) return byName;

    const createdA = isTimestamp(a?.createdAt) ? a.createdAt : 0;
    const createdB = isTimestamp(b?.createdAt) ? b.createdAt : 0;
    if (createdA !== createdB) return createdA - createdB;
    const idA = String(a?.id ?? '');
    const idB = String(b?.id ?? '');
    if (idA === idB) return 0;
    return idA < idB ? -1 : 1;
  });
}

/**
 * Case- and diacritic-insensitive substring search over issuer and account name
 * ("cafe" matches "Café"). An empty or whitespace-only query matches everything.
 * @param {Account} account
 * @param {string} query
 */
export function matchesQuery(account, query) {
  const needle = foldText(query);
  if (needle === '') return true;
  return foldText(account?.issuer).includes(needle) || foldText(account?.name).includes(needle);
}

/**
 * The three in-memory demo samples (spec §4.5), each flagged demoSample: true. They are never
 * persisted: vault.normalizePayload() drops any account carrying the flag.
 * @param {number} [now]
 * @returns {Account[]}
 */
export function makeDemoAccounts(now = Date.now()) {
  const stamp = isTimestamp(now) ? now : Date.now();
  return DEMO_SAMPLES.map((sample) => ({
    id: newAccountId(),
    type: /** @type {'totp'|'hotp'} */ (sample.type),
    issuer: sample.issuer,
    name: sample.name,
    secret: sample.secret,
    algorithm: /** @type {Algorithm} */ ('SHA1'),
    digits: /** @type {6} */ (6),
    period: 30,
    counter: 0,
    pinned: false,
    createdAt: stamp,
    updatedAt: stamp,
    demoSample: true,
  }));
}

/**
 * True when the account uses settings some authenticators ignore (non-SHA1, not 6 digits, or a
 * TOTP period other than 30 s).
 * @param {Account} account
 */
export function isNonDefault(account) {
  return (
    account.algorithm !== ACCOUNT_DEFAULTS.algorithm ||
    account.digits !== ACCOUNT_DEFAULTS.digits ||
    (account.type === 'totp' && account.period !== ACCOUNT_DEFAULTS.period)
  );
}

/**
 * Human label: 'Issuer (name)' | 'Issuer' | 'name' ('Unnamed account' when both are empty).
 * @param {Account} account
 */
export function accountLabel(account) {
  const issuer = String(account?.issuer ?? '').trim();
  const name = String(account?.name ?? '').trim();
  if (issuer && name) return `${issuer} (${name})`;
  return issuer || name || 'Unnamed account';
}
