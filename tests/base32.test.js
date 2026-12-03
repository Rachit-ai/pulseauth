import { describe, expect, it } from 'vitest';
import {
  Base32Error,
  WEAK_SECRET_BITS,
  decodeBase32,
  encodeBase32,
  normalizeSecret,
  secretBits,
} from '../src/lib/base32.js';

const ascii = (text) => new TextEncoder().encode(text);
const asText = (bytes) => new TextDecoder().decode(bytes);

const LENGTH_MESSAGE = 'Secret length is invalid — check for a missing or extra character.';

/** Runs `fn` and returns the Base32Error it throws; fails the test if it throws nothing else. */
function base32ErrorFrom(fn) {
  let caught = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Base32Error);
  return caught;
}

// RFC 4648 §10: [plain text, unpadded Base32, padded Base32]
const RFC4648 = [
  ['f', 'MY', 'MY======'],
  ['fo', 'MZXQ', 'MZXQ===='],
  ['foo', 'MZXW6', 'MZXW6==='],
  ['foob', 'MZXW6YQ', 'MZXW6YQ='],
  ['fooba', 'MZXW6YTB', 'MZXW6YTB'],
  ['foobar', 'MZXW6YTBOI', 'MZXW6YTBOI======'],
];

describe('RFC 4648 §10 test vectors', () => {
  it.each(RFC4648)('encodes %j as %s', (plain, encoded) => {
    expect(encodeBase32(ascii(plain))).toBe(encoded);
  });

  it.each(RFC4648)('decodes %s (and its padded form) back to %j', (plain, encoded, padded) => {
    expect(asText(decodeBase32(encoded))).toBe(plain);
    expect(asText(decodeBase32(padded))).toBe(plain);
    expect(decodeBase32(encoded)).toEqual(ascii(plain));
  });

  it('encodes zero bytes as the empty string', () => {
    expect(encodeBase32(new Uint8Array(0))).toBe('');
  });
});

describe('lenient input', () => {
  it.each([
    ['lowercase', 'mzxw6ytboi'],
    ['mixed case', 'MzXw6YtBoI'],
    ['spaces', 'MZXW 6YTB OI'],
    ['tabs and line breaks', '\tMZXW\n6YTB\r\nOI '],
    ['non-breaking spaces', 'MZXW 6YTB OI'],
    ['hyphens', 'MZXW-6YTB-OI'],
    ['trailing padding', 'MZXW6YTBOI======'],
    ['padding followed by spaces', 'MZXW6YTBOI == ==  '],
    ['everything at once', ' mzxw-6ytb oi==\n'],
  ])('accepts %s', (_name, input) => {
    expect(normalizeSecret(input)).toBe('MZXW6YTBOI');
    expect(asText(decodeBase32(input))).toBe('foobar');
  });
});

describe('RFC 4226 / RFC 6238 SHA-1 test key', () => {
  const KEY_TEXT = '12345678901234567890';
  const KEY_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

  it('round-trips with the ASCII bytes of 12345678901234567890', () => {
    expect(encodeBase32(ascii(KEY_TEXT))).toBe(KEY_BASE32);
    expect(decodeBase32(KEY_BASE32)).toEqual(ascii(KEY_TEXT));
    expect(asText(decodeBase32(KEY_BASE32.toLowerCase()))).toBe(KEY_TEXT);
  });
});

describe('round trips', () => {
  it('round-trips random byte strings of every length from 1 to 64', () => {
    for (let length = 1; length <= 64; length += 1) {
      const bytes = crypto.getRandomValues(new Uint8Array(length));
      const encoded = encodeBase32(bytes);
      expect(encoded).toMatch(/^[A-Z2-7]+$/);
      expect(encoded).toHaveLength(Math.ceil((length * 8) / 5));
      expect(decodeBase32(encoded)).toEqual(bytes);
      expect(decodeBase32(encoded.toLowerCase())).toEqual(bytes);
    }
  });

  it('encodes every byte value', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(decodeBase32(encodeBase32(all))).toEqual(all);
  });

  it('discards leftover bits when decoding (standard decoder behaviour)', () => {
    // "MZ" carries 10 bits: 8 for "f" and 2 leftover (non-zero here) that must be ignored.
    expect(asText(decodeBase32('MZ'))).toBe('f');
    expect(asText(decodeBase32('MY'))).toBe('f');
  });
});

