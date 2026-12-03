import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeBase32 } from '../src/lib/base32.js';
import {
  MAX_LABEL_LENGTH,
  OtpauthError,
  WEAK_SECRET_WARNING,
  buildOtpauth,
  isMigrationUri,
  isOtpauthUri,
  parseMigration,
  parseOtpauth,
} from '../src/lib/otpauth.js';
import {
  MAX_IMAGE_BYTES,
  QrError,
  decodeFrame,
  decodeQrFromBlob,
  loadJsQR,
  loadQrGenerator,
  renderQrToCanvas,
  wipeCanvas,
} from '../src/lib/qr.js';

/** Widely used public example key (not an RFC key). */
const SECRET = 'JBSWY3DPEHPK3PXP';
/** Base32 of the RFC 4226 ASCII key "12345678901234567890". */
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

const GOOGLE_EXAMPLE_URI =
  'otpauth://totp/Example:alice@google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example';
const GOOGLE_EXAMPLE = {
  type: 'totp',
  issuer: 'Example',
  name: 'alice@google.com',
  secret: SECRET,
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  counter: 0,
  warnings: [],
};

/** Returns what `fn` throws; fails the test when it does not throw. */
function errorFrom(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to throw');
}

/** A TOTP link for SECRET with the given label and extra query text. */
const totpUri = (label, query = '') => `otpauth://totp/${label}?secret=${SECRET}${query}`;

// ---------------------------------------------------------------------------------------------

describe('isOtpauthUri / isMigrationUri', () => {
  it('recognise their schemes case-insensitively after trimming', () => {
    expect(isOtpauthUri(GOOGLE_EXAMPLE_URI)).toBe(true);
    expect(isOtpauthUri('  OTPAUTH://TOTP/x?secret=A \n')).toBe(true);
    expect(isOtpauthUri('otpauth-migration://offline?data=x')).toBe(false);
    expect(isOtpauthUri('https://example.invalid/otpauth://')).toBe(false);
    expect(isOtpauthUri(null)).toBe(false);

    expect(isMigrationUri(' Otpauth-Migration://offline?data=x ')).toBe(true);
    expect(isMigrationUri(GOOGLE_EXAMPLE_URI)).toBe(false);
    expect(isMigrationUri(undefined)).toBe(false);
  });
});

