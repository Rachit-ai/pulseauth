import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Base32Error, decodeBase32, encodeBase32 } from '../src/lib/base32.js';
import { clearKeyCache, codeAt } from '../src/lib/codes.js';
import {
  SUPPORTED_ALGORITHMS,
  TEST_VECTORS,
  counterBytes,
  hotp,
  hotpFromKey,
  importHmacKey,
  msRemaining,
  normalizeAlgorithm,
  secondsRemaining,
  selfTest,
  timeStep,
  totp,
  webCryptoHash,
} from '../src/lib/totp.js';

const ascii = (text) => new TextEncoder().encode(text);

// Spec §3.3, written out again here (not read from TEST_VECTORS) so a typo there cannot hide.
const SECRETS = {
  SHA1: '12345678901234567890',
  SHA256: '12345678901234567890123456789012',
  SHA512: '1234567890123456789012345678901234567890123456789012345678901234',
};
const RFC_SHA1_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const HOTP_EXPECTED = [
  '755224', '287082', '359152', '969429', '338314',
  '254676', '287922', '162583', '399871', '520489',
];
const HOTP_CASES = HOTP_EXPECTED.map((expected, counter) => ({ counter, expected }));
const TOTP_TABLE = [
  // Unix time,  SHA-1,      SHA-256,    SHA-512
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];
const TOTP_CASES = TOTP_TABLE.flatMap(([time, sha1, sha256, sha512]) => [
  { time, algorithm: 'SHA1', expected: sha1 },
  { time, algorithm: 'SHA256', expected: sha256 },
  { time, algorithm: 'SHA512', expected: sha512 },
]);

// The public demo secret of spec §4.5: the bytes of "Hello!" followed by DE AD BE EF.
const DEMO_SECRET = 'JBSWY3DPEHPK3PXP';
const DEMO_BYTES = Buffer.from('48656c6c6f21deadbeef', 'hex');
// The demo "GitHub" sample secret: the ASCII bytes of a–t.
const GITHUB_SAMPLE = 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U';

const NODE_HASH = { SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };

/** Independent oracle: node:crypto HMAC and a BigInt counter; it shares no code with src/lib. */
function oracleHotp(keyBytes, counter, algorithm = 'SHA1', digits = 6) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(NODE_HASH[algorithm], Buffer.from(keyBytes)).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** Oracle time step in integer arithmetic (BigInt division truncates, which floors here). */
const oracleStep = (timestampMs, period = 30) =>
  Number(BigInt(timestampMs) / 1000n / BigInt(period));

afterEach(() => {
  vi.restoreAllMocks();
  clearKeyCache();
});

describe('RFC 4226 Appendix D (HOTP, SHA-1, 6 digits)', () => {
  it.each(HOTP_CASES)('counter $counter → $expected (secret as bytes)', async ({ counter, expected }) => {
    expect(await hotp({ secret: ascii(SECRETS.SHA1), counter })).toBe(expected);
  });

  it.each(HOTP_CASES)('counter $counter → $expected (secret as Base32)', async ({ counter, expected }) => {
    expect(await hotp({ secret: RFC_SHA1_BASE32, counter, algorithm: 'SHA1', digits: 6 })).toBe(
      expected,
    );
  });

  it('agrees with the node:crypto oracle', () => {
    for (const { counter, expected } of HOTP_CASES) {
      expect(oracleHotp(ascii(SECRETS.SHA1), counter)).toBe(expected);
    }
  });
});

