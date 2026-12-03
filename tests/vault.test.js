/**
 * Vault, passphrase-strength and account-helper tests (spec §4, §11; contract §3).
 *
 * PBKDF2 at 600,000 iterations costs roughly 0.3–1 s per derivation in Node, so every test that
 * derives a key gets a 60 s timeout, and most vault tests start from one shared envelope created
 * once in beforeAll (restored before each test) instead of creating a new vault every time.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_ITERATIONS,
  GENERIC_UNLOCK_ERROR,
  MAX_BACKUP_BYTES,
  MAX_ITERATIONS,
  MIN_ITERATIONS,
  VAULT_KEY,
  VaultError,
  backupFilename,
  changePassphrase,
  createVault,
  emptyPayload,
  exportBackup,
  hasVault,
  importBackup,
  inspectVault,
  isUnlocked,
  lock,
  normalizePayload,
  onExternalChange,
  parseBackup,
  save,
  setStorage,
  storageAvailable,
  unlock,
  verifyPassphrase,
  wipe,
} from '../src/lib/vault.js';
import { MIN_PASSPHRASE_LENGTH, scorePassphrase } from '../src/lib/strength.js';
import {
  ACCOUNT_DEFAULTS,
  accountLabel,
  createAccount,
  findDuplicates,
  isNonDefault,
  makeDemoAccounts,
  matchesQuery,
  mergeAccounts,
  sanitizeAccount,
  sortAccounts,
  validateDraft,
} from '../src/lib/accounts.js';
import { parseOtpauth } from '../src/lib/otpauth.js';

const SLOW = 60_000;
const PASS = 'correct horse battery staple';
const OTHER_PASS = 'tangerine lighthouse velvet 42';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** In-memory Storage with a switch that makes setItem throw (QuotaExceededError by default). */
class MemoryStorage {
  constructor() {
    /** @type {Map<string, string>} */
    this.items = new Map();
    this.failWrites = false;
    this.failName = 'QuotaExceededError';
    this.writeCount = 0;
  }

  get length() {
    return this.items.size;
  }

  key(index) {
    return Array.from(this.items.keys())[index] ?? null;
  }

  getItem(key) {
    const k = String(key);
    return this.items.has(k) ? this.items.get(k) : null;
  }

  setItem(key, value) {
    if (this.failWrites) {
      const error = new Error('Simulated storage failure.');
      error.name = this.failName;
      throw error;
    }
    this.writeCount += 1;
    this.items.set(String(key), String(value));
  }

  removeItem(key) {
    this.items.delete(String(key));
  }

  clear() {
    this.items.clear();
  }
}

/** Expects `action` (a promise, or a function that throws or rejects) to fail with VaultError `code`. */
async function expectVaultError(action, code) {
  let caught = null;
  try {
    await (typeof action === 'function' ? action() : action);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(VaultError);
  expect(caught.code).toBe(code);
  expect(typeof caught.message).toBe('string');
  expect(caught.message.length).toBeGreaterThan(0);
  return caught;
}

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const unb64 = (text) => new Uint8Array(Buffer.from(text, 'base64'));
const storedText = (storage) => storage.getItem(VAULT_KEY);
const envelopeOf = (storage) => JSON.parse(storedText(storage));

/** Flips the lowest bit of byte `index` of a Base64 field in the stored envelope. */
function tamper(storage, field, index) {
  const envelope = envelopeOf(storage);
  const bytes = unb64(envelope[field]);
  bytes[index] ^= 0x01;
  envelope[field] = b64(bytes);
  storage.items.set(VAULT_KEY, JSON.stringify(envelope));
}

function samplePayload(now = 1_700_000_000_000) {
  const github = createAccount(
    {
      type: 'totp',
      issuer: 'GitHub',
      name: 'octocat@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
    },
    now,
  );
  const bank = createAccount(
    {
      type: 'hotp',
      issuer: 'Zürich Bank',
      name: 'alice',
      secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      algorithm: 'SHA256',
      digits: 8,
      period: 30,
      counter: 7,
    },
    now,
  );
  return {
    schema: 1,
    accounts: [github, { ...bank, pinned: true }],
    meta: { createdAt: now, lastBackupAt: null, updatedAt: now },
  };
}

/** Builds a version-1 envelope independently of vault.js (also proves format compatibility). */
async function craftEnvelope(passphrase, payload, iterations) {
  const { subtle } = globalThis.crypto;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const material = await subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
  return JSON.stringify({
    app: 'PulseAuth',
    version: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations },
    salt: b64(salt),
    iv: b64(iv),
    ciphertext: b64(ciphertext),
  });
}

const PLAINTEXT_NEEDLES = [
  'GitHub',
  'octocat',
  'JBSWY3DPEHPK3PXP',
  'Zürich',
  'alice',
  'GEZDGNBVGY3TQOJQ',
  'issuer',
  'secret',
  'accounts',
];

/**
 * Plaintext would appear verbatim, so the match is case-sensitive: that also keeps the odds of a
 * short needle turning up by chance inside random Base64 negligible.
 */
function expectNoPlaintext(text) {
  for (const needle of PLAINTEXT_NEEDLES) {
    expect(text).not.toContain(needle);
  }
}

// -------------------------------------------------------------------------------------------------
// Vault
// -------------------------------------------------------------------------------------------------

