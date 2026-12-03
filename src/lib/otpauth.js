/**
 * @file otpauth.js — parse and build `otpauth://` key URIs (the "Key Uri Format" used by Google
 * Authenticator and every compatible service) and decode Google Authenticator
 * `otpauth-migration://` export QR codes (spec §3.4 and §10).
 *
 * Pure string and byte processing: no network, no DOM, no logging, no eval. The `image`
 * parameter (and every other unknown parameter) is never read, so it can never be fetched or
 * kept. Error messages are written for people and never echo the URI, the secret or any other
 * free-form part of the input.
 */

import { Base32Error, decodeBase32, encodeBase32, normalizeSecret, secretBits, WEAK_SECRET_BITS } from './base32.js';
import { normalizeAlgorithm } from './totp.js';

/** @typedef {'SHA1'|'SHA256'|'SHA512'} Algorithm */

/**
 * Output of the parsers and input to accounts.createAccount() (CONTRACT §2).
 * @typedef {Object} Draft
 * @property {'totp'|'hotp'} type
 * @property {string} issuer      trimmed; may be ''
 * @property {string} name        leading whitespace removed; may be ''
 * @property {string} secret      canonical Base32 (uppercase, unpadded)
 * @property {Algorithm} algorithm
 * @property {number} digits      6, 7 or 8
 * @property {number} period      1–300 s for TOTP; always 30 for HOTP
 * @property {number} counter     safe integer ≥ 0 for HOTP; always 0 for TOTP
 * @property {string[]} warnings  non-blocking notices (weak key, shortened label, …)
 */

/**
 * @typedef {Object} MigrationResult
 * @property {Draft[]} drafts
 * @property {{ version: number, size: number, index: number, id: number|null }} batch
 * @property {Array<{ issuer: string, name: string, reason: string }>} unsupported
 */

/** Thrown for anything that cannot be imported. `.message` is safe to show as-is. */
export class OtpauthError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'OtpauthError';
  }
}

/** Longest issuer / account name kept (UTF-16 code units); longer values are shortened. */
export const MAX_LABEL_LENGTH = 256;

/** Non-blocking warning for keys shorter than WEAK_SECRET_BITS (many services issue them). */
export const WEAK_SECRET_WARNING =
  'This key is shorter than 80 bits. It will work, but the service issued a weak key.';

const DEFAULT_DIGITS = 6;
const MIN_DIGITS = 6;
const MAX_DIGITS = 8;
const DEFAULT_PERIOD = 30;
const MIN_PERIOD = 1;
const MAX_PERIOD = 300;

const DIGITS_ERROR = 'Digits must be a whole number from 6 to 8.';
const PERIOD_ERROR = 'Period must be a whole number of seconds from 1 to 300.';
const COUNTER_ERROR = 'Counter must be a whole number from 0 to 9007199254740991.';

const OTPAUTH_PREFIX = /^otpauth:\/\//i;
const MIGRATION_PREFIX = /^otpauth-migration:\/\//i;
const SCHEME_LENGTH = 'otpauth://'.length;

/** The only query parameters ever read. Everything else (image, color, icon, …) is ignored. */
const KNOWN_PARAMS = new Set(['secret', 'issuer', 'algorithm', 'digits', 'period', 'counter']);

/** First issuer/account separator in a RAW label: a literal ':' or its encoding '%3A'. */
const LABEL_SEPARATOR = /:|%3a/i;
/** The same separator, anchored at the start of the text. */
const LEADING_SEPARATOR = /^(?::|%3a)/i;

/** @param {unknown} text */
export function isOtpauthUri(text) {
  return typeof text === 'string' && OTPAUTH_PREFIX.test(text.trim());
}

/** @param {unknown} text */
export function isMigrationUri(text) {
  return typeof text === 'string' && MIGRATION_PREFIX.test(text.trim());
}

// ---------------------------------------------------------------------------------------------
// otpauth:// parsing
// ---------------------------------------------------------------------------------------------

/**
 * Parses an `otpauth://totp/…` or `otpauth://hotp/…` link into a normalized draft.
 * Parsed by hand rather than with `new URL()`: browsers disagree on non-special schemes, and the
 * label must be split before it is percent-decoded.
 * @param {string} uri
 * @returns {Draft}
 * @throws {OtpauthError}
 */