describe('RFC 6238 Appendix B (TOTP, 8 digits, 30-second period)', () => {
  it.each(TOTP_CASES)(
    '$algorithm at t = $time → $expected (secret as bytes)',
    async ({ time, algorithm, expected }) => {
      const secret = ascii(SECRETS[algorithm]);
      expect(await totp({ secret, timestamp: time * 1000, algorithm, digits: 8 })).toBe(expected);
    },
  );

  it.each(TOTP_CASES)(
    '$algorithm at t = $time → $expected (secret as Base32)',
    async ({ time, algorithm, expected }) => {
      const secret = encodeBase32(ascii(SECRETS[algorithm]));
      const code = await totp({ secret, timestamp: time * 1000, period: 30, algorithm, digits: 8 });
      expect(code).toBe(expected);
    },
  );

  it('agrees with the node:crypto oracle', () => {
    for (const { time, algorithm, expected } of TOTP_CASES) {
      const step = oracleStep(time * 1000);
      expect(oracleHotp(ascii(SECRETS[algorithm]), step, algorithm, 8)).toBe(expected);
    }
  });

  it('uses Date.now() when no timestamp is given', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(59000);
    expect(await totp({ secret: ascii(SECRETS.SHA1), digits: 8 })).toBe('94287082');
  });
});