describe('vault', () => {
  const storage = new MemoryStorage();
  /** Normalized payload returned by createVault for the shared vault. */
  let created;
  /** Envelope string right after the shared vault was created. */
  let snapshot;

  /** Puts the shared envelope back in storage, locked, with writes working again. */
  function restore() {
    setStorage(storage); // also locks and forgets any cached envelope
    storage.failWrites = false;
    storage.failName = 'QuotaExceededError';
    storage.items.clear();
    storage.items.set(VAULT_KEY, snapshot);
  }

  beforeAll(async () => {
    setStorage(storage);
    created = await createVault(PASS, samplePayload());
    snapshot = storedText(storage);
    lock();
  }, SLOW);

  it(
    'createVault writes one spec-shaped envelope with ONE setItem and stays unlocked',
    async () => {
      const local = new MemoryStorage();
      setStorage(local);
      expect(hasVault()).toBe(false);
      expect(inspectVault()).toEqual({ state: 'none' });

      const payload = samplePayload();
      const result = await createVault(PASS, payload);
      expect(result).toEqual(payload);
      expect(isUnlocked()).toBe(true);
      expect(hasVault()).toBe(true);
      expect(local.writeCount).toBe(1);

      const envelope = envelopeOf(local);
      expect(Object.keys(envelope).sort()).toEqual(['app', 'ciphertext', 'iv', 'kdf', 'salt', 'version']);
      expect(envelope.app).toBe('PulseAuth');
      expect(envelope.version).toBe(1);
      expect(envelope.kdf).toEqual({ name: 'PBKDF2', hash: 'SHA-256', iterations: DEFAULT_ITERATIONS });
      expect(unb64(envelope.salt)).toHaveLength(16);
      expect(unb64(envelope.iv)).toHaveLength(12);
      expect(unb64(envelope.ciphertext).length).toBeGreaterThan(16);
      expect(inspectVault()).toEqual({ state: 'ok', iterations: DEFAULT_ITERATIONS });

      // The probe key is removed again: storage holds only VAULT_KEY.
      expect(storageAvailable()).toBe(true);
      expect(local.length).toBe(1);
      expect(local.key(0)).toBe(VAULT_KEY);
    },
    SLOW,
  );

  it('the stored envelope never contains an issuer, account name or secret in plaintext', () => {
    expectNoPlaintext(snapshot);
  });

  it(
    'lock + unlock round-trips an identical payload and changes nothing in storage',
    async () => {
      restore();
      const writes = storage.writeCount;
      expect(isUnlocked()).toBe(false);
      const payload = await unlock(PASS);
      expect(payload).toEqual(created);
      expect(isUnlocked()).toBe(true);
      expect(storedText(storage)).toBe(snapshot);
      expect(storage.writeCount).toBe(writes); // unlocking at DEFAULT_ITERATIONS writes nothing
      lock();
      expect(isUnlocked()).toBe(false);
    },
    SLOW,
  );

  it(
    'every save uses a fresh IV and ciphertext with the same salt; queued saves land in order',
    async () => {
      restore();
      await unlock(PASS);
      const original = envelopeOf(storage);

      await save(created);
      const first = envelopeOf(storage);
      await save(created);
      const second = envelopeOf(storage);

      expect(first.salt).toBe(original.salt);
      expect(second.salt).toBe(original.salt);
      expect(first.kdf).toEqual(original.kdf);
      expect(second.kdf).toEqual(original.kdf);
      expect(new Set([original.iv, first.iv, second.iv]).size).toBe(3);
      expect(new Set([original.ciphertext, first.ciphertext, second.ciphertext]).size).toBe(3);
      expectNoPlaintext(storedText(storage));

      // Two saves fired without awaiting are serialised: the last one wins.
      const older = { ...created, meta: { ...created.meta, updatedAt: created.meta.updatedAt + 1 } };
      const newer = { ...created, accounts: [created.accounts[1]], meta: { ...created.meta, updatedAt: created.meta.updatedAt + 2 } };
      await Promise.all([save(older), save(newer)]);
      expect(storage.length).toBe(1);
      expect(storage.key(0)).toBe(VAULT_KEY);

      lock();
      expect(await unlock(PASS)).toEqual(newer);
    },
    SLOW,
  );

  it(
    'a wrong passphrase fails with BAD_PASSPHRASE and exactly GENERIC_UNLOCK_ERROR',
    async () => {
      restore();
      const error = await expectVaultError(unlock('not the right passphrase'), 'BAD_PASSPHRASE');
      expect(error.message).toBe(GENERIC_UNLOCK_ERROR);
      const empty = await expectVaultError(unlock(''), 'BAD_PASSPHRASE');
      expect(empty.message).toBe(GENERIC_UNLOCK_ERROR);
      expect(isUnlocked()).toBe(false);
      expect(storedText(storage)).toBe(snapshot);
    },
    SLOW,
  );

  it(
    'a flipped ciphertext byte or IV byte gives the same generic error and deletes nothing',
    async () => {
      restore();
      tamper(storage, 'ciphertext', 5);
      const tamperedCiphertext = storedText(storage);
      const first = await expectVaultError(unlock(PASS), 'BAD_PASSPHRASE');
      expect(first.message).toBe(GENERIC_UNLOCK_ERROR);
      expect(storedText(storage)).toBe(tamperedCiphertext);

      restore();
      tamper(storage, 'iv', 0);
      const tamperedIv = storedText(storage);
      const second = await expectVaultError(unlock(PASS), 'BAD_PASSPHRASE');
      expect(second.message).toBe(GENERIC_UNLOCK_ERROR);
      expect(storedText(storage)).toBe(tamperedIv);
      expect(isUnlocked()).toBe(false);
    },
    SLOW,
  );

  it('an envelope from a newer version is refused with UNSUPPORTED_VERSION', async () => {
    restore();
    const envelope = envelopeOf(storage);
    envelope.version = 2;
    const text = JSON.stringify(envelope);
    storage.items.set(VAULT_KEY, text);

    const message =
      "This vault was created by a newer version of PulseAuth (version 2) and can't be opened here.";
    const error = await expectVaultError(unlock(PASS), 'UNSUPPORTED_VERSION');
    expect(error.message).toBe(message);
    expect(inspectVault()).toEqual({ state: 'unsupported', message });
    expect(storedText(storage)).toBe(text);

    // Its backup keeps every field the newer version wrote.
    const when = new Date(2026, 5, 30, 23, 59);
    const kept = exportBackup(when);
    expect(kept.damaged).toBe(true);
    expect(kept.filename).toBe('pulseauth-backup-2026-06-30-2359.json');
    expect(JSON.parse(kept.json)).toEqual({ ...envelope, exportedAt: when.toISOString() });
  });

  it('a structurally corrupt envelope is reported as damaged and never deleted', async () => {
    restore();
    const broken = snapshot.slice(0, -12);
    storage.items.set(VAULT_KEY, broken);
    const inspected = inspectVault();
    expect(inspected.state).toBe('damaged');
    expect(inspected.message).toMatch(/JSON/);
    await expectVaultError(unlock(PASS), 'CORRUPT');
    // A (safety) backup of damaged data keeps it verbatim instead of failing or "repairing" it.
    expect(exportBackup(new Date(2026, 0, 5, 7, 3))).toEqual({
      filename: 'pulseauth-backup-2026-01-05-0703.json',
      json: broken,
      damaged: true,
    });
    await expectVaultError(createVault(OTHER_PASS, emptyPayload()), 'EXISTS');
    expect(storedText(storage)).toBe(broken);
    expect(hasVault()).toBe(true);

    const badSalt = { ...JSON.parse(snapshot), salt: b64(new Uint8Array(15)) };
    storage.items.set(VAULT_KEY, JSON.stringify(badSalt));
    expect(inspectVault().state).toBe('damaged');
    const error = await expectVaultError(unlock(PASS), 'CORRUPT');
    expect(error.message).toMatch(/salt/);
    expect(storedText(storage)).toBe(JSON.stringify(badSalt));
  });

  it('save() while locked rejects with LOCKED and writes nothing', async () => {
    restore();
    await expectVaultError(save(created), 'LOCKED');
    expect(storedText(storage)).toBe(snapshot);
  });

  it(
    'a failing setItem makes save() reject with STORAGE and leaves the stored envelope unchanged',
    async () => {
      restore();
      await unlock(PASS);

      storage.failWrites = true;
      const full = await expectVaultError(save(created), 'STORAGE');
      expect(full.message).toMatch(/full/i);
      expect(storedText(storage)).toBe(snapshot);
      expect(storageAvailable()).toBe(false);

      storage.failName = 'SecurityError';
      const blocked = await expectVaultError(save(created), 'STORAGE');
      expect(blocked.message).toMatch(/unavailable or disabled/i);
      expect(storedText(storage)).toBe(snapshot);

      // Once storage works again the same unlocked session can save.
      storage.failWrites = false;
      await save(created);
      expect(storedText(storage)).not.toBe(snapshot);
      expect(envelopeOf(storage).salt).toBe(JSON.parse(snapshot).salt);
    },
    SLOW,
  );

  it(
    'createVault refuses to replace an existing vault unless overwrite is set',
    async () => {
      restore();
      const error = await expectVaultError(createVault(OTHER_PASS, emptyPayload()), 'EXISTS');
      expect(error.message).toMatch(/already exists/);
      expect(storedText(storage)).toBe(snapshot);
      expect(isUnlocked()).toBe(false);

      const replaced = await createVault(OTHER_PASS, emptyPayload(5), { overwrite: true });
      expect(replaced).toEqual(emptyPayload(5));
      expect(isUnlocked()).toBe(true);
      expect(envelopeOf(storage).salt).not.toBe(JSON.parse(snapshot).salt);
      expect(await verifyPassphrase(PASS)).toBe(false);
      expect(await verifyPassphrase(OTHER_PASS)).toBe(true);
    },
    SLOW,
  );

  it(
    'changePassphrase rotates salt AND iv; the old passphrase fails, the new one works',
    async () => {
      restore();
      await expectVaultError(changePassphrase(PASS, OTHER_PASS, created), 'LOCKED');
      await unlock(PASS);

      await expectVaultError(changePassphrase('wrong current passphrase', OTHER_PASS, created), 'BAD_PASSPHRASE');
      expect(storedText(storage)).toBe(snapshot);

      const before = envelopeOf(storage);
      const result = await changePassphrase(PASS, OTHER_PASS, created);
      expect(result).toEqual(created);
      const after = envelopeOf(storage);
      expect(after.salt).not.toBe(before.salt);
      expect(after.iv).not.toBe(before.iv);
      expect(after.ciphertext).not.toBe(before.ciphertext);
      expect(after.kdf.iterations).toBe(DEFAULT_ITERATIONS);
      expect(isUnlocked()).toBe(true);
      expectNoPlaintext(storedText(storage));

      lock();
      const old = await expectVaultError(unlock(PASS), 'BAD_PASSPHRASE');
      expect(old.message).toBe(GENERIC_UNLOCK_ERROR);
      expect(await unlock(OTHER_PASS)).toEqual(created);
    },
    SLOW,
  );

  it(
    'a save queued behind a passphrase change is encrypted with the new key',
    async () => {
      restore();
      await unlock(PASS);
      const edited = { ...created, meta: { ...created.meta, lastBackupAt: 1_700_000_100_000 } };
      const changing = changePassphrase(PASS, OTHER_PASS, created);
      const saving = save(edited); // captured the old key when called
      await changing;
      await saving;

      lock();
      expect(await unlock(OTHER_PASS)).toEqual(edited);
    },
    SLOW,
  );

  it(
    'unlock silently upgrades a 100,000-iteration envelope to DEFAULT_ITERATIONS with a new salt',
    async () => {
      const local = new MemoryStorage();
      setStorage(local);
      const legacy = await craftEnvelope(PASS, created, MIN_ITERATIONS);
      local.items.set(VAULT_KEY, legacy);
      expect(inspectVault()).toEqual({ state: 'ok', iterations: MIN_ITERATIONS });

      expect(await unlock(PASS)).toEqual(created);
      const upgraded = envelopeOf(local);
      expect(upgraded.kdf.iterations).toBe(DEFAULT_ITERATIONS);
      expect(upgraded.salt).not.toBe(JSON.parse(legacy).salt);
      expect(upgraded.iv).not.toBe(JSON.parse(legacy).iv);
      expect(local.writeCount).toBe(1);

      // The session continues with the upgraded key.
      await save(created);
      expect(envelopeOf(local).salt).toBe(upgraded.salt);
      lock();
      expect(await unlock(PASS)).toEqual(created);
    },
    SLOW,
  );

  it(
    'a failed iteration upgrade keeps the old key and envelope and still unlocks',
    async () => {
      const local = new MemoryStorage();
      setStorage(local);
      const legacy = await craftEnvelope(PASS, created, MIN_ITERATIONS);
      local.items.set(VAULT_KEY, legacy);
      local.failWrites = true;

      expect(await unlock(PASS)).toEqual(created);
      expect(isUnlocked()).toBe(true);
      expect(storedText(local)).toBe(legacy);

      local.failWrites = false;
      await save(created);
      expect(envelopeOf(local).kdf.iterations).toBe(MIN_ITERATIONS);
      expect(envelopeOf(local).salt).toBe(JSON.parse(legacy).salt);
    },
    SLOW,
  );

  it(
    'NFKC: a decomposed e-acute unlocks a vault created with the precomposed one',
    async () => {
      const precomposed = `caf${String.fromCharCode(0x00e9)} au lait sans sucre`;
      const decomposed = `cafe${String.fromCharCode(0x0301)} au lait sans sucre`;
      expect(decomposed).not.toBe(precomposed);
      expect(decomposed.normalize('NFKC')).toBe(precomposed);

      setStorage(new MemoryStorage());
      await createVault(precomposed, created);
      lock();
      expect(await unlock(decomposed)).toEqual(created);
    },
    SLOW,
  );

  it(
    'a stored iteration count above the default is never lowered (unlock or passphrase change)',
    async () => {
      const local = new MemoryStorage();
      setStorage(local);
      const higher = DEFAULT_ITERATIONS + 100000;
      local.items.set(VAULT_KEY, await craftEnvelope(PASS, created, higher));

      expect(await unlock(PASS)).toEqual(created);
      expect(local.writeCount).toBe(0); // the silent upgrade only ever raises the count
      await changePassphrase(PASS, OTHER_PASS, created);
      expect(envelopeOf(local).kdf.iterations).toBe(higher);
      expect(await verifyPassphrase(OTHER_PASS)).toBe(true);
      expect(await verifyPassphrase(PASS)).toBe(false);
    },
    SLOW,
  );

  it(
    'blocked storage: probes report false; reading, creating and erasing fail with STORAGE',
    async () => {
      const blocked = () => {
        const error = new Error('Simulated blocked storage.');
        error.name = 'SecurityError';
        throw error;
      };
      setStorage({ getItem: blocked, setItem: blocked, removeItem: blocked, clear: blocked, key: () => null, length: 0 });

      expect(storageAvailable()).toBe(false);
      expect(hasVault()).toBe(false);
      expect(inspectVault()).toEqual({ state: 'none' });
      const read = await expectVaultError(unlock(PASS), 'STORAGE');
      expect(read.message).toMatch(/could not be read/);
      await expectVaultError(() => exportBackup(), 'STORAGE');
      expect(await verifyPassphrase(PASS)).toBe(false);

      const write = await expectVaultError(createVault(PASS, emptyPayload()), 'STORAGE');
      expect(write.message).toMatch(/unavailable or disabled/);
      expect(isUnlocked()).toBe(false); // the key is kept only once the envelope is stored

      const erase = await expectVaultError(() => wipe(), 'STORAGE');
      expect(erase.message).toMatch(/could not be erased/);
      expect(isUnlocked()).toBe(false);
    },
    SLOW,
  );

  it(
    'exportBackup → parseBackup → importBackup round-trips without touching storage',
    async () => {
      restore(); // locked: exporting must work without the key
      const when = new Date(2026, 0, 5, 7, 3);
      const { filename, json, damaged } = exportBackup(when);
      expect(damaged).toBe(false);
      expect(filename).toBe('pulseauth-backup-2026-01-05-0703.json');
      expect(filename).toMatch(/^pulseauth-backup-\d{4}-\d{2}-\d{2}-\d{4}\.json$/);
      expect(backupFilename(when, 'pulseauth-safety-backup')).toBe('pulseauth-safety-backup-2026-01-05-0703.json');

      const file = JSON.parse(json);
      expect(file.exportedAt).toBe(when.toISOString());
      const { exportedAt, ...rest } = file;
      expect(typeof exportedAt).toBe('string');
      expect(rest).toEqual(JSON.parse(snapshot));
      expectNoPlaintext(json);

      const envelope = parseBackup(json, json.length);
      expect(envelope).toEqual(JSON.parse(snapshot));
      expect('exportedAt' in envelope).toBe(false);

      const writes = storage.writeCount;
      expect(await importBackup(envelope, PASS)).toEqual(created);
      const wrong = await expectVaultError(importBackup(envelope, 'definitely not it'), 'BAD_PASSPHRASE');
      expect(wrong.message).toBe(GENERIC_UNLOCK_ERROR);
      expect(storedText(storage)).toBe(snapshot);
      expect(storage.writeCount).toBe(writes);
      expect(isUnlocked()).toBe(false);

      setStorage(new MemoryStorage());
      await expectVaultError(() => exportBackup(when), 'NO_VAULT');
    },
    SLOW,
  );

  it('parseBackup rejects oversized, malformed and out-of-bounds files before any crypto', async () => {
    const valid = JSON.parse(snapshot);
    const text = (obj) => JSON.stringify(obj);
    const cases = [
      ['byteLength over 5 MB', () => parseBackup(text(valid), MAX_BACKUP_BYTES + 1), 'INVALID_BACKUP', /5 MB/],
      ['text over 5 MB', () => parseBackup(' '.repeat(MAX_BACKUP_BYTES + 1)), 'INVALID_BACKUP', /5 MB/],
      ['invalid JSON', () => parseBackup('{"app": "PulseAuth",'), 'INVALID_BACKUP', /not valid JSON/],
      ['not an object', () => parseBackup('[1, 2, 3]'), 'INVALID_BACKUP', /contains JSON, but not a PulseAuth backup/],
      ['wrong app', () => parseBackup(text({ ...valid, app: 'OtherAuth' })), 'INVALID_BACKUP', /not a PulseAuth backup: it does not say/],
      ['missing app', () => parseBackup(text({ ...valid, app: undefined })), 'INVALID_BACKUP', /not a PulseAuth backup: it does not say/],
      ['version 2', () => parseBackup(text({ ...valid, version: 2 })), 'UNSUPPORTED_VERSION', /newer version of PulseAuth \(version 2\)/],
      ['version 0', () => parseBackup(text({ ...valid, version: 0 })), 'INVALID_BACKUP', /unknown format version/],
      ['version "1"', () => parseBackup(text({ ...valid, version: '1' })), 'INVALID_BACKUP', /unknown format version/],
      ['kdf name', () => parseBackup(text({ ...valid, kdf: { ...valid.kdf, name: 'scrypt' } })), 'INVALID_BACKUP', /PBKDF2/],
      ['kdf hash', () => parseBackup(text({ ...valid, kdf: { ...valid.kdf, hash: 'SHA-1' } })), 'INVALID_BACKUP', /PBKDF2/],
      ['iterations 99999', () => parseBackup(text({ ...valid, kdf: { ...valid.kdf, iterations: MIN_ITERATIONS - 1 } })), 'INVALID_BACKUP', /iteration/],
      ['iterations 5000001', () => parseBackup(text({ ...valid, kdf: { ...valid.kdf, iterations: MAX_ITERATIONS + 1 } })), 'INVALID_BACKUP', /iteration/],
      ['iterations 1.5', () => parseBackup(text({ ...valid, kdf: { ...valid.kdf, iterations: 1.5 } })), 'INVALID_BACKUP', /iteration/],
      ['iterations as a string', () => parseBackup(text({ ...valid, kdf: { ...valid.kdf, iterations: '600000' } })), 'INVALID_BACKUP', /iteration/],
      ['15-byte salt', () => parseBackup(text({ ...valid, salt: b64(new Uint8Array(15)) })), 'INVALID_BACKUP', /salt/],
      ['11-byte iv', () => parseBackup(text({ ...valid, iv: b64(new Uint8Array(11)) })), 'INVALID_BACKUP', /IV/],
      ['invalid Base64 ciphertext', () => parseBackup(text({ ...valid, ciphertext: 'not*base64!' })), 'INVALID_BACKUP', /encrypted data \(it is not valid Base64\)/],
      ['unpadded Base64 ciphertext', () => parseBackup(text({ ...valid, ciphertext: 'QUJD'.repeat(8) + 'QQ' })), 'INVALID_BACKUP', /not valid Base64/],
      ['Base64 ciphertext with whitespace', () => parseBackup(text({ ...valid, ciphertext: `${valid.ciphertext.slice(0, 8)}\n${valid.ciphertext.slice(8)}` })), 'INVALID_BACKUP', /not valid Base64/],
      ['ciphertext shorter than a GCM tag', () => parseBackup(text({ ...valid, ciphertext: b64(new Uint8Array(15)) })), 'INVALID_BACKUP', /encrypted data \(too short to be valid\)/],
    ];
    for (const [label, action, code, pattern] of cases) {
      const error = await expectVaultError(action, code);
      expect(error.message, label).toMatch(pattern);
    }
    expect(MIN_ITERATIONS).toBe(100000);
    expect(MAX_ITERATIONS).toBe(5000000);
    expect(MAX_BACKUP_BYTES).toBe(5 * 1024 * 1024);
    // Clean envelopes with a boundary iteration count are accepted (parseBackup is synchronous, so
    // it cannot have run any WebCrypto operation, all of which are asynchronous).
    for (const iterations of [MIN_ITERATIONS, MAX_ITERATIONS]) {
      expect(parseBackup(text({ ...valid, kdf: { ...valid.kdf, iterations } })).kdf.iterations).toBe(iterations);
    }
    // A UTF-8 byte-order mark (added by some editors) is tolerated.
    expect(parseBackup(`﻿${text(valid)}`)).toEqual(valid);
  });

  it(
    'wipe() removes the vault, locks, and a save queued before it never recreates the vault',
    async () => {
      restore();
      await unlock(PASS);
      const pending = save(created);
      wipe();
      await expectVaultError(pending, 'LOCKED');
      expect(storedText(storage)).toBeNull();
      expect(storage.length).toBe(0);
      expect(hasVault()).toBe(false);
      expect(isUnlocked()).toBe(false);
      expect(inspectVault()).toEqual({ state: 'none' });
      await expectVaultError(unlock(PASS), 'NO_VAULT');
    },
    SLOW,
  );

  it(
    'save() refuses to overwrite a vault that another tab changed',
    async () => {
      restore();
      await unlock(PASS);
      const otherTab = JSON.stringify(JSON.parse(snapshot), null, 1);
      storage.items.set(VAULT_KEY, otherTab);
      const error = await expectVaultError(save(created), 'LOCKED');
      expect(error.message).toMatch(/another tab/);
      expect(storedText(storage)).toBe(otherTab);
    },
    SLOW,
  );

  it('onExternalChange reports only vault-key and clear events, and unsubscribes', () => {
    expect(typeof onExternalChange(() => {})).toBe('function'); // no window: harmless no-op

    const previous = globalThis.window;
    const target = new EventTarget();
    globalThis.window = target;
    try {
      const seen = [];
      const unsubscribe = onExternalChange((event) => seen.push(event.key));
      const fire = (key) => {
        const event = new Event('storage');
        Object.defineProperty(event, 'key', { value: key });
        target.dispatchEvent(event);
      };
      fire(VAULT_KEY);
      fire('pulseauth:prefs');
      fire(null);
      unsubscribe();
      fire(VAULT_KEY);
      expect(seen).toEqual([VAULT_KEY, null]);
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
  });

  it('normalizePayload validates the schema, drops demo samples and fills meta defaults', async () => {
    const payload = normalizePayload({ schema: 1, accounts: [...makeDemoAccounts(), created.accounts[0]] });
    expect(payload.accounts).toEqual([created.accounts[0]]);
    expect(payload.meta.lastBackupAt).toBeNull();
    expect(typeof payload.meta.createdAt).toBe('number');
    expect(payload.meta.updatedAt).toBe(payload.meta.createdAt);

    const twins = normalizePayload({ schema: 1, accounts: [created.accounts[0], created.accounts[0]], meta: created.meta });
    expect(twins.accounts[0].id).not.toBe(twins.accounts[1].id);

    await expectVaultError(() => normalizePayload({ schema: 2, accounts: [] }), 'CORRUPT');
    await expectVaultError(() => normalizePayload({ schema: 1 }), 'CORRUPT');
    await expectVaultError(() => normalizePayload([]), 'CORRUPT');
    const bad = await expectVaultError(
      () => normalizePayload({ schema: 1, accounts: [{ ...created.accounts[0], secret: 'not base32 at all!' }] }),
      'CORRUPT',
    );
    expect(bad.message).not.toMatch(/base32 at all/);
    expect(emptyPayload(42)).toEqual({ schema: 1, accounts: [], meta: { createdAt: 42, lastBackupAt: null, updatedAt: 42 } });
  });
});

// -------------------------------------------------------------------------------------------------
// Passphrase strength
// -------------------------------------------------------------------------------------------------

describe('scorePassphrase', () => {
  const LABELS = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong'];

  it('returns the documented shape', () => {
    for (const input of ['', 'a', 'password', 'Xk9#mP2$qL', PASS, 'aaaaaaaaaaaa']) {
      const result = scorePassphrase(input);
      expect(Object.keys(result).sort()).toEqual(['acceptable', 'hints', 'label', 'percent', 'score']);
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(4);
      expect(result.label).toBe(LABELS[result.score]);
      expect(result.percent).toBeGreaterThanOrEqual(0);
      expect(result.percent).toBeLessThanOrEqual(100);
      expect(Array.isArray(result.hints)).toBe(true);
      expect(result.acceptable).toBe(input.length >= MIN_PASSPHRASE_LENGTH && result.score >= 2);
    }
    expect(scorePassphrase('')).toMatchObject({ score: 0, percent: 0, acceptable: false, hints: ['Use at least 10 characters'] });
  });

  it('rejects common passwords and their trivial variants', () => {
    const common = [
      'password',
      'Password123!',
      'P@ssw0rd2024',
      'qwerty123',
      'iloveyou',
      'letmein!!!!',
      'admin',
      'welcome1',
      'monkey123456',
      'dragon',
      'football',
      'passwordpassword',
      'password password password',
      'ｐａｓｓｗｏｒｄ１２３',
      '1q2w3e4r5t6y',
      'qazwsxedcrfv',
      'jennifer1987',
      'Summer2024!',
    ];
    for (const input of common) {
      const result = scorePassphrase(input);
      expect(result.acceptable, input).toBe(false);
      expect(result.score, input).toBeLessThanOrEqual(1);
    }
    expect(scorePassphrase('Password123!')).toMatchObject({ score: 0, label: 'Very weak' });
    expect(scorePassphrase('Password123!').hints).toContain('Avoid common passwords');
  });

  it('requires at least 10 characters', () => {
    const nine = scorePassphrase('Xk9#mP2$q');
    expect(nine.acceptable).toBe(false);
    expect(nine.hints[0]).toBe('Use at least 10 characters');
    expect(scorePassphrase('Xk9#mP2$qL').acceptable).toBe(true);
  });

  it('accepts long multi-word passphrases as Good or Strong', () => {
    for (const input of [PASS, OTHER_PASS, 'purple elephant dances quietly', 'river stone maple cloud']) {
      const result = scorePassphrase(input);
      expect(result.acceptable, input).toBe(true);
      expect(result.score, input).toBeGreaterThanOrEqual(3);
      expect(['Good', 'Strong']).toContain(result.label);
      expect(result.hints, input).toEqual([]);
    }
  });

  it('penalises repeated characters and sequences', () => {
    const repeated = scorePassphrase('aaaaaaaaaaaa');
    expect(repeated.acceptable).toBe(false);
    expect(repeated.hints).toContain('Avoid repeated characters');

    for (const input of ['abcdefghijkl', '1234567890', '9876543210', 'qwertyuiopasdfgh']) {
      const result = scorePassphrase(input);
      expect(result.acceptable, input).toBe(false);
      expect(result.hints, input).toContain('Avoid sequences like 1234 or abcd');
    }
    expect(scorePassphrase('abcdefghijkl').hints).toContain('Try a few unrelated words');
  });
});

// -------------------------------------------------------------------------------------------------
// Account helpers
// -------------------------------------------------------------------------------------------------

describe('accounts', () => {
  const now = 1_700_000_000_000;
  const base = (overrides) => ({
    id: overrides.id,
    type: 'totp',
    issuer: '',
    name: '',
    secret: 'JBSWY3DPEHPK3PXP',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
    pinned: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });

  it('ACCOUNT_DEFAULTS matches the contract', () => {
    expect(ACCOUNT_DEFAULTS).toEqual({ type: 'totp', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 });
  });

  it('validateDraft normalizes valid input', () => {
    const totp = validateDraft({
      type: 'TOTP',
      issuer: '  GitHub ',
      name: 'octocat',
      secret: 'jbsw y3dp-ehpk 3pxp====',
      algorithm: 'sha-256',
      digits: '8',
      period: '60',
      counter: 'ignored for TOTP',
    });
    expect(totp.ok).toBe(true);
    expect(totp.errors).toEqual({});
    expect(totp.warnings).toEqual([]);
    expect(totp.draft).toEqual({
      type: 'totp',
      issuer: 'GitHub',
      name: 'octocat',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      counter: 0,
      warnings: [],
    });

    const hotp = validateDraft({ type: 'hotp', name: 'alice', secret: 'GEZDGNBVGY3TQOJQ', counter: '5', period: '999' });
    expect(hotp.ok).toBe(true);
    expect(hotp.draft).toMatchObject({ type: 'hotp', issuer: '', name: 'alice', period: 30, counter: 5, digits: 6, algorithm: 'SHA1' });

    const weak = validateDraft({ issuer: 'Legacy', secret: 'JBSWY3DP' });
    expect(weak.ok).toBe(true);
    expect(weak.warnings).toHaveLength(1);
    expect(weak.draft.warnings).toEqual(weak.warnings);
  });

  it('validateDraft reports field-level errors', () => {
    const result = validateDraft({ type: 'totp', issuer: '', name: '   ', secret: '', algorithm: 'MD5', digits: 9, period: 0 });
    expect(result.ok).toBe(false);
    expect(result.draft).toBeNull();
    expect(result.errors.issuer).toBe('Enter an issuer or an account name.');
    expect(result.errors.secret).toBe('Secret is empty.');
    expect(result.errors.algorithm).toMatch(/SHA-1/);
    expect(result.errors.digits).toMatch(/6, 7 or 8/);
    expect(result.errors.period).toMatch(/1 to 300/);

    const badChar = validateDraft({ issuer: 'X', secret: 'JBSW0' });
    expect(badChar.errors.secret).toMatch(/Invalid character "0" at position 5/);
    expect(badChar.errors.secret).toMatch(/Base32 uses A–Z and 2–7/);

    for (const period of ['30.5', '301', '-1', 'abc', 1.5]) {
      expect(validateDraft({ issuer: 'X', secret: 'JBSWY3DPEHPK3PXP', period }).errors.period, String(period)).toBeTruthy();
    }
    for (const counter of [-1, '-1', '1e3', '9007199254740993', 2.5]) {
      expect(validateDraft({ type: 'hotp', issuer: 'X', secret: 'JBSWY3DPEHPK3PXP', counter }).errors.counter, String(counter)).toBeTruthy();
    }
    expect(validateDraft({ issuer: 'x'.repeat(257), secret: 'JBSWY3DPEHPK3PXP' }).errors.issuer).toMatch(/256/);
    expect(validateDraft({ name: 'x'.repeat(257), secret: 'JBSWY3DPEHPK3PXP' }).errors.name).toMatch(/256/);
    expect(validateDraft({ issuer: 'x'.repeat(256), secret: 'JBSWY3DPEHPK3PXP' }).ok).toBe(true);
    expect(validateDraft({ type: 'steam', issuer: 'X', secret: 'JBSWY3DPEHPK3PXP' }).ok).toBe(false);
  });

  it('createAccount and sanitizeAccount build clean accounts', () => {
    const { draft } = validateDraft({ issuer: 'GitHub', name: 'octocat', secret: 'JBSWY3DP' });
    const account = createAccount({ ...draft, demoSample: true }, now);
    expect(account.id).toMatch(UUID);
    expect(account).toEqual({
      id: account.id,
      type: 'totp',
      issuer: 'GitHub',
      name: 'octocat',
      secret: 'JBSWY3DP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    });
    expect(createAccount(draft, now).id).not.toBe(account.id);

    const coerced = sanitizeAccount({
      id: 'abc',
      type: 'HOTP',
      issuer: 'Bank',
      name: 5,
      secret: 'gezd gnbv',
      algorithm: 'sha512',
      digits: '7',
      period: 0,
      counter: '3',
      pinned: 'yes',
      demoSample: true,
      extra: 'dropped',
      createdAt: now,
    });
    expect(coerced).toEqual({
      id: 'abc',
      type: 'hotp',
      issuer: 'Bank',
      name: '5',
      secret: 'GEZDGNBV',
      algorithm: 'SHA512',
      digits: 7,
      period: 30,
      counter: 3,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    });
    expect(() => sanitizeAccount({ type: 'totp', secret: '1!' })).toThrow();
    expect(() => sanitizeAccount({ type: 'totp', secret: 'JBSWY3DPEHPK3PXP', digits: 9 })).toThrow();
    expect(() => sanitizeAccount({ type: 'steam', secret: 'JBSWY3DPEHPK3PXP' })).toThrow();
    expect(() => sanitizeAccount(null)).toThrow();
    expect(sanitizeAccount({ type: 'totp', secret: 'JBSWY3DPEHPK3PXP' }).id).toMatch(UUID);
  });

  it('sanitizeAccount caps hostile label lengths without splitting a surrogate pair', () => {
    const long = sanitizeAccount(base({ id: 'x', issuer: 'i'.repeat(5000), name: `${'n'.repeat(255)}\u{1F600}tail` }));
    expect(long.issuer).toBe('i'.repeat(256));
    expect(long.name).toBe('n'.repeat(255)); // the emoji straddles the limit, so it goes whole
    expect(sanitizeAccount(base({ id: 'y', issuer: 'x'.repeat(256), name: ' kept as written ' }))).toMatchObject({
      issuer: 'x'.repeat(256),
      name: ' kept as written ',
    });
  });

  it('validateDraft words the weak-key warning exactly like the otpauth parser (de-duplicable)', () => {
    const parsed = parseOtpauth('otpauth://totp/Legacy:alice?secret=JBSWY3DP&issuer=Legacy');
    expect(parsed.warnings).toHaveLength(1);
    const checked = validateDraft(parsed);
    expect(checked.ok).toBe(true);
    expect(checked.warnings).toEqual(parsed.warnings);
  });

  it('findDuplicates matches by canonical secret and by normalized issuer + name', () => {
    const github = base({ id: 'a', issuer: 'GitHub', name: 'octocat' });
    const cafe = base({ id: 'b', issuer: 'Café', name: 'Alice', secret: 'GEZDGNBVGY3TQOJQ' });
    const accounts = [github, cafe];

    expect(findDuplicates(accounts, { secret: 'jbsw-y3dp ehpk-3pxp', issuer: 'Other', name: 'x' })).toEqual({
      bySecret: github,
      byLabel: null,
    });
    expect(findDuplicates(accounts, { secret: 'MFRGGZDFMZTWQ2LK', issuer: ' CAFE ', name: 'alice' })).toEqual({
      bySecret: null,
      byLabel: cafe,
    });
    expect(findDuplicates(accounts, { secret: 'GEZDGNBVGY3TQOJQ', issuer: 'Café', name: 'Alice' }, 'b')).toEqual({
      bySecret: null,
      byLabel: null,
    });
    expect(findDuplicates(accounts, { secret: 'not valid!', issuer: '', name: '' })).toEqual({ bySecret: null, byLabel: null });
  });

  it('mergeAccounts skips same type + secret, re-ids clashes and appends in order', () => {
    const a = base({ id: 'a', issuer: 'A' });
    const b = base({ id: 'b', issuer: 'B', type: 'hotp', secret: 'GEZDGNBVGY3TQOJQ' });
    const sameSecretAsA = base({ id: 'x', issuer: 'A copy' });
    const clash = base({ id: 'a', issuer: 'C', secret: 'MFRGGZDFMZTWQ2LK' });
    const fresh = base({ id: 'd', issuer: 'D', secret: 'MZXW6YTBOI======' });
    const freshTwice = base({ id: 'e', issuer: 'D again', secret: 'mzxw6ytboi' });
    const totpWithHotpSecret = base({ id: 'f', issuer: 'F', type: 'totp', secret: 'GEZDGNBVGY3TQOJQ' });

    const later = now + 60_000;
    const result = mergeAccounts([a, b], [sameSecretAsA, clash, fresh, freshTwice, totpWithHotpSecret], later);
    expect(result.added).toBe(3);
    expect(result.skipped).toBe(2);
    expect(result.accounts.map((account) => account.issuer)).toEqual(['A', 'B', 'C', 'D', 'F']);
    expect(result.accounts[0]).toBe(a);
    expect(result.accounts[1]).toBe(b);
    const merged = result.accounts[2];
    expect(merged.id).not.toBe('a');
    expect(merged.id).toMatch(UUID);
    expect(result.accounts[3].id).toBe('d');
    expect(result.accounts[3].secret).toBe('MZXW6YTBOI');
    expect(result.accounts.slice(2).every((account) => account.updatedAt === later)).toBe(true);
    expect(new Set(result.accounts.map((account) => account.id)).size).toBe(5);
  });

  it('sortAccounts puts pinned first, then issuer A–Z ignoring case and diacritics', () => {
    const input = [
      base({ id: '1', issuer: 'Zeta' }),
      base({ id: '2', issuer: 'Éclair' }),
      base({ id: '3', issuer: 'apple' }),
      base({ id: '4', issuer: 'Bank', pinned: true }),
      base({ id: '5', issuer: '', name: 'delta' }),
      base({ id: '6', issuer: 'Account 10' }),
      base({ id: '7', issuer: 'Account 9' }),
      base({ id: '8', issuer: 'apple', name: 'aaron' }),
    ];
    const copy = input.slice();
    const sorted = sortAccounts(input);
    expect(sorted.map((account) => account.id)).toEqual(['4', '7', '6', '3', '8', '5', '2', '1']);
    expect(input).toEqual(copy);
  });

  it('matchesQuery is case- and diacritic-insensitive', () => {
    const account = base({ issuer: 'Café Crème', name: 'Zoë' });
    for (const query of ['cafe', 'CAFÉ', 'creme', 'zoe', 'Café Cr', '', '   ']) {
      expect(matchesQuery(account, query), query).toBe(true);
    }
    expect(matchesQuery(account, 'tea')).toBe(false);
    expect(matchesQuery(base({ issuer: 'GitHub', name: '' }), 'hub')).toBe(true);
  });

  it('makeDemoAccounts produces the three spec samples', () => {
    const demos = makeDemoAccounts(now);
    expect(demos).toHaveLength(3);
    expect(demos.map(({ id, ...rest }) => rest)).toEqual([
      { type: 'totp', issuer: 'Demo Verify', name: 'demo@pulseauth.local', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, counter: 0, pinned: false, createdAt: now, updatedAt: now, demoSample: true },
      { type: 'totp', issuer: 'GitHub', name: 'octocat@example.com', secret: 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U', algorithm: 'SHA1', digits: 6, period: 30, counter: 0, pinned: false, createdAt: now, updatedAt: now, demoSample: true },
      { type: 'hotp', issuer: 'RFC Test (HOTP)', name: 'rfc4226@example.com', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', algorithm: 'SHA1', digits: 6, period: 30, counter: 0, pinned: false, createdAt: now, updatedAt: now, demoSample: true },
    ]);
    expect(new Set(demos.map((account) => account.id)).size).toBe(3);
    for (const demo of demos) expect(demo.id).toMatch(UUID);
  });

  it('isNonDefault and accountLabel', () => {
    expect(isNonDefault(base({}))).toBe(false);
    expect(isNonDefault(base({ algorithm: 'SHA256' }))).toBe(true);
    expect(isNonDefault(base({ digits: 8 }))).toBe(true);
    expect(isNonDefault(base({ period: 60 }))).toBe(true);
    expect(isNonDefault(base({ type: 'hotp', period: 60 }))).toBe(false);

    expect(accountLabel(base({ issuer: 'GitHub', name: 'octocat' }))).toBe('GitHub (octocat)');
    expect(accountLabel(base({ issuer: 'GitHub', name: '' }))).toBe('GitHub');
    expect(accountLabel(base({ issuer: '', name: 'octocat' }))).toBe('octocat');
  });
});