export function parseOtpauth(uri) {
  if (typeof uri !== 'string' || uri.trim() === '') {
    throw new OtpauthError('Paste or scan an otpauth:// link.');
  }
  const text = uri.trim();
  if (isMigrationUri(text)) {
    throw new OtpauthError(
      'This is a Google Authenticator export link (otpauth-migration://), not a single-account otpauth:// link.',
    );
  }
  if (!OTPAUTH_PREFIX.test(text)) {
    throw new OtpauthError('This is not an otpauth:// link.');
  }

  // otpauth://TYPE/LABEL?QUERY#FRAGMENT — the fragment never carries anything meaningful.
  let rest = text.slice(SCHEME_LENGTH);
  const hashAt = rest.indexOf('#');
  if (hashAt !== -1) rest = rest.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  const path = queryAt === -1 ? rest : rest.slice(0, queryAt);
  const query = queryAt === -1 ? '' : rest.slice(queryAt + 1);

  // The type sits where a host would be, so it is case-insensitive.
  const slashAt = path.indexOf('/');
  const type = (slashAt === -1 ? path : path.slice(0, slashAt)).toLowerCase();
  if (type !== 'totp' && type !== 'hotp') {
    throw new OtpauthError(unsupportedTypeMessage(type));
  }
  const rawLabel = slashAt === -1 ? '' : path.slice(slashAt + 1);

  const params = readParams(query);
  /** @type {string[]} */
  const warnings = [];

  // Issuer: a non-blank `issuer` parameter wins over the label prefix.
  const issuerParam = params.get('issuer') ?? '';
  const label = splitLabel(rawLabel, issuerParam);
  const issuerText =
    issuerParam.trim() !== '' ? issuerParam : label.prefix === null ? '' : safeDecode(label.prefix);
  const issuer = clampLabel(issuerText.trim(), 'Issuer', warnings);
  const name = clampLabel(safeDecode(label.name).replace(/^\s+/, ''), 'Account name', warnings);

  const secret = readSecret(params.get('secret'));
  const algorithm = readAlgorithm(params.get('algorithm'));
  const digits = readInteger(params.get('digits'), DEFAULT_DIGITS, MIN_DIGITS, MAX_DIGITS, DIGITS_ERROR);
  const period =
    type === 'totp'
      ? readInteger(params.get('period'), DEFAULT_PERIOD, MIN_PERIOD, MAX_PERIOD, PERIOD_ERROR)
      : DEFAULT_PERIOD;
  const counter =
    type === 'hotp'
      ? readInteger(params.get('counter'), 0, 0, Number.MAX_SAFE_INTEGER, COUNTER_ERROR)
      : 0;

  if (secretBits(secret) < WEAK_SECRET_BITS) warnings.push(WEAK_SECRET_WARNING);

  return { type, issuer, name, secret, algorithm, digits, period, counter, warnings };
}

/**
 * Splits a RAW (still percent-encoded) label into issuer prefix and account name. Splitting
 * before decoding (spec §3.4) means percent-decoding can never invent or hide a separator; each
 * half is decoded separately afterwards.
 * @param {string} rawLabel
 * @param {string} issuerParam decoded `issuer` parameter ('' when absent)
 * @returns {{ prefix: string|null, name: string }} prefix is null when there is no separator
 */
function splitLabel(rawLabel, issuerParam) {
  // Robustness: an issuer that itself contains ':' is written as '%3A' in our own links. When
  // the label starts with the issuer parameter (raw or encodeURIComponent form, as given or
  // trimmed) followed by a separator, split right after it so such issuers survive a round trip.
  const trimmed = issuerParam.trim();
  if (trimmed !== '') {
    const forms = new Set([issuerParam, trimmed, encodeText(issuerParam), encodeText(trimmed)]);
    for (const form of forms) {
      if (!rawLabel.startsWith(form)) continue;
      const separator = LEADING_SEPARATOR.exec(rawLabel.slice(form.length));
      if (separator) {
        return { prefix: form, name: rawLabel.slice(form.length + separator[0].length) };
      }
    }
  }
  const match = LABEL_SEPARATOR.exec(rawLabel);
  if (!match) return { prefix: null, name: rawLabel };
  return {
    prefix: rawLabel.slice(0, match.index),
    name: rawLabel.slice(match.index + match[0].length),
  };
}

/**
 * Reads the known query parameters (first occurrence wins; names compared case-insensitively).
 * URLSearchParams applies form decoding, so '+' and '%20' both become a space.
 * @param {string} query
 * @returns {Map<string, string>}
 */
function readParams(query) {
  const params = new Map();
  for (const [key, value] of new URLSearchParams(query)) {
    const name = key.trim().toLowerCase();
    if (KNOWN_PARAMS.has(name) && !params.has(name)) params.set(name, value);
  }
  return params;
}

/**
 * @param {string|undefined} value
 * @returns {string} canonical Base32
 */
function readSecret(value) {
  if (value === undefined || value.trim() === '') {
    throw new OtpauthError('This link has no secret key.');
  }
  try {
    return normalizeSecret(value);
  } catch (error) {
    // Base32Error messages name only the first bad character and its position, never the key.
    const detail =
      error instanceof Base32Error && error.message ? error.message : 'The key is not valid Base32.';
    throw new OtpauthError(`Secret: ${detail}`);
  }
}

