import { describe, expect, it } from 'vitest';
import {
  buildMigrationExport,
  EXPORT_MAX_ACCOUNTS_PER_CODE,
  EXPORT_MAX_URI_LENGTH,
  parseMigration,
} from '../src/lib/otpauth.js';

/** A TOTP account in the stored shape (only the fields the exporter reads). */
function account(overrides = {}) {
  return {
    id: 'a1',
    type: 'totp',
    issuer: 'Instagram',
    name: 'someone@example.com',
    secret: 'JBSWY3DPEHPK3PXP',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
    ...overrides,
  };
}

/** Twenty-byte (160-bit) Base32 secrets that differ per index. */
function secretFor(i) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let out = '';
  for (let k = 0; k < 32; k += 1) out += alphabet[(i * 7 + k * 13) % 32];
  return out;
}

/** Imports every link the way the Add dialog does and returns the drafts in order. */
function importAll(uris) {
  return uris.flatMap((uri) => parseMigration(uri).drafts);
}

describe('buildMigrationExport', () => {
  it('round-trips TOTP and HOTP accounts through the importer', () => {
    const accounts = [
      account(),
      account({ id: 'a2', issuer: 'GitHub', name: 'octo', secret: secretFor(1), algorithm: 'SHA256', digits: 8 }),
      account({ id: 'a3', type: 'hotp', issuer: 'Bank', name: 'card', secret: secretFor(2), counter: 42 }),
      account({ id: 'a4', issuer: '', name: 'Zoë 🔐 personal', secret: secretFor(3), algorithm: 'SHA512' }),
    ];
    const result = buildMigrationExport(accounts, { batchId: 12345 });
    expect(result.count).toBe(4);
    expect(result.skipped).toEqual([]);

    const drafts = importAll(result.uris);
    expect(drafts).toHaveLength(4);
    accounts.forEach((original, i) => {
      expect(drafts[i]).toMatchObject({
        type: original.type,
        issuer: original.issuer,
        name: original.name,
        secret: original.secret,
        algorithm: original.algorithm,
        digits: original.digits,
        period: 30,
        counter: original.type === 'hotp' ? original.counter : 0,
      });
    });
  });

  it('splits many accounts over several codes that share one batch id', () => {
    const accounts = Array.from({ length: 11 }, (_, i) =>
      account({ id: `id${i}`, issuer: `Service ${i}`, name: `user${i}@example.com`, secret: secretFor(i) }),
    );
    const result = buildMigrationExport(accounts, { batchId: 777 });
    expect(result.count).toBe(11);
    expect(result.uris.length).toBeGreaterThanOrEqual(Math.ceil(11 / EXPORT_MAX_ACCOUNTS_PER_CODE));

    const batches = result.uris.map((uri) => parseMigration(uri).batch);
    batches.forEach((batch, i) => {
      expect(batch).toEqual({ version: 1, size: result.uris.length, index: i, id: 777 });
    });
    for (const uri of result.uris) {
      expect(parseMigration(uri).drafts.length).toBeLessThanOrEqual(EXPORT_MAX_ACCOUNTS_PER_CODE);
      expect(uri.length).toBeLessThanOrEqual(EXPORT_MAX_URI_LENGTH);
    }
    // Every account arrives exactly once, in order.
    expect(importAll(result.uris).map((draft) => draft.secret)).toEqual(accounts.map((a) => a.secret));
  });

  it('respects a smaller length limit, but always keeps at least one account per code', () => {
    const accounts = [
      account({ id: 'x', secret: secretFor(5) }),
      account({ id: 'y', name: 'y'.repeat(200), secret: secretFor(6) }),
    ];
    const result = buildMigrationExport(accounts, { batchId: 9, maxLength: 120 });
    expect(result.uris).toHaveLength(2);
    expect(importAll(result.uris).map((draft) => draft.name)).toEqual([accounts[0].name, accounts[1].name]);
  });

  it('skips accounts the format cannot carry, with a reason, and exports the rest', () => {
    const accounts = [
      account({ id: 'ok' }),
      account({ id: 'seven', issuer: 'Seven', digits: 7, secret: secretFor(7) }),
      account({ id: 'sixty', issuer: 'Sixty', period: 60, secret: secretFor(8) }),
      account({ id: 'broken', issuer: 'Broken', secret: '1!' }),
    ];
    const result = buildMigrationExport(accounts, { batchId: 4 });
    expect(result.count).toBe(1);
    expect(result.skipped.map((row) => row.id)).toEqual(['seven', 'sixty', 'broken']);
    expect(result.skipped[0].reason).toMatch(/7-digit/);
    expect(result.skipped[1].reason).toMatch(/60-second/);
    expect(result.skipped[2].reason).toMatch(/damaged/);
    expect(importAll(result.uris).map((draft) => draft.issuer)).toEqual(['Instagram']);
  });

  it('a 60-second HOTP account is fine: HOTP has no period', () => {
    const result = buildMigrationExport([account({ type: 'hotp', period: 60, counter: 3 })], { batchId: 2 });
    expect(result.skipped).toEqual([]);
    expect(importAll(result.uris)[0]).toMatchObject({ type: 'hotp', counter: 3 });
  });

  it('returns no links for an empty vault', () => {
    expect(buildMigrationExport([])).toEqual({ uris: [], count: 0, skipped: [] });
    expect(buildMigrationExport(null)).toEqual({ uris: [], count: 0, skipped: [] });
  });

  it('writes standard, padded Base64, percent-encoded, as Google Authenticator does', () => {
    const [uri] = buildMigrationExport([account()], { batchId: 1 }).uris;
    expect(uri.startsWith('otpauth-migration://offline?data=')).toBe(true);
    const base64 = decodeURIComponent(uri.slice('otpauth-migration://offline?data='.length));
    expect(base64).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(base64.length % 4).toBe(0);
    expect(Buffer.from(base64, 'base64').toString('base64')).toBe(base64);
  });

  it('picks a random non-zero batch id when none is given, shared by every code', () => {
    const accounts = Array.from({ length: 6 }, (_, i) => account({ id: `r${i}`, secret: secretFor(i + 20) }));
    const result = buildMigrationExport(accounts);
    const ids = new Set(result.uris.map((uri) => parseMigration(uri).batch.id));
    expect(ids.size).toBe(1);
    const [id] = ids;
    expect(Number.isInteger(id) && id > 0).toBe(true);
  });
});