describe('errors', () => {
  it.each([
    ['empty string', ''],
    ['undefined', undefined],
    ['null', null],
    ['whitespace only', '   \n\t '],
    ['hyphens and spaces only', ' - - '],
    ['padding only', '===='],
  ])('rejects %s as empty', (_name, input) => {
    const error = base32ErrorFrom(() => decodeBase32(input));
    expect(error.message).toBe('Secret is empty.');
    expect(error.char).toBeNull();
    expect(error.position).toBeNull();
    expect(() => normalizeSecret(input)).toThrow('Secret is empty.');
  });

  it('names the first invalid character and its 1-based position', () => {
    const error = base32ErrorFrom(() => decodeBase32('ABC1DEFG'));
    expect(error.char).toBe('1');
    expect(error.position).toBe(4);
    expect(error.message).toBe('Invalid character "1" at position 4. Base32 uses A–Z and 2–7.');
    expect(error.message).toContain('Base32 uses A–Z and 2–7');
  });

  it('counts positions in the ORIGINAL input, including stripped separators', () => {
    const error = base32ErrorFrom(() => normalizeSecret('ab cd-8ef'));
    expect(error.char).toBe('8');
    expect(error.position).toBe(7);
  });

  it.each(['0', '1', '8', '9'])('explains that the digit %s is not Base32', (digit) => {
    const error = base32ErrorFrom(() => decodeBase32(`MZXW${digit}YTB`));
    expect(error.char).toBe(digit);
    expect(error.position).toBe(5);
    expect(error.message).toBe(
      `Invalid character "${digit}" at position 5. Base32 uses A–Z and 2–7.`,
    );
  });

  it('gives the same hint for any other invalid character', () => {
    const error = base32ErrorFrom(() => decodeBase32('AB!C@'));
    expect(error.char).toBe('!');
    expect(error.position).toBe(3);
    expect(error.message).toBe('Invalid character "!" at position 3. Base32 uses A–Z and 2–7.');
  });

  it.each([
    ['dotless i', 'ABCı'],
    ['sharp s', 'ABCß'],
    ['long s', 'ABCſ'],
    ['full-width A', 'ABCＡ'],
  ])('rejects the non-ASCII %s instead of uppercasing it into ASCII', (_name, input) => {
    const error = base32ErrorFrom(() => decodeBase32(input));
    expect(error.char).toBe(input.slice(3));
    expect(error.position).toBe(4);
  });

  it('reports an emoji as one whole character', () => {
    const error = base32ErrorFrom(() => decodeBase32('AB\u{1F600}CD'));
    expect(error.char).toBe('\u{1F600}');
    expect(error.position).toBe(3);
  });

  it('shows invisible characters as code points in the message', () => {
    const error = base32ErrorFrom(() => decodeBase32('ABCD​EFG'));
    expect(error.char).toBe('​');
    expect(error.position).toBe(5);
    expect(error.message).toBe('Invalid character "U+200B" at position 5. Base32 uses A–Z and 2–7.');
  });

  it.each([
    ['MZ=XW6', 3],
    ['MZXW6=YQ', 6],
    ['MY== ==A', 3],
    ['=MZXW6', 1],
  ])('treats "=" before the end of %j as an invalid character', (input, position) => {
    const error = base32ErrorFrom(() => decodeBase32(input));
    expect(error.char).toBe('=');
    expect(error.position).toBe(position);
    expect(error.message).toBe(
      `Invalid character "=" at position ${position}. Base32 uses A–Z and 2–7.`,
    );
  });

  it('reports a "=" in the middle before a later invalid character', () => {
    const error = base32ErrorFrom(() => decodeBase32('AB=1'));
    expect(error.char).toBe('=');
    expect(error.position).toBe(3);
  });

  it.each([
    ['A', 1],
    ['ABC', 3],
    ['ABCDEF', 6],
    ['ABCDEFGHA', 1],
    ['ABCDEFGHABC', 3],
    ['ABCDEFGHABCDEF', 6],
    ['AB-CD EF', 6],
  ])('rejects %j (length %% 8 = %i)', (input) => {
    const error = base32ErrorFrom(() => decodeBase32(input));
    expect(error.message).toBe(LENGTH_MESSAGE);
    expect(error.char).toBeNull();
    expect(error.position).toBeNull();
  });

  it.each([
    ['MY', 1],
    ['MZXQ', 2],
    ['MZXW6', 3],
    ['MZXW6YQ', 4],
    ['MZXW6YTB', 5],
  ])('accepts the valid length of %j (%i bytes)', (input, byteLength) => {
    expect(decodeBase32(input)).toHaveLength(byteLength);
  });

  it('Base32Error is a named Error subclass', () => {
    const error = new Base32Error('Example');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('Base32Error');
    expect(error.message).toBe('Example');
    expect(error.char).toBeNull();
    expect(error.position).toBeNull();
  });

  it('encodeBase32 rejects anything but a Uint8Array', () => {
    expect(() => encodeBase32('foobar')).toThrow(TypeError);
    expect(() => encodeBase32([102, 111, 111])).toThrow(TypeError);
    expect(() => encodeBase32(undefined)).toThrow(TypeError);
  });
});