/**
 * @param {string|undefined} value
 * @returns {Algorithm}
 */
function readAlgorithm(value) {
  if (value === undefined) return 'SHA1';
  try {
    return /** @type {Algorithm} */ (normalizeAlgorithm(value.trim()));
  } catch {
    throw new OtpauthError(
      `Unsupported algorithm${quoteIfShort(value)} — only SHA1, SHA256 and SHA512 are supported.`,
    );
  }
}

/**
 * Strict decimal integer in [min, max]; absent or blank means `fallback`.
 * @param {string|undefined} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @param {string} message
 */
function readInteger(value, fallback, min, max, message) {
  if (value === undefined) return fallback;
  const text = value.trim();
  if (text === '') return fallback;
  if (!/^\d+$/.test(text)) throw new OtpauthError(message);
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new OtpauthError(message);
  }
  return number;
}

/** @param {string} type lower-cased type text */
function unsupportedTypeMessage(type) {
  if (type === '') return 'This link has no OTP type — only TOTP and HOTP are supported.';
  // Echo the type only when it looks like a type name (steam, motp, …), never arbitrary text
  // that could be a pasted secret.
  if (/^[a-z][a-z0-9-]{0,9}$/.test(type)) {
    return `Unsupported OTP type "${type}" — only TOTP and HOTP are supported.`;
  }
  return 'Unsupported OTP type — only TOTP and HOTP are supported.';
}

/** ' "VALUE"' for short identifier-like values, '' otherwise (keeps messages free of junk). */
function quoteIfShort(value) {
  const shown = String(value).trim();
  return /^[A-Za-z0-9-]{1,12}$/.test(shown) ? ` "${shown}"` : '';
}

/** decodeURIComponent that falls back to the raw text when an escape is malformed. */
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Truncates an issuer / account name to MAX_LABEL_LENGTH code units and records a warning.
 * @param {string} value
 * @param {string} what 'Issuer' | 'Account name'
 * @param {string[]} warnings
 */
function clampLabel(value, what, warnings) {
  if (value.length <= MAX_LABEL_LENGTH) return value;
  warnings.push(`${what} was longer than ${MAX_LABEL_LENGTH} characters and was shortened.`);
  let end = MAX_LABEL_LENGTH;
  // Never cut between the two halves of a surrogate pair (emoji and other astral characters).
  if (isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
  return value.slice(0, end);
}

/** @param {number} code */
function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

/** @param {number} code */
function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * encodeURIComponent, but lone surrogates (which make it throw) become U+FFFD first.
 * @param {string} value
 */
function encodeText(value) {
  try {
    return encodeURIComponent(value);
  } catch {
    let wellFormed = '';
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (isHighSurrogate(code) && isLowSurrogate(value.charCodeAt(i + 1))) {
        wellFormed += value[i] + value[i + 1];
        i += 1;
      } else if (isHighSurrogate(code) || isLowSurrogate(code)) {
        wellFormed += '�'; // REPLACEMENT CHARACTER, as TextEncoder would write it
      } else {
        wellFormed += value[i];
      }
    }
    return encodeURIComponent(wellFormed);
  }
}

// ---------------------------------------------------------------------------------------------
// otpauth:// building
// ---------------------------------------------------------------------------------------------

/**
 * Builds the transfer link for an account (spec §3.4):
 * `otpauth://TYPE/<enc issuer>:<enc name>?secret=…&issuer=<enc issuer>` plus `algorithm`,
 * `digits` and `period` only when non-default, and `counter` for HOTP. Every text value goes
 * through encodeURIComponent, so spaces are '%20' (never '+').
 * @param {{ type?: string, issuer?: string, name?: string, secret: string, algorithm?: string,
 *   digits?: number, period?: number, counter?: number }} account
 * @returns {string}
 * @throws {OtpauthError} when the account holds values no authenticator could use
 */
