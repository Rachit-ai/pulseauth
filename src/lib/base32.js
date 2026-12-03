/**
 * RFC 4648 Base32 for TOTP/HOTP shared secrets (the standard alphabet, not "base32hex").
 *
 * Input is lenient in the ways people really paste secrets: any letter case, whitespace
 * (including line breaks and non-breaking spaces), hyphens and trailing "=" padding. Anything
 * else is rejected with a Base32Error that names the first bad character and its 1-based
 * position in the ORIGINAL input, so the form can point at it. Output is always uppercase and
 * unpadded, which is also the canonical form stored in the vault.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HINT = 'Base32 uses A–Z and 2–7.';
const WHITESPACE = /\s/u;
/** Letters, digits, punctuation and symbols render visibly; anything else is shown as U+XXXX. */
const VISIBLE = /^[\p{L}\p{N}\p{P}\p{S}]$/u;

/**
 * Unpadded lengths (len % 8) that no whole number of bytes can produce: 1, 2, 3, 4 and 5 bytes
 * encode to 2, 4, 5, 7 and 8 characters, so a remainder of 1, 3 or 6 always means a typo.
 */
const IMPOSSIBLE_REMAINDERS = new Set([1, 3, 6]);

/**
 * Secrets below this many bits get a warning, never a block. RFC 4226 asks for at least
 * 128 bits, but many real services still issue 80-bit (16-character) keys.
 */
export const WEAK_SECRET_BITS = 80;

export class Base32Error extends Error {
  /**
   * @param {string} message  safe to show: it never contains the valid part of a secret
   * @param {{ char?: string|null, position?: number|null }} [details]
   */
  constructor(message, { char = null, position = null } = {}) {
    super(message);
    this.name = 'Base32Error';
    /** @type {string|null} the first invalid character, exactly as it was typed */
    this.char = char;
    /** @type {number|null} 1-based position of `char` in the original input */
    this.position = position;
  }
}

/**
 * @param {string} char
 * @param {number} position
 * @returns {Base32Error}
 */
function invalidCharacter(char, position) {
  const shown = VISIBLE.test(char)
    ? char
    : `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  return new Base32Error(`Invalid character "${shown}" at position ${position}. ${HINT}`, {
    char,
    position,
  });
}

/**
 * Validates a secret and returns its canonical stored form: uppercase A–Z / 2–7 with no
 * whitespace, hyphens or padding.
 * @param {string} input
 * @returns {string}
 * @throws {Base32Error}
 */
export function normalizeSecret(input) {
  const text = input == null ? '' : String(input);
  let canonical = '';
  let paddingAt = null; // position of the first '=' in the padding run seen so far
  let position = 0;
  // for…of walks code points, so an emoji counts (and is reported) as one character. Everything
  // before the first error is ASCII or BMP whitespace, so `position` also equals the UTF-16
  // index + 1, which is what an input's setSelectionRange() expects.
  for (const char of text) {
    position += 1;
    if (char === '-' || WHITESPACE.test(char)) continue;
    if (char === '=') {
      if (paddingAt === null) paddingAt = position;
      continue;
    }
    // Real data after '=' means that '=' was not trailing padding.
    if (paddingAt !== null) throw invalidCharacter('=', paddingAt);
    // Uppercase ASCII letters only: 'ı'.toUpperCase() is 'I' and 'ß'.toUpperCase() is 'SS'.
    const upper = char >= 'a' && char <= 'z' ? char.toUpperCase() : char;
    if (!ALPHABET.includes(upper)) throw invalidCharacter(char, position);
    canonical += upper;
  }
  if (canonical === '') throw new Base32Error('Secret is empty.');
  if (IMPOSSIBLE_REMAINDERS.has(canonical.length % 8)) {
    throw new Base32Error('Secret length is invalid — check for a missing or extra character.');
  }
  return canonical;
}

/**
 * Decodes Base32 text (same leniency and validation as normalizeSecret) into bytes.
 * @param {string} input
 * @returns {Uint8Array}
 * @throws {Base32Error}
 */
export function decodeBase32(input) {
  const canonical = normalizeSecret(input);
  const bytes = new Uint8Array(Math.floor((canonical.length * 5) / 8));
  let buffer = 0; // pending bits, most significant first
  let bits = 0; // number of pending bits in `buffer` (always below 8 between characters)
  let index = 0;
  for (const char of canonical) {
    buffer = (buffer << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (buffer >>> bits) & 0xff;
      buffer &= (1 << bits) - 1;
    }
  }
  // The 0–4 bits left over are the encoder's zero padding and are discarded, as standard
  // decoders (and Google Authenticator) do.
  return bytes;
}

/**
 * Encodes bytes as uppercase, unpadded Base32.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function encodeBase32(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('encodeBase32 expects a Uint8Array.');
  let out = '';
  let buffer = 0;
  let bits = 0; // number of pending bits in `buffer` (always below 5 between bytes)
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  // Left-align the final 1–4 bits in one last character, filling with zero bits (RFC 4648 §6).
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

/**
 * Key size of a canonical secret in bits, counting whole decoded bytes only.
 * @param {string} canonical  output of normalizeSecret
 * @returns {number}
 */
export function secretBits(canonical) {
  const length = typeof canonical === 'string' ? canonical.length : 0;
  return Math.floor((length * 5) / 8) * 8;
}