describe('algorithms', () => {
  it.each([
    ['sha1', 'SHA1'],
    ['SHA1', 'SHA1'],
    ['SHA-1', 'SHA1'],
    ['Sha-1', 'SHA1'],
    ['sha256', 'SHA256'],
    ['SHA-256', 'SHA256'],
    ['Sha256', 'SHA256'],
    ['sha512', 'SHA512'],
    ['sha-512', 'SHA512'],
    ['Sha-512', 'SHA512'],
    [' SHA512 ', 'SHA512'],
  ])('normalizeAlgorithm(%j) → %s', (input, expected) => {
    expect(normalizeAlgorithm(input)).toBe(expected);
  });

  it('defaults a missing algorithm to SHA1', () => {
    expect(normalizeAlgorithm(undefined)).toBe('SHA1');
    expect(normalizeAlgorithm(null)).toBe('SHA1');
    expect(normalizeAlgorithm('')).toBe('SHA1');
  });

  it.each(['MD5', 'SHA-384', 'SHA3-256', 'SHA_256', 'SHA--1', 'SHA', 'SHA2', 'HMAC-SHA1', 42, {}])(
    'rejects %j',
    (value) => {
      expect(() => normalizeAlgorithm(value)).toThrow(/^Unsupported algorithm "/);
    },
  );

  it('quotes the rejected value, shortening absurdly long ones', () => {
    expect(() => normalizeAlgorithm('MD5')).toThrow('Unsupported algorithm "MD5"');
    let message = '';
    try {
      normalizeAlgorithm('X'.repeat(5000));
    } catch (error) {
      message = error.message;
    }
    expect(message.startsWith('Unsupported algorithm "XXXX')).toBe(true);
    expect(message.length).toBeLessThan(60);
  });

  it('maps every spelling to the WebCrypto name', () => {
    expect(webCryptoHash('sha1')).toBe('SHA-1');
    expect(webCryptoHash('SHA-1')).toBe('SHA-1');
    expect(webCryptoHash('sha256')).toBe('SHA-256');
    expect(webCryptoHash('SHA256')).toBe('SHA-256');
    expect(webCryptoHash('Sha-512')).toBe('SHA-512');
    expect(webCryptoHash(undefined)).toBe('SHA-1');
    expect(() => webCryptoHash('MD5')).toThrow('Unsupported algorithm "MD5"');
  });

  it('lists the otpauth spellings', () => {
    expect(SUPPORTED_ALGORITHMS).toEqual(['SHA1', 'SHA256', 'SHA512']);
    expect(Object.isFrozen(SUPPORTED_ALGORITHMS)).toBe(true);
  });

  it.each([
    ['sha1', 'SHA1'],
    ['SHA-1', 'SHA1'],
    ['sha256', 'SHA256'],
    ['Sha-512', 'SHA512'],
  ])('computes the RFC 6238 codes with the algorithm spelled %j', async (spelling, canonical) => {
    for (const { time, expected } of TOTP_CASES.filter((c) => c.algorithm === canonical)) {
      const secret = ascii(SECRETS[canonical]);
      const code = await totp({ secret, timestamp: time * 1000, algorithm: spelling, digits: 8 });
      expect(code).toBe(expected);
    }
  });
});

describe('counterBytes', () => {
  const bytesOf = (counter) => Array.from(new Uint8Array(counterBytes(counter)));

  it('returns an 8-byte ArrayBuffer', () => {
    const buffer = counterBytes(1);
    expect(buffer).toBeInstanceOf(ArrayBuffer);
    expect(buffer.byteLength).toBe(8);
  });

  it('writes big-endian with a high/low 32-bit split', () => {
    expect(bytesOf(0)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(bytesOf(1)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(bytesOf(2 ** 32 + 5)).toEqual([0, 0, 0, 1, 0, 0, 0, 5]);
    // RFC 6238 Appendix B lists T = 0x0000000027BC86AA for Unix time 20000000000.
    expect(bytesOf(Math.floor(20000000000 / 30))).toEqual([0, 0, 0, 0, 0x27, 0xbc, 0x86, 0xaa]);
    expect(bytesOf(Number.MAX_SAFE_INTEGER)).toEqual([0x00, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  });

  it('matches a BigInt big-endian encoding', () => {
    const counters = [0, 1, 255, 256, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 40 + 12345, Number.MAX_SAFE_INTEGER];
    for (const counter of counters) {
      const expected = Buffer.alloc(8);
      expected.writeBigUInt64BE(BigInt(counter));
      expect(bytesOf(counter)).toEqual(Array.from(expected));
    }
  });

  it.each([-1, 1.5, NaN, Infinity, 2 ** 53, '1', null, undefined])('rejects %s', (counter) => {
    expect(() => counterBytes(counter)).toThrow(RangeError);
  });
});

describe('digits', () => {
  const rfcKey = () => ascii(SECRETS.SHA1);

  it('supports 7 and 8 digits (RFC 4226 Appendix D truncated values)', async () => {
    expect(await hotp({ secret: rfcKey(), counter: 0, digits: 7 })).toBe('4755224');
    expect(await hotp({ secret: rfcKey(), counter: 0, digits: 8 })).toBe('84755224');
    expect(await hotp({ secret: rfcKey(), counter: 2, digits: 7 })).toBe('7359152');
    expect(await hotp({ secret: rfcKey(), counter: 7, digits: 8 })).toBe('82162583');
  });

  it('produces 7-digit TOTP codes that agree with the oracle', async () => {
    for (const timestamp of [59000, 1111111109000, 1700000000000]) {
      const code = await totp({ secret: DEMO_SECRET, timestamp, digits: 7 });
      expect(code).toHaveLength(7);
      expect(code).toBe(oracleHotp(DEMO_BYTES, oracleStep(timestamp), 'SHA1', 7));
    }
  });

  it.each([5, 9, 0, 6.5, '6', null])('rejects digits = %j', async (digits) => {
    await expect(hotp({ secret: rfcKey(), counter: 0, digits })).rejects.toThrow(RangeError);
    await expect(totp({ secret: rfcKey(), timestamp: 59000, digits })).rejects.toThrow(RangeError);
    const key = await importHmacKey(rfcKey(), 'SHA1');
    await expect(hotpFromKey(key, 0, digits)).rejects.toThrow(RangeError);
  });
});

describe('time helpers', () => {
  it('timeStep is floor(timestamp / 1000 / period)', () => {
    expect(timeStep(0)).toBe(0);
    expect(timeStep(29999)).toBe(0);
    expect(timeStep(30000)).toBe(1);
    expect(timeStep(59000)).toBe(1);
    expect(timeStep(59999)).toBe(1);
    expect(timeStep(60000)).toBe(2);
    expect(timeStep(59000, 60)).toBe(0);
    expect(timeStep(60000, 60)).toBe(1);
    expect(timeStep(1111111109000)).toBe(0x023523ec);
    expect(timeStep(20000000000 * 1000)).toBe(0x27bc86aa);
  });

  it('secondsRemaining counts down from the period to 1', () => {
    expect(secondsRemaining(59000, 30)).toBe(1);
    expect(secondsRemaining(59999)).toBe(1);
    expect(secondsRemaining(60000, 30)).toBe(30);
    expect(secondsRemaining(60999)).toBe(30);
    expect(secondsRemaining(61000)).toBe(29);
    expect(secondsRemaining(0)).toBe(30);
    expect(secondsRemaining(59000, 60)).toBe(1);
    expect(secondsRemaining(60000, 60)).toBe(60);
  });

  it('msRemaining is in (0, period × 1000]', () => {
    expect(msRemaining(59000)).toBe(1000);
    expect(msRemaining(59999)).toBe(1);
    expect(msRemaining(60000)).toBe(30000);
    expect(msRemaining(60001)).toBe(29999);
    expect(msRemaining(0, 60)).toBe(60000);
    expect(msRemaining(119999, 60)).toBe(1);
  });

  it('stays consistent with the time step across whole periods', () => {
    for (const period of [30, 60]) {
      for (let t = 0; t <= period * 3000; t += 250) {
        const ms = msRemaining(t, period);
        expect(secondsRemaining(t, period)).toBe(Math.ceil(ms / 1000));
        // The step changes exactly when a full period remains.
        const stepChanged = timeStep(t, period) !== timeStep(Math.max(0, t - 1), period);
        expect(stepChanged).toBe(t > 0 && ms === period * 1000);
      }
    }
  });

  it('rejects bad periods and timestamps', () => {
    for (const fn of [timeStep, secondsRemaining, msRemaining]) {
      expect(() => fn(0, 0)).toThrow(RangeError);
      expect(() => fn(0, -30)).toThrow(RangeError);
      expect(() => fn(0, 1.5)).toThrow(RangeError);
      expect(() => fn(0, '30')).toThrow(RangeError);
      expect(() => fn(-1)).toThrow(RangeError);
      expect(() => fn(NaN)).toThrow(RangeError);
      expect(() => fn(Infinity)).toThrow(RangeError);
    }
  });

  it('lets totp reject a bad period or timestamp', async () => {
    await expect(totp({ secret: DEMO_SECRET, timestamp: 0, period: 0 })).rejects.toThrow(RangeError);
    await expect(totp({ secret: DEMO_SECRET, timestamp: -1000 })).rejects.toThrow(RangeError);
  });

  it('supports 60-second periods', async () => {
    const timestamp = 1700000000000;
    const expected = oracleHotp(DEMO_BYTES, oracleStep(timestamp, 60));
    expect(await totp({ secret: DEMO_SECRET, timestamp, period: 60 })).toBe(expected);
  });
});

describe('independent oracle (node:crypto)', () => {
  it('decodes the public demo secrets to their known bytes', () => {
    expect(decodeBase32(DEMO_SECRET)).toEqual(new Uint8Array(DEMO_BYTES));
    expect(decodeBase32(GITHUB_SAMPLE)).toEqual(ascii('abcdefghijklmnopqrst'));
  });

  it.each([0, 59000, 1111111109000, 1700000000000, 1767225600000, 4102444800000])(
    'JBSWY3DPEHPK3PXP at %i ms matches',
    async (timestamp) => {
      const expected = oracleHotp(DEMO_BYTES, oracleStep(timestamp, 30));
      expect(await totp({ secret: DEMO_SECRET, timestamp })).toBe(expected);
      expect(await totp({ secret: 'jbsw y3dp ehpk 3pxp', timestamp })).toBe(expected);
    },
  );

  it(
    'matches for random secrets, every algorithm, 6–8 digits, 30/60 s periods and far-future steps',
    async () => {
      // 2^32 · 30 s puts T past 32 bits, exercising the high word of the counter.
      const timestamps = [
        0, 29999, 30000, 1111111109000, 1700000000123, 2 ** 32 * 30 * 1000, 2 ** 32 * 60 * 1000 + 59999,
      ];
      for (const algorithm of SUPPORTED_ALGORITHMS) {
        for (const length of [10, 20, 32, 64, 100]) {
          const secretBytes = crypto.getRandomValues(new Uint8Array(length));
          const secret = encodeBase32(secretBytes);
          for (const digits of [6, 7, 8]) {
            for (const period of [30, 60]) {
              for (const timestamp of timestamps) {
                const expected = oracleHotp(secretBytes, oracleStep(timestamp, period), algorithm, digits);
                const code = await totp({ secret, timestamp, period, algorithm, digits });
                expect(code).toBe(expected);
              }
            }
          }
        }
      }
    },
    30000,
  );

  it('matches HOTP for counters beyond 32 bits', async () => {
    const secretBytes = crypto.getRandomValues(new Uint8Array(20));
    const counters = [2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 5, 2 ** 45 + 7, Number.MAX_SAFE_INTEGER];
    for (const counter of counters) {
      expect(await hotp({ secret: secretBytes, counter })).toBe(oracleHotp(secretBytes, counter));
    }
  });
});

describe('importHmacKey and hotpFromKey', () => {
  it('imports a non-extractable, sign-only HMAC key', async () => {
    const key = await importHmacKey(RFC_SHA1_BASE32, 'sha256');
    expect(key.type).toBe('secret');
    expect(key.extractable).toBe(false);
    expect(key.usages).toEqual(['sign']);
    expect(key.algorithm.name).toBe('HMAC');
    expect(key.algorithm.hash.name).toBe('SHA-256');
    await expect(globalThis.crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('calls importKey as spec §3.2 says, then zero-fills the bytes it decoded', async () => {
    const spy = vi.spyOn(globalThis.crypto.subtle, 'importKey');
    const key = await importHmacKey(RFC_SHA1_BASE32, 'SHA1');
    expect(spy).toHaveBeenCalledTimes(1);
    const [format, keyData, algorithm, extractable, usages] = spy.mock.calls[0];
    expect(format).toBe('raw');
    expect(algorithm).toEqual({ name: 'HMAC', hash: 'SHA-1' });
    expect(extractable).toBe(false);
    expect(usages).toEqual(['sign']);
    expect(keyData).toBeInstanceOf(Uint8Array);
    expect(keyData).toHaveLength(20);
    expect(Array.from(keyData).every((byte) => byte === 0)).toBe(true);
    // Wiping our copy did not damage the imported key.
    expect(await hotpFromKey(key, 0)).toBe('755224');
  });

  it('leaves a caller-owned byte array untouched', async () => {
    const secret = ascii(SECRETS.SHA1);
    await importHmacKey(secret, 'SHA1');
    expect(secret).toEqual(ascii(SECRETS.SHA1));
  });

  it('rejects unusable secrets and algorithms', async () => {
    await expect(importHmacKey('ABC1DEFG', 'SHA1')).rejects.toBeInstanceOf(Base32Error);
    await expect(importHmacKey('', 'SHA1')).rejects.toThrow('Secret is empty.');
    await expect(importHmacKey(new Uint8Array(0), 'SHA1')).rejects.toThrow(RangeError);
    await expect(importHmacKey(12345, 'SHA1')).rejects.toThrow(TypeError);
    await expect(importHmacKey([1, 2, 3], 'SHA1')).rejects.toThrow(TypeError);
    await expect(importHmacKey(DEMO_SECRET, 'MD5')).rejects.toThrow('Unsupported algorithm "MD5"');
  });

  it('reuses one key for many counters', async () => {
    const key = await importHmacKey(ascii(SECRETS.SHA1));
    const codes = await Promise.all(HOTP_CASES.map(({ counter }) => hotpFromKey(key, counter)));
    expect(codes).toEqual(HOTP_EXPECTED);
  });

  it('hotp validates the counter before touching the secret', async () => {
    const spy = vi.spyOn(globalThis.crypto.subtle, 'importKey');
    for (const counter of [-1, 1.5, 2 ** 53, undefined, '0']) {
      await expect(hotp({ secret: DEMO_SECRET, counter })).rejects.toThrow(RangeError);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('hotp and totp reject a call without a secret', async () => {
    await expect(hotp()).rejects.toThrow(RangeError);
    await expect(totp()).rejects.toThrow(TypeError);
  });
});

describe('selfTest', () => {
  it('runs all 28 vectors and every one passes', async () => {
    const results = await selfTest();
    expect(results).toHaveLength(28);
    expect(results.filter((result) => result.pass)).toHaveLength(28);
    expect(new Set(results.map((result) => result.id)).size).toBe(28);
    for (const result of results) {
      expect(result.actual).toBe(result.expected);
      expect(result.label).toEqual(expect.any(String));
    }
    expect(results.map((result) => result.expected)).toEqual([
      ...HOTP_EXPECTED,
      ...TOTP_CASES.map((c) => c.expected),
    ]);
  });

  it('holds exactly the spec vectors', () => {
    expect(TEST_VECTORS.secrets).toEqual(SECRETS);
    expect(TEST_VECTORS.hotp).toEqual(HOTP_CASES);
    expect(TEST_VECTORS.totp).toEqual(TOTP_CASES);
    expect(TEST_VECTORS.base32Secrets.SHA1).toBe(RFC_SHA1_BASE32);
    for (const algorithm of SUPPORTED_ALGORITHMS) {
      expect(TEST_VECTORS.base32Secrets[algorithm]).toBe(encodeBase32(ascii(SECRETS[algorithm])));
    }
    expect(Object.isFrozen(TEST_VECTORS.totp)).toBe(true);
    expect(Object.isFrozen(TEST_VECTORS.totp[0])).toBe(true);
  });

  it('reports a failing primitive per vector instead of throwing', async () => {
    vi.spyOn(globalThis.crypto.subtle, 'sign').mockRejectedValue(new Error('simulated failure'));
    const results = await selfTest();
    expect(results).toHaveLength(28);
    for (const result of results) {
      expect(result.pass).toBe(false);
      expect(result.actual).toBe('error');
    }
  });

  it('survives an importKey that throws synchronously', async () => {
    vi.spyOn(globalThis.crypto.subtle, 'importKey').mockImplementation(() => {
      throw new Error('crypto.subtle unavailable');
    });
    const results = await selfTest();
    expect(results).toHaveLength(28);
    expect(results.every((result) => !result.pass && result.actual === 'error')).toBe(true);
  });
});

describe('codeAt (per-account key cache)', () => {
  const ACCOUNT = Object.freeze({
    id: 'acct-1',
    type: 'totp',
    issuer: 'Demo Verify',
    name: 'demo@pulseauth.local',
    secret: DEMO_SECRET,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
    pinned: false,
    createdAt: 1000,
    updatedAt: 1000,
  });
  let importSpy;

  beforeEach(() => {
    clearKeyCache();
    importSpy = vi.spyOn(globalThis.crypto.subtle, 'importKey');
  });

  it('returns the same codes as totp() for the current and the next step', async () => {
    const timestamp = 1700000000000;
    const step = timeStep(timestamp, ACCOUNT.period);
    expect(await codeAt(ACCOUNT, step)).toBe(await totp({ secret: DEMO_SECRET, timestamp }));
    expect(await codeAt(ACCOUNT, step + 1)).toBe(
      await totp({ secret: DEMO_SECRET, timestamp: timestamp + 30000 }),
    );
  });

  it('imports one key per account and reuses it', async () => {
    expect(await codeAt(ACCOUNT, 1)).toBe(oracleHotp(DEMO_BYTES, 1));
    expect(await codeAt(ACCOUNT, 2)).toBe(oracleHotp(DEMO_BYTES, 2));
    // A new object for the same account version (as React state produces) still hits the cache.
    expect(await codeAt({ ...ACCOUNT }, 3)).toBe(oracleHotp(DEMO_BYTES, 3));
    expect(importSpy).toHaveBeenCalledTimes(1);
  });

  it('shares one import between concurrent first calls', async () => {
    const codes = await Promise.all([codeAt(ACCOUNT, 7), codeAt(ACCOUNT, 7), codeAt(ACCOUNT, 8)]);
    expect(codes).toEqual([
      oracleHotp(DEMO_BYTES, 7),
      oracleHotp(DEMO_BYTES, 7),
      oracleHotp(DEMO_BYTES, 8),
    ]);
    expect(importSpy).toHaveBeenCalledTimes(1);
  });

  it('re-imports after updatedAt changes and keeps only one entry per account', async () => {
    await codeAt(ACCOUNT, 1);
    const edited = { ...ACCOUNT, secret: GITHUB_SAMPLE, updatedAt: 2000 };
    expect(await codeAt(edited, 1)).toBe(oracleHotp(ascii('abcdefghijklmnopqrst'), 1));
    await codeAt(edited, 2);
    expect(importSpy).toHaveBeenCalledTimes(2);
    // The stale entry for the old version was evicted, so asking for it again imports again.
    await codeAt(ACCOUNT, 1);
    expect(importSpy).toHaveBeenCalledTimes(3);
  });

  it('re-imports when the algorithm changes', async () => {
    await codeAt(ACCOUNT, 1);
    expect(await codeAt({ ...ACCOUNT, algorithm: 'SHA256' }, 1)).toBe(
      oracleHotp(DEMO_BYTES, 1, 'SHA256'),
    );
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it('re-imports after clearKeyCache()', async () => {
    await codeAt(ACCOUNT, 1);
    clearKeyCache();
    expect(await codeAt(ACCOUNT, 1)).toBe(oracleHotp(DEMO_BYTES, 1));
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it('re-imports if a secret changes without an updatedAt bump (safety net)', async () => {
    await codeAt(ACCOUNT, 1);
    expect(await codeAt({ ...ACCOUNT, secret: RFC_SHA1_BASE32 }, 0)).toBe('755224');
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps separate keys for separate accounts, including HOTP', async () => {
    const rfc = { ...ACCOUNT, id: 'acct-2', type: 'hotp', secret: RFC_SHA1_BASE32 };
    expect(await codeAt(rfc, 0)).toBe('755224');
    expect(await codeAt(ACCOUNT, 0)).toBe(oracleHotp(DEMO_BYTES, 0));
    expect(await codeAt(rfc, 1)).toBe('287082');
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it('uses the account digits and validates the counter', async () => {
    expect(await codeAt({ ...ACCOUNT, digits: 8 }, 5)).toBe(oracleHotp(DEMO_BYTES, 5, 'SHA1', 8));
    await expect(codeAt({ ...ACCOUNT, digits: 9 }, 5)).rejects.toThrow(RangeError);
    await expect(codeAt(ACCOUNT, -1)).rejects.toThrow(RangeError);
  });

  it('retries after a failed import', async () => {
    importSpy.mockRejectedValueOnce(new Error('simulated import failure'));
    await expect(codeAt(ACCOUNT, 1)).rejects.toThrow('simulated import failure');
    expect(await codeAt(ACCOUNT, 1)).toBe(oracleHotp(DEMO_BYTES, 1));
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects a broken secret every time without caching it', async () => {
    const broken = { ...ACCOUNT, id: 'acct-broken', secret: 'ABC1DEFG' };
    await expect(codeAt(broken, 1)).rejects.toBeInstanceOf(Base32Error);
    await expect(codeAt(broken, 1)).rejects.toBeInstanceOf(Base32Error);
    expect(importSpy).not.toHaveBeenCalled(); // decoding failed before any import
  });

  it('never caches drafts without an id', async () => {
    const draft = { ...ACCOUNT, id: undefined, updatedAt: undefined };
    expect(await codeAt(draft, 0)).toBe(oracleHotp(DEMO_BYTES, 0));
    expect(await codeAt({ ...draft, secret: RFC_SHA1_BASE32 }, 0)).toBe('755224');
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects a missing account', async () => {
    await expect(codeAt(null, 0)).rejects.toThrow(TypeError);
  });
});