export function buildOtpauth(account) {
  if (!account || typeof account !== 'object') {
    throw new OtpauthError('There is no account to build a link for.');
  }
  const type = String(account.type ?? 'totp').toLowerCase();
  if (type !== 'totp' && type !== 'hotp') throw new OtpauthError(unsupportedTypeMessage(type));

  const issuer = String(account.issuer ?? '');
  const name = String(account.name ?? '');
  const secret = readSecret(account.secret == null ? undefined : String(account.secret));
  const algorithm = readAlgorithm(account.algorithm == null ? undefined : String(account.algorithm));
  const digits = readNumber(account.digits, DEFAULT_DIGITS, MIN_DIGITS, MAX_DIGITS, DIGITS_ERROR);
  const period =
    type === 'totp'
      ? readNumber(account.period, DEFAULT_PERIOD, MIN_PERIOD, MAX_PERIOD, PERIOD_ERROR)
      : DEFAULT_PERIOD;
  const counter =
    type === 'hotp' ? readNumber(account.counter, 0, 0, Number.MAX_SAFE_INTEGER, COUNTER_ERROR) : 0;

  const label = issuer ? `${encodeText(issuer)}:${encodeText(name)}` : encodeText(name);
  let uri = `otpauth://${type}/${label}?secret=${secret}`;
  if (issuer) uri += `&issuer=${encodeText(issuer)}`;
  if (algorithm !== 'SHA1') uri += `&algorithm=${algorithm}`;
  if (digits !== DEFAULT_DIGITS) uri += `&digits=${digits}`;
  if (type === 'totp' && period !== DEFAULT_PERIOD) uri += `&period=${period}`;
  if (type === 'hotp') uri += `&counter=${counter}`;
  return uri;
}

/** readInteger for numbers (or numeric strings) held by an account object. */
function readNumber(value, fallback, min, max, message) {
  if (value === undefined || value === null) return fallback;
  return readInteger(String(value), fallback, min, max, message);
}

// ---------------------------------------------------------------------------------------------
// otpauth-migration:// (Google Authenticator "Transfer accounts" export) — spec §3.4 stretch
// ---------------------------------------------------------------------------------------------

/** Protobuf wire types (see the protobuf "Encoding" guide). */
const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH_DELIMITED = 2;
const WIRE_FIXED32 = 5;

/** Upper bound on batch_size; Google Authenticator splits large exports into a few QR codes. */
const MAX_BATCH_SIZE = 1000;

/** OtpParameters.algorithm enum → our algorithm names (0 = unspecified means SHA1). */
const MIGRATION_ALGORITHMS = new Map([
  [0, 'SHA1'],
  [1, 'SHA1'],
  [2, 'SHA256'],
  [3, 'SHA512'],
]);
const MIGRATION_ALGORITHM_MD5 = 4;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function damagedExport() {
  return new OtpauthError(
    'This export QR code is damaged or is not a Google Authenticator export.',
  );
}

/**
 * Decodes a Google Authenticator export link: `otpauth-migration://offline?data=<Base64>`, where
 * the data is a protobuf `MigrationPayload`. Accounts PulseAuth cannot use (MD5, unknown enums,
 * oversized HOTP counters, empty keys) are listed in `unsupported` instead of failing the batch.
 * @param {string} uri
 * @returns {MigrationResult}
 * @throws {OtpauthError} when the link or its payload is malformed
 */
export function parseMigration(uri) {
  if (!isMigrationUri(uri)) {
    throw new OtpauthError('This is not a Google Authenticator export link (otpauth-migration://).');
  }
  const raw = readRawQueryValue(uri.trim(), 'data');
  if (raw === null || raw === '') {
    throw new OtpauthError('This export link contains no account data.');
  }
  let base64;
  try {
    base64 = decodeURIComponent(raw);
  } catch {
    throw damagedExport();
  }
  // Base64 '+' often arrives as a space after form-style decoding somewhere upstream.
  const bytes = decodeBase64(base64.replace(/ /g, '+'));
  try {
    return readMigrationPayload(bytes);
  } finally {
    // Best effort only: the payload holds raw key bytes. (The Base32 strings derived from it are
    // immutable JS strings and cannot be wiped; the garbage collector reclaims them.)
    bytes.fill(0);
  }
}

/**
 * Returns the still-encoded value of query parameter `key`, or null when it is absent.
 * URLSearchParams is deliberately not used: it would turn Base64 '+' into spaces.
 * @param {string} text
 * @param {string} key
 */
function readRawQueryValue(text, key) {
  let rest = text;
  const hashAt = rest.indexOf('#');
  if (hashAt !== -1) rest = rest.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  if (queryAt === -1) return null;
  for (const pair of rest.slice(queryAt + 1).split('&')) {
    const equalsAt = pair.indexOf('=');
    const name = equalsAt === -1 ? pair : pair.slice(0, equalsAt);
    if (safeDecode(name).trim().toLowerCase() === key) {
      return equalsAt === -1 ? '' : pair.slice(equalsAt + 1);
    }
  }
  return null;
}

/**
 * Standard or URL-safe Base64, padded or not (line breaks ignored).
 * @param {string} text
 * @returns {Uint8Array}
 */
function decodeBase64(text) {
  const clean = text
    .replace(/[\t\n\r]/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/=+$/, '');
  if (clean === '' || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]+$/.test(clean)) {
    throw damagedExport();
  }
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let length = 0;
  for (let i = 0; i < clean.length; i += 1) {
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(clean[i]);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[length] = (buffer >> bits) & 0xff;
      length += 1;
      buffer &= (1 << bits) - 1; // keep only the bits not yet emitted
    }
  }
  return out;
}