describe('secretBits', () => {
  it('counts whole decoded bytes', () => {
    expect(secretBits('JBSWY3DPEHPK3PXP')).toBe(80); // 16 characters
    expect(secretBits('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')).toBe(160); // 32 characters
    expect(secretBits('MZXW6YQ')).toBe(32);
    expect(secretBits('MY')).toBe(8);
    expect(secretBits('')).toBe(0);
    expect(secretBits(undefined)).toBe(0);
  });

  it('agrees with the decoded length', () => {
    for (const secret of ['MY', 'MZXQ', 'MZXW6', 'MZXW6YQ', 'MZXW6YTB', 'JBSWY3DPEHPK3PXP']) {
      expect(secretBits(secret)).toBe(decodeBase32(secret).length * 8);
    }
  });

  it('marks secrets below 80 bits as weak, and 16-character keys as acceptable', () => {
    expect(WEAK_SECRET_BITS).toBe(80);
    expect(secretBits('JBSWY3DPEHPK3PX') < WEAK_SECRET_BITS).toBe(true); // 15 chars = 72 bits
    expect(secretBits('JBSWY3DPEHPK3PXP') < WEAK_SECRET_BITS).toBe(false);
  });
});

describe('normalizeSecret', () => {
  it('returns the canonical stored form', () => {
    expect(normalizeSecret(' jbsw y3dp-ehpk 3pxp== ')).toBe('JBSWY3DPEHPK3PXP');
    expect(normalizeSecret('mfrg-gzdf-mztw-q2lk-nnwg-23tp-obyx-e43u')).toBe(
      'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U',
    );
  });

  it('is idempotent', () => {
    const once = normalizeSecret('gezd gnbv gy3t qojq gezd gnbv gy3t qojq');
    expect(normalizeSecret(once)).toBe(once);
  });

  it('validates exactly like decodeBase32', () => {
    expect(() => normalizeSecret('ABC')).toThrow(Base32Error);
    expect(() => normalizeSecret('ABC1DEFG')).toThrow(
      'Invalid character "1" at position 4. Base32 uses A–Z and 2–7.',
    );
  });
});