describe('parseOtpauth', () => {
  it('parses the Google Authenticator example link', () => {
    expect(parseOtpauth(GOOGLE_EXAMPLE_URI)).toEqual(GOOGLE_EXAMPLE);
  });

  it('accepts an upper-case scheme and type, and surrounding whitespace', () => {
    expect(
      parseOtpauth('OTPAUTH://TOTP/Example:alice@google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example'),
    ).toEqual(GOOGLE_EXAMPLE);
    expect(parseOtpauth(`  ${GOOGLE_EXAMPLE_URI}\r\n`)).toEqual(GOOGLE_EXAMPLE);
    expect(parseOtpauth(`OtpAuth://HoTp/x?secret=${SECRET}`).type).toBe('hotp');
  });

  it('takes the issuer from the parameter when the label has no prefix', () => {
    const draft = parseOtpauth(totpUri('alice@google.com', '&issuer=Example'));
    expect(draft.issuer).toBe('Example');
    expect(draft.name).toBe('alice@google.com');
  });

  it('takes the issuer from the label prefix when there is no parameter', () => {
    const draft = parseOtpauth(totpUri('Example:alice@google.com'));
    expect(draft.issuer).toBe('Example');
    expect(draft.name).toBe('alice@google.com');
  });

  it('lets the issuer parameter win over a conflicting label prefix', () => {
    const draft = parseOtpauth(totpUri('Foo:alice', '&issuer=Bar'));
    expect(draft.issuer).toBe('Bar');
    expect(draft.name).toBe('alice');
  });

  it('falls back to the label prefix when the issuer parameter is blank', () => {
    expect(parseOtpauth(totpUri('Foo:alice', '&issuer=')).issuer).toBe('Foo');
    expect(parseOtpauth(totpUri('Foo:alice', '&issuer=%20')).issuer).toBe('Foo');
  });

  it('splits on an encoded %3A separator in either letter case', () => {
    expect(parseOtpauth(totpUri('Example%3Aalice%40google.com'))).toMatchObject({
      issuer: 'Example',
      name: 'alice@google.com',
    });
    expect(parseOtpauth(totpUri('Example%3aalice'))).toMatchObject({ issuer: 'Example', name: 'alice' });
  });

  it('splits the raw label once, so a later encoded colon stays in the name', () => {
    expect(parseOtpauth(totpUri('Example:user%3Aname'))).toMatchObject({
      issuer: 'Example',
      name: 'user:name',
    });
  });

  it('splits before decoding, so the text "%3A" inside an issuer is not a separator', () => {
    expect(parseOtpauth(totpUri('Foo%253Abar:alice'))).toMatchObject({
      issuer: 'Foo%3Abar',
      name: 'alice',
    });
  });

  it('keeps an issuer that contains ":" whole when the label starts with the issuer parameter', () => {
    const expected = { issuer: 'Foo:Bar', name: 'alice' };
    // encodeURIComponent form (what buildOtpauth writes), with either separator
    expect(parseOtpauth(totpUri('Foo%3ABar:alice', '&issuer=Foo%3ABar'))).toMatchObject(expected);
    expect(parseOtpauth(totpUri('Foo%3ABar%3Aalice', '&issuer=Foo%3ABar'))).toMatchObject(expected);
    // raw form
    expect(parseOtpauth(totpUri('Foo:Bar:alice', '&issuer=Foo%3ABar'))).toMatchObject(expected);
    // a padded issuer parameter still matches the trimmed label prefix
    expect(parseOtpauth(totpUri('Foo%3ABar:alice', '&issuer=%20Foo%3ABar%20'))).toMatchObject(expected);
    // without the parameter, the first separator wins
    expect(parseOtpauth(totpUri('Foo:Bar:alice'))).toMatchObject({ issuer: 'Foo', name: 'Bar:alice' });
  });

  it('leaves issuer and name empty for a link without a label (the review form asks)', () => {
    for (const uri of [`otpauth://totp/?secret=${SECRET}`, `otpauth://totp?secret=${SECRET}`]) {
      expect(parseOtpauth(uri)).toEqual({ ...GOOGLE_EXAMPLE, issuer: '', name: '' });
    }
  });

  it('decodes %20 in issuers and account names', () => {
    const draft = parseOtpauth(totpUri('ACME%20Co:john%20doe%40example.com', '&issuer=ACME%20Co'));
    expect(draft.issuer).toBe('ACME Co');
    expect(draft.name).toBe('john doe@example.com');
    // '+' in the query is a space (form encoding); in the label path it stays a literal '+'.
    expect(parseOtpauth(totpUri('a+b', '&issuer=Big+Corp'))).toMatchObject({
      issuer: 'Big Corp',
      name: 'a+b',
    });
  });

  it('trims leading spaces after the separator and spaces around the issuer', () => {
    expect(parseOtpauth(totpUri('Example:%20%20alice')).name).toBe('alice');
    expect(parseOtpauth(totpUri('Example:  alice')).name).toBe('alice');
    expect(parseOtpauth(totpUri('%20Example%20:alice')).issuer).toBe('Example');
    expect(parseOtpauth(totpUri('alice', '&issuer=%20Example%20')).issuer).toBe('Example');
  });

  it('decodes Unicode issuers and names, raw or percent-encoded UTF-8', () => {
    expect(
      parseOtpauth(totpUri('Caf%C3%A9:%E6%97%A5%E6%9C%AC%20%F0%9F%94%91', '&issuer=Caf%C3%A9')),
    ).toMatchObject({ issuer: 'Café', name: '日本 🔑' });
    expect(parseOtpauth(totpUri('Café:日本🔑'))).toMatchObject({ issuer: 'Café', name: '日本🔑' });
    expect(parseOtpauth(totpUri('Café:k%C3%A4the', '&issuer=Caf%C3%A9'))).toMatchObject({
      issuer: 'Café',
      name: 'käthe',
    });
  });

  it('keeps the raw text of a label half whose escapes are malformed', () => {
    expect(parseOtpauth(totpUri('Bad%E0%A4%A:alice%ZZ'))).toMatchObject({
      issuer: 'Bad%E0%A4%A',
      name: 'alice%ZZ',
    });
  });

  it('truncates issuers and names longer than 256 characters, with warnings', () => {
    const draft = parseOtpauth(totpUri(`Example:${'a'.repeat(300)}`, `&issuer=${'b'.repeat(300)}`));
    expect(MAX_LABEL_LENGTH).toBe(256);
    expect(draft.issuer).toBe('b'.repeat(256));
    expect(draft.name).toBe('a'.repeat(256));
    expect(draft.warnings).toEqual([
      'Issuer was longer than 256 characters and was shortened.',
      'Account name was longer than 256 characters and was shortened.',
    ]);
  });

  it('never cuts an emoji in half when truncating', () => {
    const name = `a${'😀'.repeat(200)}`; // 401 UTF-16 code units
    const draft = parseOtpauth(totpUri(`Example:${encodeURIComponent(name)}`));
    expect(draft.name).toHaveLength(255);
    expect(draft.name).toBe(name.slice(0, 255));
    expect(draft.name.endsWith('😀')).toBe(true);
  });

  it('accepts algorithm names in any letter case', () => {
    expect(parseOtpauth(totpUri('x', '&algorithm=sha256')).algorithm).toBe('SHA256');
    expect(parseOtpauth(totpUri('x', '&algorithm=SHA512')).algorithm).toBe('SHA512');
    expect(parseOtpauth(totpUri('x', '&algorithm=Sha-1')).algorithm).toBe('SHA1');
    expect(parseOtpauth(totpUri('x')).algorithm).toBe('SHA1');
  });

  it('rejects MD5 and other unsupported algorithms', () => {
    const error = errorFrom(() => parseOtpauth(totpUri('x', '&algorithm=MD5')));
    expect(error).toBeInstanceOf(OtpauthError);
    expect(error.name).toBe('OtpauthError');
    expect(error.message).toBe(
      'Unsupported algorithm "MD5" — only SHA1, SHA256 and SHA512 are supported.',
    );
    expect(() => parseOtpauth(totpUri('x', '&algorithm=SHA3-256'))).toThrow(OtpauthError);
  });

  it('accepts 6, 7 and 8 digits (default 6)', () => {
    expect(parseOtpauth(totpUri('x', '&digits=8')).digits).toBe(8);
    expect(parseOtpauth(totpUri('x', '&digits=7')).digits).toBe(7);
    expect(parseOtpauth(totpUri('x', '&digits=6')).digits).toBe(6);
    expect(parseOtpauth(totpUri('x')).digits).toBe(6);
  });

  it.each(['5', '9', 'abc', '6.5', '-6', '0x8'])('rejects digits=%s', (digits) => {
    const error = errorFrom(() => parseOtpauth(totpUri('x', `&digits=${digits}`)));
    expect(error).toBeInstanceOf(OtpauthError);
    expect(error.message).toBe('Digits must be a whole number from 6 to 8.');
  });

  it('accepts whole-second periods from 1 to 300 (default 30)', () => {
    expect(parseOtpauth(totpUri('x', '&period=60')).period).toBe(60);
    expect(parseOtpauth(totpUri('x', '&period=1')).period).toBe(1);
    expect(parseOtpauth(totpUri('x', '&period=300')).period).toBe(300);
    expect(parseOtpauth(totpUri('x')).period).toBe(30);
  });

  it.each(['0', '301', '1.5', '-30', 'abc'])('rejects period=%s', (period) => {
    const error = errorFrom(() => parseOtpauth(totpUri('x', `&period=${period}`)));
    expect(error).toBeInstanceOf(OtpauthError);
    expect(error.message).toBe('Period must be a whole number of seconds from 1 to 300.');
  });

  it('defaults a missing HOTP counter to 0 and reads explicit counters', () => {
    const base = `otpauth://hotp/RFC:test?secret=${RFC_SECRET}&issuer=RFC`;
    expect(parseOtpauth(base)).toEqual({
      type: 'hotp',
      issuer: 'RFC',
      name: 'test',
      secret: RFC_SECRET,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
      warnings: [],
    });
    expect(parseOtpauth(`${base}&counter=42`).counter).toBe(42);
    expect(parseOtpauth(`${base}&counter=9007199254740991`).counter).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each(['-1', '1.5', 'abc', '9007199254740992'])('rejects HOTP counter=%s', (counter) => {
    expect(() => parseOtpauth(`otpauth://hotp/x?secret=${SECRET}&counter=${counter}`)).toThrow(
      /^Counter must be a whole number/,
    );
  });

  it('ignores a period on HOTP links and a counter on TOTP links', () => {
    expect(parseOtpauth(`otpauth://hotp/x?secret=${SECRET}&period=0`).period).toBe(30);
    expect(parseOtpauth(totpUri('x', '&counter=99')).counter).toBe(0);
  });

  it('normalizes secrets pasted with spaces, lowercase, hyphens and padding', () => {
    expect(parseOtpauth('otpauth://totp/x?secret=jbsw%20y3dp-ehpk+3pxp%3D%3D').secret).toBe(SECRET);
    expect(parseOtpauth('otpauth://totp/x?secret=JBSW-Y3DP-EHPK-3PXP====').secret).toBe(SECRET);
    expect(parseOtpauth(`otpauth://totp/x?secret=${RFC_SECRET.toLowerCase()}`).secret).toBe(RFC_SECRET);
  });

  it.each([
    ['a missing secret', 'otpauth://totp/Example:alice?issuer=Example'],
    ['an empty secret', 'otpauth://totp/Example:alice?secret=&issuer=Example'],
    ['a blank secret', 'otpauth://totp/Example:alice?secret=%20%20&issuer=Example'],
  ])('requires a secret (%s)', (_, uri) => {
    const error = errorFrom(() => parseOtpauth(uri));
    expect(error).toBeInstanceOf(OtpauthError);
    expect(error.message).toBe('This link has no secret key.');
  });

  it('names the first invalid secret character', () => {
    const error = errorFrom(() => parseOtpauth('otpauth://totp/x?secret=JBSWY3DPEHPK3PX1'));
    expect(error).toBeInstanceOf(OtpauthError);
    expect(error.message).toMatch(/^Secret: /);
    expect(error.message).toContain('"1"');
    expect(error.message).not.toContain('JBSWY3DPEHPK3PX');
    expect(() => parseOtpauth('otpauth://totp/x?secret=JBSWY3DP!EHPK3PXP')).toThrow(/"!"/);
  });

  it('warns about keys shorter than 80 bits without blocking them', () => {
    const draft = parseOtpauth('otpauth://totp/Weak:key?secret=JBSWY3DP');
    expect(draft.secret).toBe('JBSWY3DP');
    expect(draft.warnings).toEqual([WEAK_SECRET_WARNING]);
    expect(WEAK_SECRET_WARNING).toBe(
      'This key is shorter than 80 bits. It will work, but the service issued a weak key.',
    );
    expect(parseOtpauth(GOOGLE_EXAMPLE_URI).warnings).toEqual([]); // exactly 80 bits is fine
  });

  it('ignores unknown parameters, including image=', () => {
    const draft = parseOtpauth(
      `${GOOGLE_EXAMPLE_URI}&image=https%3A%2F%2Ftracker.invalid%2Flogo.png&color=ff0000&foo=bar`,
    );
    expect(draft).toEqual(GOOGLE_EXAMPLE);
    expect(Object.keys(draft).sort()).toEqual(Object.keys(GOOGLE_EXAMPLE).sort());
    expect(JSON.stringify(draft)).not.toContain('tracker');
  });

  it('reads parameter names case-insensitively and ignores the fragment', () => {
    expect(
      parseOtpauth(`otpauth://totp/alice@google.com?SECRET=${SECRET}&Issuer=Example#issuer=Other`),
    ).toEqual(GOOGLE_EXAMPLE);
  });

  it.each([
    ['https', `https://example.invalid/totp/x?secret=${SECRET}`],
    ['a single slash', `otpauth:/totp/x?secret=${SECRET}`],
    ['a look-alike scheme', `otpauthx://totp/x?secret=${SECRET}`],
    ['no scheme', `totp/x?secret=${SECRET}`],
    ['an empty string', ''],
    ['whitespace', '   '],
    ['null', null],
    ['a number', 42],
  ])('rejects the wrong scheme (%s)', (_, uri) => {
    expect(() => parseOtpauth(uri)).toThrow(OtpauthError);
  });

  it('points out that a migration link is not a single-account link', () => {
    expect(() => parseOtpauth('otpauth-migration://offline?data=CgA')).toThrow(/otpauth-migration/);
  });

  it('rejects unsupported OTP types', () => {
    expect(() => parseOtpauth(`otpauth://steam/Steam:alice?secret=${SECRET}`)).toThrow(
      'Unsupported OTP type "steam" — only TOTP and HOTP are supported.',
    );
    expect(() => parseOtpauth(`otpauth://MOTP/x?secret=${SECRET}`)).toThrow(
      'Unsupported OTP type "motp"',
    );
    expect(() => parseOtpauth(`otpauth://?secret=${SECRET}`)).toThrow(OtpauthError);
  });

  it('never echoes long type text or the secret in error messages', () => {
    const typeError = errorFrom(() =>
      parseOtpauth(`otpauth://${SECRET}${SECRET}/x?secret=${SECRET}`),
    );
    expect(typeError.message).toBe('Unsupported OTP type — only TOTP and HOTP are supported.');
    for (const uri of [
      totpUri('x', '&digits=5'),
      totpUri('x', '&period=0'),
      totpUri('x', '&algorithm=MD5'),
      `otpauth://steam/x?secret=${SECRET}`,
    ]) {
      expect(errorFrom(() => parseOtpauth(uri)).message).not.toContain(SECRET);
    }
  });
});

// ---------------------------------------------------------------------------------------------

describe('buildOtpauth', () => {
  const base = {
    type: 'totp',
    issuer: 'Example',
    name: 'alice@google.com',
    secret: SECRET,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
  };

  it('builds a default TOTP link', () => {
    expect(buildOtpauth(base)).toBe(
      'otpauth://totp/Example:alice%40google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example',
    );
  });

  it('adds algorithm, digits and period only when they differ from the defaults', () => {
    expect(
      buildOtpauth({
        ...base,
        issuer: 'ACME Co',
        name: 'bob',
        secret: RFC_SECRET,
        algorithm: 'SHA256',
        digits: 8,
        period: 60,
      }),
    ).toBe(
      'otpauth://totp/ACME%20Co:bob?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60',
    );
  });

  it('always writes the counter for HOTP, and never a period', () => {
    expect(
      buildOtpauth({ ...base, type: 'hotp', issuer: 'RFC Test', name: 'hotp', secret: RFC_SECRET, counter: 7 }),
    ).toBe(
      'otpauth://hotp/RFC%20Test:hotp?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=RFC%20Test&counter=7',
    );
    expect(buildOtpauth({ ...base, type: 'hotp', counter: 0, period: 60 })).toBe(
      'otpauth://hotp/Example:alice%40google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&counter=0',
    );
  });

  it('omits the issuer prefix and parameter when there is no issuer', () => {
    expect(buildOtpauth({ ...base, issuer: '', name: 'alice' })).toBe(
      'otpauth://totp/alice?secret=JBSWY3DPEHPK3PXP',
    );
  });

  it('encodes spaces as %20, never +', () => {
    const uri = buildOtpauth({ ...base, issuer: 'My Bank', name: 'John Smith' });
    expect(uri).toBe(
      'otpauth://totp/My%20Bank:John%20Smith?secret=JBSWY3DPEHPK3PXP&issuer=My%20Bank',
    );
    expect(uri).not.toContain('+');
  });

  it('percent-encodes reserved characters and Unicode', () => {
    expect(buildOtpauth({ ...base, issuer: 'Tom & Jerry: 100%', name: 'Café 🔑' })).toBe(
      'otpauth://totp/Tom%20%26%20Jerry%3A%20100%25:Caf%C3%A9%20%F0%9F%94%91?secret=JBSWY3DPEHPK3PXP&issuer=Tom%20%26%20Jerry%3A%20100%25',
    );
  });

  it('writes the canonical secret and algorithm spelling', () => {
    expect(buildOtpauth({ ...base, secret: 'jbsw y3dp-ehpk 3pxp', algorithm: 'sha-512' })).toBe(
      'otpauth://totp/Example:alice%40google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&algorithm=SHA512',
    );
  });

  it('refuses accounts that no authenticator could use', () => {
    expect(() => buildOtpauth({ ...base, digits: 9 })).toThrow(OtpauthError);
    expect(() => buildOtpauth({ ...base, period: 0 })).toThrow(OtpauthError);
    expect(() => buildOtpauth({ ...base, type: 'steam' })).toThrow(OtpauthError);
    expect(() => buildOtpauth({ ...base, secret: '' })).toThrow(OtpauthError);
    expect(() => buildOtpauth({ ...base, type: 'hotp', counter: -1 })).toThrow(OtpauthError);
    expect(() => buildOtpauth(null)).toThrow(OtpauthError);
  });
});

describe('round trip: parseOtpauth(buildOtpauth(account))', () => {
  const totp = { type: 'totp', secret: SECRET, algorithm: 'SHA1', digits: 6, period: 30, counter: 0 };
  const hotp = { type: 'hotp', secret: RFC_SECRET, algorithm: 'SHA1', digits: 6, period: 30, counter: 0 };
  const matrix = [
    { ...totp, issuer: 'Example', name: 'alice@google.com' },
    { ...totp, issuer: 'ACME Co', name: 'john doe' },
    { ...totp, issuer: 'Foo:Bar', name: 'alice' },
    { ...totp, issuer: 'A:B:C', name: 'x:y' },
    { ...totp, issuer: 'GitHub', name: 'octo:cat' },
    { ...totp, issuer: 'Tom & Jerry', name: 'cat&mouse=1;2' },
    { ...totp, issuer: 'Café', name: '日本 🔑' },
    { ...totp, issuer: 'Ünïcödé 😀:Ω', name: 'naïve@例え.jp' },
    { ...totp, issuer: 'Plus+Sign', name: 'a+b@example.com' },
    { ...totp, issuer: 'Percent%25', name: '100%' },
    { ...totp, issuer: 'Weird%3AIssuer', name: 'bob' },
    { ...totp, issuer: 'Hash#Tag?', name: 'q?a#b/c' },
    { ...totp, issuer: "O'Reilly (Media)!", name: '*~' },
    { ...totp, issuer: '', name: 'solo' },
    { ...totp, issuer: 'Only issuer', name: '' },
    { ...totp, issuer: 'Trailing', name: 'name with a trailing space ' },
    { ...totp, issuer: 'L'.repeat(256), name: 'n'.repeat(256) },
    { ...totp, issuer: 'SHA-256 Bank', name: 'eve', secret: RFC_SECRET, algorithm: 'SHA256', digits: 8, period: 60 },
    { ...totp, issuer: 'Odd', name: 'seven', algorithm: 'SHA512', digits: 7, period: 45 },
    { ...totp, issuer: 'Fast', name: 'tick', period: 1 },
    { ...totp, issuer: 'Slow', name: 'tock', period: 300 },
    { ...hotp, issuer: 'RFC Test', name: 'hotp' },
    { ...hotp, issuer: 'Big:Counter & Co', name: 'max', algorithm: 'SHA512', digits: 8, counter: Number.MAX_SAFE_INTEGER },
  ];

  it.each(matrix)('round-trips "$issuer" / "$name" ($type)', (account) => {
    expect(parseOtpauth(buildOtpauth(account))).toEqual({ ...account, warnings: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// otpauth-migration:// — payloads built with a tiny protobuf encoder

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH = 2;
const WIRE_GROUP_START = 3;
const WIRE_FIXED32 = 5;

/** Protobuf base-128 varint; negative numbers are sign-extended to 64 bits like int32/int64. */
function varint(value) {
  let rest = BigInt.asUintN(64, BigInt(value));
  const out = [];
  while (rest > 0x7fn) {
    out.push(Number(rest & 0x7fn) | 0x80);
    rest >>= 7n;
  }
  out.push(Number(rest));
  return out;
}
const fieldKey = (field, wire) => varint(field * 8 + wire);
const varintField = (field, value) => [...fieldKey(field, WIRE_VARINT), ...varint(value)];
const bytesField = (field, bytes) => [...fieldKey(field, WIRE_LENGTH), ...varint(bytes.length), ...bytes];
const utf8 = (text) => [...new TextEncoder().encode(text)];
const stringField = (field, text) => bytesField(field, utf8(text));

/** OtpParameters; undefined fields are omitted, as proto3 omits default values. */
function otpParameters({ secret, name, issuer, algorithm, digits, type, counter, extra = [] }) {
  return [
    ...(secret === undefined ? [] : bytesField(1, secret)),
    ...(name === undefined ? [] : stringField(2, name)),
    ...(issuer === undefined ? [] : stringField(3, issuer)),
    ...(algorithm === undefined ? [] : varintField(4, algorithm)),
    ...(digits === undefined ? [] : varintField(5, digits)),
    ...(type === undefined ? [] : varintField(6, type)),
    ...(counter === undefined ? [] : varintField(7, counter)),
    ...extra,
  ];
}

/** MigrationPayload. */
function migrationPayload({ accounts = [], version, batchSize, batchIndex, batchId, extra = [] }) {
  return Uint8Array.from([
    ...accounts.flatMap((account) => bytesField(1, otpParameters(account))),
    ...(version === undefined ? [] : varintField(2, version)),
    ...(batchSize === undefined ? [] : varintField(3, batchSize)),
    ...(batchIndex === undefined ? [] : varintField(4, batchIndex)),
    ...(batchId === undefined ? [] : varintField(5, batchId)),
    ...extra,
  ]);
}

const toBase64 = (bytes) => Buffer.from(Uint8Array.from(bytes)).toString('base64');
const migrationUri = (bytes) =>
  `otpauth-migration://offline?data=${encodeURIComponent(toBase64(bytes))}`;

/** "Hello!" + DE AD BE EF is the 10-byte key behind JBSWY3DPEHPK3PXP. */
const GOOGLE_TOTP = {
  secret: [...utf8('Hello!'), 0xde, 0xad, 0xbe, 0xef],
  name: 'alice@google.com',
  issuer: 'Example',
  algorithm: 1, // SHA1
  digits: 1, // six
  type: 2, // TOTP
};
const ACME_HOTP = {
  secret: utf8('12345678901234567890'),
  name: 'bob',
  issuer: 'Acme',
  algorithm: 2, // SHA256
  digits: 2, // eight
  type: 1, // HOTP
  counter: 7,
};
const ACME_DRAFT = {
  type: 'hotp',
  issuer: 'Acme',
  name: 'bob',
  secret: RFC_SECRET,
  algorithm: 'SHA256',
  digits: 8,
  period: 30,
  counter: 7,
  warnings: [],
};

describe('parseMigration', () => {
  it('decodes a TOTP (SHA1, 6 digits) and an HOTP (SHA256, 8 digits, counter 7) account', () => {
    const bytes = migrationPayload({
      accounts: [GOOGLE_TOTP, ACME_HOTP],
      version: 1,
      batchSize: 1,
      batchIndex: 0,
      batchId: -1320898453, // int32 batch ids are often negative (10-byte varints)
    });
    expect(parseMigration(migrationUri(bytes))).toEqual({
      drafts: [GOOGLE_EXAMPLE, ACME_DRAFT],
      batch: { version: 1, size: 1, index: 0, id: -1320898453 },
      unsupported: [],
    });
  });

  it('reads the batch fields of a multi-QR export', () => {
    const bytes = migrationPayload({
      accounts: [GOOGLE_TOTP],
      version: 1,
      batchSize: 3,
      batchIndex: 2,
      batchId: 123456789,
    });
    expect(parseMigration(migrationUri(bytes)).batch).toEqual({
      version: 1,
      size: 3,
      index: 2,
      id: 123456789,
    });
  });

  it('applies the proto3 defaults for omitted fields', () => {
    const result = parseMigration(migrationUri(migrationPayload({
      accounts: [{ secret: GOOGLE_TOTP.secret, name: 'solo' }],
    })));
    expect(result.drafts).toEqual([{ ...GOOGLE_EXAMPLE, issuer: '', name: 'solo' }]);
    expect(result.batch).toEqual({ version: 0, size: 1, index: 0, id: null });
  });

  it('splits names in "Issuer:account" form', () => {
    const bytes = migrationPayload({
      accounts: [
        { ...GOOGLE_TOTP, issuer: undefined, name: 'GitHub:octocat' },
        { ...GOOGLE_TOTP, issuer: 'Google', name: 'Google:alice@gmail.com' },
        { ...GOOGLE_TOTP, issuer: undefined, name: 'Slack: carol' },
        { ...GOOGLE_TOTP, issuer: 'Google', name: 'Other:bob' },
      ],
    });
    const labels = parseMigration(migrationUri(bytes)).drafts.map(({ issuer, name }) => ({ issuer, name }));
    expect(labels).toEqual([
      { issuer: 'GitHub', name: 'octocat' },
      { issuer: 'Google', name: 'alice@gmail.com' },
      { issuer: 'Slack', name: 'carol' },
      { issuer: 'Google', name: 'Other:bob' },
    ]);
  });

  it('decodes Unicode names and issuers', () => {
    const bytes = migrationPayload({ accounts: [{ ...GOOGLE_TOTP, issuer: 'Café 日本', name: '🔑 käthe' }] });
    expect(parseMigration(migrationUri(bytes)).drafts[0]).toMatchObject({
      issuer: 'Café 日本',
      name: '🔑 käthe',
    });
  });

  it('reports MD5 and other unusable entries instead of importing them', () => {
    const bytes = migrationPayload({
      accounts: [
        GOOGLE_TOTP,
        { ...GOOGLE_TOTP, issuer: 'OldCorp', name: 'legacy', algorithm: 4 },
        { ...GOOGLE_TOTP, issuer: 'Future', name: 'algo', algorithm: 9 },
        { ...GOOGLE_TOTP, issuer: 'Odd', name: 'digits', digits: 3 },
        { ...GOOGLE_TOTP, issuer: 'Odd', name: 'type', type: 5 },
        { ...GOOGLE_TOTP, issuer: 'Empty', name: 'key', secret: [] },
        { ...ACME_HOTP, issuer: 'Huge', name: 'counter', counter: 2n ** 53n },
        ACME_HOTP,
      ],
    });
    const result = parseMigration(migrationUri(bytes));
    expect(result.drafts).toEqual([GOOGLE_EXAMPLE, ACME_DRAFT]);
    expect(result.unsupported).toEqual([
      { issuer: 'OldCorp', name: 'legacy', reason: expect.stringMatching(/MD5/) },
      { issuer: 'Future', name: 'algo', reason: expect.stringMatching(/algorithm/) },
      { issuer: 'Odd', name: 'digits', reason: expect.stringMatching(/digits/) },
      { issuer: 'Odd', name: 'type', reason: expect.stringMatching(/type/) },
      { issuer: 'Empty', name: 'key', reason: expect.stringMatching(/secret/) },
      { issuer: 'Huge', name: 'counter', reason: expect.stringMatching(/counter/) },
    ]);
  });

  it('keeps the largest safe HOTP counter and ignores counters on TOTP entries', () => {
    const bytes = migrationPayload({
      accounts: [
        { ...ACME_HOTP, counter: Number.MAX_SAFE_INTEGER },
        { ...GOOGLE_TOTP, counter: 2n ** 60n },
      ],
    });
    const [hotpDraft, totpDraft] = parseMigration(migrationUri(bytes)).drafts;
    expect(hotpDraft.counter).toBe(Number.MAX_SAFE_INTEGER);
    expect(totpDraft.counter).toBe(0);
  });

  it('warns about short keys and names unnamed entries', () => {
    const bytes = migrationPayload({ accounts: [{ secret: [1, 2, 3, 4, 5] }] });
    const [draft] = parseMigration(migrationUri(bytes)).drafts;
    expect(draft.secret).toBe('AEBAGBAF');
    expect(draft.name).toBe('Imported account 1');
    expect(draft.warnings).toContain(WEAK_SECRET_WARNING);
    expect(draft.warnings).toHaveLength(2);
  });

  it('accepts standard and URL-safe Base64, padded or not, percent-encoded or raw', () => {
    // Key bytes chosen so that the Base64 text contains both '+' and '/'.
    const secret = [0xfb, 0xef, 0xbe, 0, 0xfb, 0xef, 0xbe, 0, 0xfb, 0xef, 0xbe, 0xff, 0xff, 0xff, 0xff];
    const bytes = migrationPayload({
      accounts: [{ secret, name: 'bits', issuer: 'Base64' }],
      version: 1,
      batchSize: 1,
    });
    const standard = toBase64(bytes);
    expect(standard).toContain('+');
    expect(standard).toContain('/');
    expect(standard).toMatch(/=$/);
    const urlSafe = standard.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    const expected = parseMigration(`otpauth-migration://offline?data=${encodeURIComponent(standard)}`);
    expect(Array.from(decodeBase32(expected.drafts[0].secret))).toEqual(secret);
    expect(expected.drafts[0]).toMatchObject({ issuer: 'Base64', name: 'bits' });

    const variants = [
      urlSafe,
      `${urlSafe}==`,
      standard,
      standard.replace(/=+$/, ''),
      standard.replace(/\+/g, '%20'),
      standard.replace(/\+/g, ' '),
      encodeURIComponent(standard).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    ];
    for (const data of variants) {
      expect(parseMigration(`otpauth-migration://offline?data=${data}`)).toEqual(expected);
    }
    expect(parseMigration(`OTPAUTH-MIGRATION://offline?foo=1&data=${urlSafe}#x`)).toEqual(expected);
  });

  it('skips unknown fields of every wire type', () => {
    const unknown = [
      ...varintField(20, 123456789),
      ...fieldKey(21, WIRE_FIXED64), 1, 2, 3, 4, 5, 6, 7, 8,
      ...bytesField(22, [9, 9, 9]),
      ...fieldKey(23, WIRE_FIXED32), 1, 2, 3, 4,
      // Field 4 is a varint at both levels (algorithm / batch_index); sent length-delimited, it
      // is skipped like an unknown field.
      ...bytesField(4, [1]),
    ];
    const bytes = migrationPayload({
      accounts: [{ ...GOOGLE_TOTP, extra: unknown }],
      version: 1,
      extra: unknown,
    });
    expect(parseMigration(migrationUri(bytes)).drafts).toEqual([GOOGLE_EXAMPLE]);
  });

  it('round-trips imported drafts through buildOtpauth / parseOtpauth', () => {
    const { drafts } = parseMigration(migrationUri(migrationPayload({ accounts: [GOOGLE_TOTP, ACME_HOTP] })));
    for (const draft of drafts) {
      expect(parseOtpauth(buildOtpauth(draft))).toEqual(draft);
    }
  });

  it.each([
    ['a non-migration link', GOOGLE_EXAMPLE_URI],
    ['a non-string', null],
    ['no data parameter', 'otpauth-migration://offline'],
    ['an empty data parameter', 'otpauth-migration://offline?data='],
    ['a broken percent escape', 'otpauth-migration://offline?data=%E0%A4%A'],
    ['characters outside Base64', 'otpauth-migration://offline?data=not*base64!'],
    ['an impossible Base64 length', 'otpauth-migration://offline?data=CgYKBEhlbGxv1'],
    ['plain text', `otpauth-migration://offline?data=${toBase64(utf8('Hello world'))}`],
    ['a truncated varint', `otpauth-migration://offline?data=${toBase64([0xff, 0xff, 0xff])}`],
    ['field number 0', `otpauth-migration://offline?data=${toBase64([0x00, 0x01])}`],
    ['a length past the end', `otpauth-migration://offline?data=${toBase64([0x0a, 0x10, 0x01])}`],
    ['a group wire type', `otpauth-migration://offline?data=${toBase64(fieldKey(9, WIRE_GROUP_START))}`],
    ['an 11-byte varint', `otpauth-migration://offline?data=${toBase64([0x10, ...Array(10).fill(0xff), 0x01])}`],
    ['a truncated account', migrationUri(migrationPayload({ accounts: [GOOGLE_TOTP] }).slice(0, 20))],
    ['no accounts', migrationUri(migrationPayload({ version: 1, batchSize: 1 }))],
    ['a batch index outside the batch', migrationUri(migrationPayload({ accounts: [GOOGLE_TOTP], batchSize: 2, batchIndex: 2 }))],
    ['a negative batch size', migrationUri(migrationPayload({ accounts: [GOOGLE_TOTP], batchSize: -1 }))],
  ])('throws OtpauthError for %s', (_, uri) => {
    expect(() => parseMigration(uri)).toThrow(OtpauthError);
  });
});

// ---------------------------------------------------------------------------------------------
// qr.js — Node has no canvas, so these tests use small stand-ins for the 2D canvas API.

const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];

class FakeContext2D {
  constructor(canvas) {
    this.canvas = canvas;
    this.clears = 0;
    this.reset();
  }

  reset() {
    this.fillStyle = '#000000';
    this.imageSmoothingEnabled = true;
    this.imageSmoothingQuality = 'low';
  }

  paint(x, y, w, h, rgba) {
    const { width, height, pixels } = this.canvas;
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row += 1) {
      for (let col = Math.max(0, x); col < Math.min(width, x + w); col += 1) {
        const at = (row * width + col) * 4;
        pixels[at] = rgba[0];
        pixels[at + 1] = rgba[1];
        pixels[at + 2] = rgba[2];
        pixels[at + 3] = rgba[3];
      }
    }
  }

  fillRect(x, y, w, h) {
    const style = String(this.fillStyle).toLowerCase();
    if (style !== '#ffffff' && style !== '#000000') throw new Error(`Unexpected fillStyle ${style}`);
    this.paint(x, y, w, h, style === '#ffffff' ? WHITE : BLACK);
  }

  clearRect(x, y, w, h) {
    this.clears += 1;
    this.paint(x, y, w, h, [0, 0, 0, 0]);
  }

  /** Nearest-neighbour scaling; fully transparent source pixels leave the destination as is. */
  drawImage(source, dx, dy, dw, dh) {
    const target = this.canvas.pixels;
    for (let row = 0; row < dh; row += 1) {
      const sy = Math.min(source.height - 1, Math.floor((row * source.height) / dh));
      for (let col = 0; col < dw; col += 1) {
        const sx = Math.min(source.width - 1, Math.floor((col * source.width) / dw));
        const from = (sy * source.width + sx) * 4;
        if (source.pixels[from + 3] === 0) continue;
        const to = ((dy + row) * this.canvas.width + dx + col) * 4;
        target[to] = source.pixels[from];
        target[to + 1] = source.pixels[from + 1];
        target[to + 2] = source.pixels[from + 2];
        target[to + 3] = 255;
      }
    }
  }

  getImageData(x, y, w, h) {
    if (x !== 0 || y !== 0 || w !== this.canvas.width || h !== this.canvas.height) {
      throw new Error('FakeContext2D only reads the whole canvas');
    }
    this.canvas.reads.push(`${w}x${h}`);
    return { width: w, height: h, data: this.canvas.pixels.slice() };
  }
}

class FakeCanvas {
  constructor(width = 300, height = 150) {
    this.style = {};
    this.reads = [];
    this.w = width;
    this.h = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.context = new FakeContext2D(this);
  }

  get width() {
    return this.w;
  }

  set width(value) {
    this.w = value;
    this.resize();
  }

  get height() {
    return this.h;
  }

  set height(value) {
    this.h = value;
    this.resize();
  }

  resize() {
    this.pixels = new Uint8ClampedArray(this.w * this.h * 4);
    this.context.reset();
  }

  getContext(type) {
    return type === '2d' ? this.context : null;
  }
}

/** An ImageBitmap stand-in holding a copy of a canvas' pixels. */
const bitmapFrom = (canvas) => ({
  width: canvas.width,
  height: canvas.height,
  pixels: canvas.pixels.slice(),
  close: vi.fn(),
});

const imageBlob = () => new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });

async function renderedQr(text, options) {
  const canvas = new FakeCanvas();
  const info = await renderQrToCanvas(canvas, text, options);
  return { canvas, info };
}

describe('qr.js (with canvas stand-ins)', () => {
  /** @type {FakeCanvas[]} */
  let workCanvases;

  beforeEach(() => {
    workCanvases = [];
    vi.stubGlobal(
      'OffscreenCanvas',
      class extends FakeCanvas {
        constructor(width, height) {
          super(width, height);
          workCanvases.push(this);
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads and caches jsQR and a UTF-8 qrcode-generator', async () => {
    const jsQR = await loadJsQR();
    expect(typeof jsQR).toBe('function');
    expect(await loadJsQR()).toBe(jsQR);
    const qrcode = await loadQrGenerator();
    expect(typeof qrcode).toBe('function');
    expect(qrcode.stringToBytes('é🔑')).toEqual([0xc3, 0xa9, 0xf0, 0x9f, 0x94, 0x91]);
  });

  it('renders a transfer QR that decodes back to the identical account', async () => {
    const account = {
      type: 'totp',
      issuer: 'Café: Ünïcödé & Co',
      name: '日本 🔑 alice',
      secret: RFC_SECRET,
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      counter: 0,
    };
    const uri = buildOtpauth(account);
    const { canvas } = await renderedQr(uri);
    const result = (await loadJsQR())(canvas.pixels, canvas.width, canvas.height);
    expect(result?.data).toBe(uri);
    expect(parseOtpauth(result.data)).toEqual({ ...account, warnings: [] });
  });

  it('encodes non-ASCII text as UTF-8', async () => {
    const text = 'Café 日本 🔑';
    const { canvas } = await renderedQr(text);
    expect((await loadJsQR())(canvas.pixels, canvas.width, canvas.height)?.data).toBe(text);
  });

  it('uses whole device pixels per module, a white quiet zone and at least 240 CSS px', async () => {
    vi.stubGlobal('devicePixelRatio', 1.5);
    const { canvas, info } = await renderedQr(`otpauth://totp/x?secret=${SECRET}`, { size: 200 });
    const modules = info.moduleCount + 8;
    const modulePx = info.pixelSize / modules;
    expect(Number.isInteger(modulePx)).toBe(true);
    expect(canvas.width).toBe(info.pixelSize);
    expect(canvas.height).toBe(info.pixelSize);
    expect(info.cssSize).toBeCloseTo(info.pixelSize / 1.5, 9);
    expect(info.cssSize).toBeGreaterThanOrEqual(240);
    expect(canvas.style.width).toBe(`${info.cssSize}px`);
    expect(canvas.style.height).toBe(`${info.cssSize}px`);
    // The 4-module quiet zone along the top edge is pure white.
    const quietRows = canvas.pixels.subarray(0, 4 * modulePx * canvas.width * 4);
    expect(quietRows.every((value) => value === 255)).toBe(true);
  });

  it('sizes the code close to the requested CSS size', async () => {
    const { info } = await renderedQr(`otpauth://totp/x?secret=${SECRET}`, { size: 400 });
    const modules = info.moduleCount + 8;
    expect(Math.abs(info.cssSize - 400)).toBeLessThanOrEqual(modules / 2);
  });

  it('reports text too long for any QR version', async () => {
    await expect(renderQrToCanvas(new FakeCanvas(), 'x'.repeat(5000))).rejects.toMatchObject({
      name: 'QrError',
      code: 'TOO_BIG',
    });
  });

  it('wipeCanvas clears the pixels and shrinks the canvas', () => {
    const canvas = new FakeCanvas(10, 10);
    wipeCanvas(canvas);
    expect(canvas.context.clears).toBe(1);
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    expect(() => wipeCanvas(null)).not.toThrow();
  });

  it('decodeFrame returns the text of a camera frame, or null', async () => {
    const uri = `otpauth://totp/x?secret=${SECRET}`;
    const { canvas } = await renderedQr(uri);
    const jsQR = await loadJsQR();
    expect(decodeFrame(jsQR, canvas.context, canvas.width, canvas.height)).toBe(uri);
    const blank = new FakeCanvas(64, 64);
    expect(decodeFrame(jsQR, blank.context, 64, 64)).toBeNull();
    expect(decodeFrame(jsQR, canvas.context, 0, 0)).toBeNull();
    expect(decodeFrame(null, canvas.context, canvas.width, canvas.height)).toBeNull();
  });

  it('decodes an uploaded QR image, then closes the bitmap and wipes the canvas', async () => {
    const uri = buildOtpauth({ type: 'hotp', issuer: 'RFC', name: 'test', secret: RFC_SECRET, counter: 7 });
    const { canvas } = await renderedQr(uri);
    const bitmap = bitmapFrom(canvas);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    await expect(decodeQrFromBlob(imageBlob())).resolves.toBe(uri);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(workCanvases).toHaveLength(1);
    expect(workCanvases[0].width).toBe(0);
    expect(workCanvases[0].height).toBe(0);
  });

  it('reads dark-on-transparent QR images', async () => {
    const uri = `otpauth://totp/Transparent:bg?secret=${SECRET}`;
    const { canvas } = await renderedQr(uri);
    const bitmap = bitmapFrom(canvas);
    for (let at = 0; at < bitmap.pixels.length; at += 4) {
      if (bitmap.pixels[at] === 255) bitmap.pixels.fill(0, at, at + 4); // white → transparent
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    await expect(decodeQrFromBlob(imageBlob())).resolves.toBe(uri);
  });

  it('rejects files that are not images', async () => {
    const createImageBitmap = vi.fn();
    vi.stubGlobal('createImageBitmap', createImageBitmap);
    await expect(
      decodeQrFromBlob(new Blob([`otpauth://totp/x?secret=${SECRET}`], { type: 'text/plain' })),
    ).rejects.toMatchObject({ name: 'QrError', code: 'NOT_IMAGE' });
    await expect(decodeQrFromBlob(new Blob(['x']))).rejects.toMatchObject({ code: 'NOT_IMAGE' });
    await expect(decodeQrFromBlob(null)).rejects.toMatchObject({ code: 'NOT_IMAGE' });
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('rejects images over 10 MB before decoding them', async () => {
    const createImageBitmap = vi.fn();
    vi.stubGlobal('createImageBitmap', createImageBitmap);
    const error = await decodeQrFromBlob({ type: 'image/png', size: MAX_IMAGE_BYTES + 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(QrError);
    expect(error.code).toBe('TOO_BIG');
    expect(error.message).toContain('10 MB');
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('rejects images over 4096 px on a side and still closes the bitmap', async () => {
    const bitmap = { width: 4097, height: 10, pixels: new Uint8ClampedArray(4097 * 10 * 4), close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    await expect(decodeQrFromBlob(imageBlob())).rejects.toMatchObject({ code: 'TOO_LARGE_DIMENSIONS' });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('reports images the browser cannot open', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('decode failed');
    }));
    await expect(decodeQrFromBlob(imageBlob())).rejects.toMatchObject({ code: 'LOAD_FAILED' });
  });

  it('falls back to an <img> from a blob: URL, then revokes the URL and releases the image', async () => {
    const uri = `otpauth://totp/Fallback:img?secret=${SECRET}`;
    const { canvas } = await renderedQr(uri);
    const picture = bitmapFrom(canvas);
    /** @type {Array<{ url?: string, removed: string[] }>} */
    const images = [];
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('this format needs an <img>'); // e.g. SVG, or no createImageBitmap support
    }));
    vi.stubGlobal(
      'Image',
      class FakeImage {
        constructor() {
          this.removed = [];
          images.push(this);
        }

        set src(url) {
          this.url = url;
          Object.assign(this, {
            width: picture.width,
            height: picture.height,
            naturalWidth: picture.width,
            naturalHeight: picture.height,
            pixels: picture.pixels,
          });
          queueMicrotask(() => this.onload());
        }

        removeAttribute(name) {
          this.removed.push(name);
        }
      },
    );
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pulseauth-test');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    await expect(decodeQrFromBlob(imageBlob())).resolves.toBe(uri);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(images).toHaveLength(1);
    expect(images[0].url).toBe('blob:pulseauth-test');
    expect(images[0].removed).toEqual(['src']);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:pulseauth-test');
    expect(workCanvases[0].width).toBe(0);
  });

  it('turns canvas failures into LOAD_FAILED and still cleans up', async () => {
    const bitmap = { width: 100, height: 100, close: vi.fn() }; // no pixels: drawImage throws
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const error = await decodeQrFromBlob(imageBlob()).catch((e) => e);
    expect(error).toBeInstanceOf(QrError);
    expect(error.code).toBe('LOAD_FAILED');
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(workCanvases[0].width).toBe(0);
  });

  it('tries every scale and both inversion modes before reporting NO_QR', async () => {
    const blank = new FakeCanvas(1500, 700);
    blank.context.fillStyle = '#ffffff';
    blank.context.fillRect(0, 0, 1500, 700);
    const bitmap = bitmapFrom(blank);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const error = await decodeQrFromBlob(imageBlob()).catch((e) => e);
    expect(error).toBeInstanceOf(QrError);
    expect(error.code).toBe('NO_QR');
    expect(error.message).toBe('No QR code found in this image.');
    // 1024 px, 2048 px (= original), 600 px, original (duplicate, skipped), then attemptBoth at
    // 1024 px and the original size.
    expect(workCanvases[0].reads).toEqual(['1024x478', '1500x700', '600x280', '1024x478', '1500x700']);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(workCanvases[0].width).toBe(0);
  });
});