/**
 * Minimal protobuf reader: varints (as BigInt, so 64-bit values stay exact), length-delimited
 * fields and skipping of unknown fields by wire type. Any overrun throws OtpauthError.
 */
class ProtoReader {
  /** @param {Uint8Array} bytes */
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }

  get done() {
    return this.pos >= this.bytes.length;
  }

  /** @returns {bigint} unsigned 64-bit value */
  varint() {
    let result = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (this.pos >= this.bytes.length) throw damagedExport();
      const byte = this.bytes[this.pos];
      this.pos += 1;
      result |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return BigInt.asUintN(64, result);
    }
    throw damagedExport(); // more than 10 bytes cannot be a valid varint
  }

  /** @returns {{ field: number, wire: number }} */
  key() {
    const key = this.varint();
    const field = Number(key >> 3n);
    if (field === 0) throw damagedExport(); // field number 0 is never valid
    return { field, wire: Number(key & 7n) };
  }

  /** @returns {Uint8Array} a view into the payload (no copy) */
  lengthDelimited() {
    const length = this.varint();
    if (length > BigInt(this.bytes.length - this.pos)) throw damagedExport();
    const start = this.pos;
    this.pos += Number(length);
    return this.bytes.subarray(start, this.pos);
  }

  /** @param {number} count */
  advance(count) {
    if (this.bytes.length - this.pos < count) throw damagedExport();
    this.pos += count;
  }

  /** Skips a field this reader does not know. @param {number} wire */
  skip(wire) {
    if (wire === WIRE_VARINT) this.varint();
    else if (wire === WIRE_FIXED64) this.advance(8);
    else if (wire === WIRE_LENGTH_DELIMITED) this.lengthDelimited();
    else if (wire === WIRE_FIXED32) this.advance(4);
    else throw damagedExport(); // groups (3, 4) and reserved types (6, 7) never occur here
  }
}

/** Interprets a varint as a protobuf int32 (negative values arrive sign-extended to 64 bits). */
function int32(value) {
  return Number(BigInt.asIntN(32, value));
}

/**
 * @typedef {Object} RawOtpParameters
 * @property {Uint8Array} secret
 * @property {string} name
 * @property {string} issuer
 * @property {number} algorithm
 * @property {number} digits
 * @property {number} type
 * @property {bigint} counter
 */

/**
 * @param {Uint8Array} bytes
 * @returns {MigrationResult}
 */
function readMigrationPayload(bytes) {
  const reader = new ProtoReader(bytes);
  /** @type {RawOtpParameters[]} */
  const entries = [];
  let version = 0;
  let size = 0;
  let index = 0;
  /** @type {number|null} */
  let id = null;

  // MigrationPayload: otp_parameters = 1 (repeated), version = 2, batch_size = 3,
  // batch_index = 4, batch_id = 5.
  while (!reader.done) {
    const { field, wire } = reader.key();
    if (field === 1 && wire === WIRE_LENGTH_DELIMITED) entries.push(readOtpParameters(reader.lengthDelimited()));
    else if (field === 2 && wire === WIRE_VARINT) version = int32(reader.varint());
    else if (field === 3 && wire === WIRE_VARINT) size = int32(reader.varint());
    else if (field === 4 && wire === WIRE_VARINT) index = int32(reader.varint());
    else if (field === 5 && wire === WIRE_VARINT) id = int32(reader.varint());
    else reader.skip(wire);
  }

  if (entries.length === 0) {
    throw new OtpauthError('This export QR code contains no accounts.');
  }
  // proto3 omits zero values, so a missing batch_size means a single QR code.
  if (size === 0) size = 1;
  if (size < 0 || size > MAX_BATCH_SIZE || index < 0 || index >= size) {
    throw damagedExport();
  }

  /** @type {Draft[]} */
  const drafts = [];
  /** @type {MigrationResult['unsupported']} */
  const unsupported = [];
  entries.forEach((entry, position) => {
    const result = toMigrationDraft(entry, position + 1);
    if (result.draft) drafts.push(result.draft);
    else unsupported.push(result.unsupported);
  });

  return { drafts, batch: { version, size, index, id }, unsupported };
}

/**
 * OtpParameters: secret = 1, name = 2, issuer = 3, algorithm = 4, digits = 5, type = 6,
 * counter = 7.
 * @param {Uint8Array} bytes
 * @returns {RawOtpParameters}
 */
