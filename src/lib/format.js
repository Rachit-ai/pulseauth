/**
 * Pure text helpers for codes, monograms, dates and the clock panel. No DOM, no storage: safe to
 * import in Node tests.
 */

/** @param {unknown} code */
function asString(code) {
  if (typeof code === 'string') return code;
  return code === null || code === undefined ? '' : String(code);
}

/**
 * Visual grouping of an OTP code: 6 → '123 456', 7 → '123 4567', 8 → '1234 5678'. Any other
 * length is returned unchanged. Copying always uses the raw digits, never this string.
 * @param {string} code
 * @returns {string}
 */
export function groupDigits(code) {
  const s = asString(code);
  if (s.length === 6 || s.length === 7) return `${s.slice(0, 3)} ${s.slice(3)}`;
  if (s.length === 8) return `${s.slice(0, 4)} ${s.slice(4)}`;
  return s;
}

/**
 * '123456' → '1 2 3 4 5 6', so screen readers read digits one by one (aria-label).
 * @param {string} code
 * @returns {string}
 */
export function spacedDigits(code) {
  return Array.from(asString(code).replace(/\s+/g, '')).join(' ');
}

/**
 * Comparison form for search and hashing: NFD, strip combining marks, lower-case, trim.
 * 'Ålesund Bank ' → 'alesund bank'.
 * @param {string} s
 * @returns {string}
 */
export function normalizeText(s) {
  return asString(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const utf8 = new TextEncoder();

/**
 * Deterministic monogram hue 0–359: 32-bit FNV-1a over the UTF-8 bytes of normalizeText(text).
 * Not security-relevant; it only spreads issuers around the colour wheel.
 * @param {string} text usually the issuer (or the account name when there is no issuer)
 * @returns {number}
 */
export function monogramHue(text) {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of utf8.encode(normalizeText(text))) {
    hash ^= byte;
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash % 360;
}

/** @type {Intl.Segmenter|null|undefined} */
let graphemeSegmenter;

/**
 * First user-perceived character (grapheme cluster), with a code-point fallback for engines
 * without Intl.Segmenter.
 * @param {string} s
 */
function firstGrapheme(s) {
  if (graphemeSegmenter === undefined) {
    try {
      graphemeSegmenter =
        typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
          ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
          : null;
    } catch {
      graphemeSegmenter = null;
    }
  }
  if (graphemeSegmenter) {
    for (const { segment } of graphemeSegmenter.segment(s)) return segment;
    return '';
  }
  const match = s.match(/^[\s\S]\p{M}*/u);
  return match ? match[0] : '';
}

/**
 * Badge letter: first grapheme of the issuer, else of the account name, upper-cased; '?' when
 * both are empty.
 * @param {string} issuer
 * @param {string} [name]
 * @returns {string}
 */
export function monogramLetter(issuer, name) {
  const source = asString(issuer).trim() || asString(name).trim();
  if (!source) return '?';
  const first = firstGrapheme(source);
  if (!first) return '?';
  const upper = first.toUpperCase();
  // 'ß'.toUpperCase() is 'SS': keep a single letter in the badge.
  return Array.from(upper).length > Array.from(first).length ? first : upper;
}

/** @param {unknown} ms */
function toValidDate(ms) {
  if (ms === null || ms === undefined || ms === '') return null;
  const date = ms instanceof Date ? ms : new Date(/** @type {number} */ (ms));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Locale date + time ("2 Dec 2026, 14:05"), or '—' for null/undefined/invalid.
 * @param {number|null|undefined} ms
 * @returns {string}
 */
export function formatDateTime(ms) {
  const date = toValidDate(ms);
  if (!date) return '—';
  try {
    return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return date.toLocaleString();
  }
}

const RELATIVE_UNITS = /** @type {const} */ ([
  ['year', 365 * 24 * 60 * 60 * 1000],
  ['month', 30 * 24 * 60 * 60 * 1000],
  ['day', 24 * 60 * 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
]);

/**
 * Coarse relative time: 'just now', '5 minutes ago', '3 days ago', 'in 2 hours' (clock skew),
 * 'never' for null/undefined/invalid.
 * @param {number|null|undefined} ms
 * @param {number} [now]
 * @returns {string}
 */
export function formatRelative(ms, now = Date.now()) {
  const date = toValidDate(ms);
  if (!date) return 'never';
  const diff = now - date.getTime();
  const abs = Math.abs(diff);
  if (abs < 60 * 1000) return 'just now';
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size) {
      const n = Math.floor(abs / size);
      const label = `${n} ${unit}${n === 1 ? '' : 's'}`;
      return diff >= 0 ? `${label} ago` : `in ${label}`;
    }
  }
  return 'just now';
}

/**
 * Local UTC offset label: 'UTC+05:30', 'UTC−03:00' (U+2212 minus), 'UTC±00:00'.
 * @param {Date} [date]
 * @returns {string}
 */
export function utcOffsetLabel(date = new Date()) {
  const offset = -date.getTimezoneOffset(); // minutes east of UTC
  const sign = offset > 0 ? '+' : offset < 0 ? '−' : '±';
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}