function readOtpParameters(bytes) {
  const reader = new ProtoReader(bytes);
  const decoder = new TextDecoder('utf-8');
  /** @type {RawOtpParameters} */
  const entry = {
    secret: new Uint8Array(0),
    name: '',
    issuer: '',
    algorithm: 0,
    digits: 0,
    type: 0,
    counter: 0n,
  };
  while (!reader.done) {
    const { field, wire } = reader.key();
    if (field === 1 && wire === WIRE_LENGTH_DELIMITED) entry.secret = reader.lengthDelimited();
    else if (field === 2 && wire === WIRE_LENGTH_DELIMITED) entry.name = decoder.decode(reader.lengthDelimited());
    else if (field === 3 && wire === WIRE_LENGTH_DELIMITED) entry.issuer = decoder.decode(reader.lengthDelimited());
    else if (field === 4 && wire === WIRE_VARINT) entry.algorithm = int32(reader.varint());
    else if (field === 5 && wire === WIRE_VARINT) entry.digits = int32(reader.varint());
    else if (field === 6 && wire === WIRE_VARINT) entry.type = int32(reader.varint());
    else if (field === 7 && wire === WIRE_VARINT) entry.counter = BigInt.asIntN(64, reader.varint());
    else reader.skip(wire);
  }
  return entry;
}

/**
 * Turns one decoded entry into a Draft, or into an `unsupported` row with a reason.
 * @param {RawOtpParameters} entry
 * @param {number} position 1-based position inside this QR code
 * @returns {{ draft: Draft, unsupported?: undefined } | { draft?: undefined,
 *   unsupported: { issuer: string, name: string, reason: string } }}
 */
function toMigrationDraft(entry, position) {
  /** @type {string[]} */
  const warnings = [];
  const label = splitMigrationName(entry.name, entry.issuer);
  const issuer = clampLabel(label.issuer, 'Issuer', warnings);
  let name = clampLabel(label.name, 'Account name', warnings);
  // Every account needs an issuer or a name (CONTRACT §2), and an export may skip the review
  // form, so use a visible placeholder rather than create an unnamed account.
  if (issuer === '' && name === '') {
    name = `Imported account ${position}`;
    warnings.push('This account had no name in the export, so a placeholder name was used.');
  }
  const reject = (reason) => ({ unsupported: { issuer, name, reason } });

  const algorithm = MIGRATION_ALGORITHMS.get(entry.algorithm);
  if (!algorithm) {
    return reject(
      entry.algorithm === MIGRATION_ALGORITHM_MD5
        ? 'Uses the MD5 algorithm, which PulseAuth does not support.'
        : 'Uses an unknown algorithm.',
    );
  }
  // DigitCount: 0 = unspecified (6), 1 = six, 2 = eight.
  const digits = entry.digits === 2 ? 8 : entry.digits === 0 || entry.digits === 1 ? 6 : 0;
  if (!digits) return reject('Uses an unsupported number of digits.');
  // OtpType: 0 = unspecified (TOTP), 1 = HOTP, 2 = TOTP.
  const type = entry.type === 1 ? 'hotp' : entry.type === 0 || entry.type === 2 ? 'totp' : null;
  if (!type) return reject('Uses an unsupported OTP type.');
  if (entry.secret.length === 0) return reject('Has no secret key.');

  let counter = 0;
  if (type === 'hotp') {
    if (entry.counter < 0n || entry.counter > BigInt(Number.MAX_SAFE_INTEGER)) {
      return reject('Its HOTP counter is too large to import.');
    }
    counter = Number(entry.counter);
  }

  const secret = encodeBase32(entry.secret);
  if (secretBits(secret) < WEAK_SECRET_BITS) warnings.push(WEAK_SECRET_WARNING);

  // Google Authenticator exports carry no period: every TOTP account uses 30 s.
  return {
    draft: { type, issuer, name, secret, algorithm, digits, period: DEFAULT_PERIOD, counter, warnings },
  };
}

/**
 * Export names are often "Issuer:account". Use the prefix as issuer when the issuer field is
 * empty, and drop a redundant "Issuer:" prefix when it repeats the issuer field.
 * @param {string} rawName
 * @param {string} rawIssuer
 */
function splitMigrationName(rawName, rawIssuer) {
  let issuer = rawIssuer.trim();
  let name = rawName;
  if (issuer === '') {
    const colonAt = name.indexOf(':');
    if (colonAt !== -1) {
      issuer = name.slice(0, colonAt).trim();
      name = name.slice(colonAt + 1);
    }
  } else if (name.startsWith(`${issuer}:`)) {
    name = name.slice(issuer.length + 1);
  }
  return { issuer, name: name.replace(/^\s+/, '') };
}

// ---------------------------------------------------------------------------------------------
// Export: accounts → otpauth-migration:// QR codes ("Move accounts to another device")
// ---------------------------------------------------------------------------------------------

/** Most accounts per export QR code. Small codes scan reliably from a computer screen. */
export const EXPORT_MAX_ACCOUNTS_PER_CODE = 4;
/** Longest export link per QR code, in characters (about QR version 16 at error level M). */
export const EXPORT_MAX_URI_LENGTH = 480;

const EXPORT_URI_PREFIX = 'otpauth-migration://offline?data=';
/** Our algorithm names → OtpParameters.algorithm enum. */
const EXPORT_ALGORITHMS = Object.freeze({ SHA1: 1, SHA256: 2, SHA512: 3 });
/** MigrationPayload.version written by Google Authenticator. */
const EXPORT_VERSION = 1;

/**
 * @typedef {Object} MigrationExport
 * @property {string[]} uris  one otpauth-migration:// link per QR code, in batch order
 * @property {number} count   accounts included in the links
 * @property {Array<{ id: string, issuer: string, name: string, reason: string }>} skipped
 */

/**
 * Builds Google Authenticator-compatible export links for `accounts`, split over as few QR codes
 * as the size limits allow. PulseAuth (Add account → Scan QR) and Google Authenticator both import
 * them; the codes share one random batch id so the importer knows they belong together.
 *
 * The format has no period field and knows only 6 or 8 digits, so accounts with 7 digits or a
 * period other than 30 s (and anything else it cannot carry) are returned in `skipped` with a
 * reason instead of being exported with settings that would produce wrong codes.
 *
 * The links contain the secret keys. Raw key bytes are zeroed after use (best effort: the Base64
 * text cannot be wiped).
 * @param {ReadonlyArray<any>} accounts
 * @param {{ batchId?: number, maxPerCode?: number, maxLength?: number }} [options]
 * @returns {MigrationExport}
 */
export function buildMigrationExport(accounts, options = {}) {
  const maxPerCode =
    Number.isInteger(options.maxPerCode) && options.maxPerCode > 0 ? options.maxPerCode : EXPORT_MAX_ACCOUNTS_PER_CODE;
  const maxLength =
    Number.isInteger(options.maxLength) && options.maxLength > 0 ? options.maxLength : EXPORT_MAX_URI_LENGTH;
  const batchId =
    Number.isInteger(options.batchId) && options.batchId > 0 && options.batchId <= 0x7fffffff
      ? options.batchId
      : randomBatchId();

  /** @type {MigrationExport['skipped']} */
  const skipped = [];
  /** @type {Uint8Array[]} one encoded OtpParameters message per exportable account */
  const entries = [];
  for (const account of Array.isArray(accounts) ? accounts : []) {
    const result = encodeExportEntry(account);
    if (result.bytes) {
      entries.push(result.bytes);
    } else {
      skipped.push({
        id: String(account?.id ?? ''),
        issuer: String(account?.issuer ?? ''),
        name: String(account?.name ?? ''),
        reason: result.reason,
      });
    }
  }

  try {
    // Greedy packing. While packing, the batch fields are measured at a size no real export
    // reaches (999), so the final links can only be the same length or shorter.
    /** @type {Uint8Array[][]} */
    const groups = [];
    /** @type {Uint8Array[]} */
    let current = [];
    for (const entry of entries) {
      if (current.length > 0) {
        const tooMany = current.length >= maxPerCode;
        const tooLong =
          !tooMany && buildExportUri([...current, entry], { size: 999, index: 998, id: batchId }).length > maxLength;
        if (tooMany || tooLong) {
          groups.push(current);
          current = [];
        }
      }
      current.push(entry);
    }
    if (current.length > 0) groups.push(current);

    const uris = groups.map((group, index) => buildExportUri(group, { size: groups.length, index, id: batchId }));
    return { uris, count: entries.length, skipped };
  } finally {
    for (const entry of entries) entry.fill(0);
  }
}

/** A random, non-zero int32 batch id (proto3 would drop a zero). */
function randomBatchId() {
  const value = new Uint32Array(1);
  globalThis.crypto.getRandomValues(value);
  return value[0] & 0x7fffffff || 1;
}

/**
 * Encodes one account as an OtpParameters message, or says why it cannot be exported.
 * @param {any} account
 * @returns {{ bytes: Uint8Array, reason?: undefined } | { bytes?: undefined, reason: string }}
 */
function encodeExportEntry(account) {
  if (!account || typeof account !== 'object') return { reason: 'Is not a valid account.' };
  const type = String(account.type ?? 'totp').toLowerCase();
  if (type !== 'totp' && type !== 'hotp') return { reason: 'Uses an OTP type these QR codes cannot carry.' };

  const algorithm = EXPORT_ALGORITHMS[/** @type {keyof typeof EXPORT_ALGORITHMS} */ (String(account.algorithm ?? 'SHA1'))];
  if (!algorithm) return { reason: 'Uses an algorithm these QR codes cannot carry.' };

  const digits = Number(account.digits ?? DEFAULT_DIGITS);
  if (digits !== 6 && digits !== 8) return { reason: `Uses ${digits}-digit codes; these QR codes carry only 6 or 8 digits.` };

  if (type === 'totp') {
    const period = Number(account.period ?? DEFAULT_PERIOD);
    if (period !== DEFAULT_PERIOD) {
      return { reason: `Uses ${period}-second codes; these QR codes carry only 30-second codes.` };
    }
  }

  let counter = 0;
  if (type === 'hotp') {
    counter = Number(account.counter ?? 0);
    if (!Number.isSafeInteger(counter) || counter < 0) return { reason: 'Its HOTP counter is not valid.' };
  }

  /** @type {Uint8Array} */
  let secret;
  try {
    secret = decodeBase32(String(account.secret ?? ''));
  } catch {
    return { reason: 'Its secret key is damaged.' };
  }
  if (secret.length === 0) return { reason: 'Has no secret key.' };

  const writer = new ProtoWriter();
  try {
    // OtpParameters: secret = 1, name = 2, issuer = 3, algorithm = 4, digits = 5, type = 6,
    // counter = 7.
    writer.bytes(1, secret);
    writer.text(2, String(account.name ?? ''));
    writer.text(3, String(account.issuer ?? ''));
    writer.varint(4, algorithm);
    writer.varint(5, digits === 8 ? 2 : 1);
    writer.varint(6, type === 'hotp' ? 1 : 2);
    if (type === 'hotp' && counter > 0) writer.varint(7, counter);
    return { bytes: writer.finish() };
  } finally {
    secret.fill(0);
    writer.wipe();
  }
}

/**
 * Builds one otpauth-migration:// link from encoded OtpParameters messages.
 * @param {Uint8Array[]} entries
 * @param {{ size: number, index: number, id: number }} batch
 */
function buildExportUri(entries, batch) {
  const writer = new ProtoWriter();
  try {
    // MigrationPayload: otp_parameters = 1 (repeated), version = 2, batch_size = 3,
    // batch_index = 4, batch_id = 5.
    for (const entry of entries) writer.bytes(1, entry);
    writer.varint(2, EXPORT_VERSION);
    writer.varint(3, batch.size);
    if (batch.index > 0) writer.varint(4, batch.index);
    writer.varint(5, batch.id);
    const payload = writer.finish();
    try {
      return EXPORT_URI_PREFIX + encodeURIComponent(encodeBase64(payload));
    } finally {
      payload.fill(0);
    }
  } finally {
    writer.wipe();
  }
}

/** Minimal protobuf writer: non-negative varints and length-delimited fields only. */
class ProtoWriter {
  constructor() {
    /** @type {Uint8Array[]} */
    this.parts = [];
    this.length = 0;
  }

  /** @param {number[]|Uint8Array} part */
  push(part) {
    const bytes = part instanceof Uint8Array ? part : Uint8Array.from(part);
    this.parts.push(bytes);
    this.length += bytes.length;
  }

  /** @param {number} field @param {number} wire */
  key(field, wire) {
    this.push(varintBytes(field * 8 + wire));
  }

  /** @param {number} field @param {number} value non-negative safe integer */
  varint(field, value) {
    this.key(field, WIRE_VARINT);
    this.push(varintBytes(value));
  }

  /** @param {number} field @param {Uint8Array} value copied, so the caller may wipe its own */
  bytes(field, value) {
    this.key(field, WIRE_LENGTH_DELIMITED);
    this.push(varintBytes(value.length));
    this.push(Uint8Array.from(value));
  }

  /** @param {number} field @param {string} value UTF-8 encoded */
  text(field, value) {
    this.bytes(field, new TextEncoder().encode(value));
  }

  /** @returns {Uint8Array} the message so far, as one new array */
  finish() {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  /** Zeroes every part (they may hold key bytes). */
  wipe() {
    for (const part of this.parts) part.fill(0);
    this.parts = [];
    this.length = 0;
  }
}

/** @param {number} value non-negative safe integer → protobuf varint bytes */
function varintBytes(value) {
  let rest = BigInt(value);
  /** @type {number[]} */
  const out = [];
  do {
    let byte = Number(rest & 0x7fn);
    rest >>= 7n;
    if (rest > 0n) byte |= 0x80;
    out.push(byte);
  } while (rest > 0n);
  return out;
}

/**
 * Standard, padded Base64 (the form Google Authenticator writes).
 * @param {Uint8Array} bytes
 */
function encodeBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const triple = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64_ALPHABET[(triple >> 18) & 63];
    out += BASE64_ALPHABET[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 63] : '=';
  }
  return out;
}
