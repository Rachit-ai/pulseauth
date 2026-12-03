import { describe, expect, it } from 'vitest';
import { isIdle } from '../src/lib/idle.js';
import { isEditableTarget, shortcutForEvent } from '../src/lib/shortcuts.js';
import { backupReminderKind, BACKUP_STALE_DAYS } from '../src/components/Banners.jsx';
import { cooldownSeconds } from '../src/components/screens/UnlockScreen.jsx';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

describe('isIdle (auto-lock)', () => {
  it('never fires when the limit is 0 (Never) or invalid', () => {
    expect(isIdle(0, 10 * DAY, 0)).toBe(false);
    expect(isIdle(0, 10 * DAY, -5)).toBe(false);
    expect(isIdle(0, 10 * DAY, Number.NaN)).toBe(false);
  });

  it('fires exactly at the limit, not before', () => {
    const start = 1_700_000_000_000;
    expect(isIdle(start, start + 5 * MINUTE - 1, 5)).toBe(false);
    expect(isIdle(start, start + 5 * MINUTE, 5)).toBe(true);
    expect(isIdle(start, start + 60 * MINUTE, 15)).toBe(true);
  });

  it('a clock that jumped backwards never locks early', () => {
    const start = 1_700_000_000_000;
    expect(isIdle(start, start - 10 * MINUTE, 1)).toBe(false);
  });
});

describe('shortcutForEvent', () => {
  const key = (k, mods = {}) => shortcutForEvent({ key: k, ...mods });

  it('maps the documented keys, case-insensitively', () => {
    expect(key('l')).toBe('lock');
    expect(key('L')).toBe('lock');
    expect(key('b')).toBe('blur');
    expect(key('N')).toBe('add');
    expect(key('/')).toBe('search');
    expect(key('?')).toBe('help');
    expect(key('Escape')).toBe('escape');
  });

  it('ignores modifier combinations and other keys', () => {
    expect(key('l', { ctrlKey: true })).toBeNull();
    expect(key('b', { metaKey: true })).toBeNull();
    expect(key('n', { altKey: true })).toBeNull();
    expect(key('x')).toBeNull();
    expect(key('Enter')).toBeNull();
    expect(key('ArrowDown')).toBeNull();
    expect(shortcutForEvent(null)).toBeNull();
  });
});

describe('isEditableTarget', () => {
  it('treats text inputs, textareas, selects and contenteditable as editable', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('treats buttons and plain elements as not editable', () => {
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget({ tagName: 'DIV' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('backupReminderKind', () => {
  const now = 1_700_000_000_000;

  it('never backed up', () => {
    expect(backupReminderKind({ lastBackupAt: null, updatedAt: now }, now)).toBe('never');
  });

  it('accounts changed since the last backup', () => {
    expect(backupReminderKind({ lastBackupAt: now - 1000, updatedAt: now }, now)).toBe('changed');
  });

  it(`last backup older than ${BACKUP_STALE_DAYS} days`, () => {
    const last = now - (BACKUP_STALE_DAYS * DAY + 1);
    expect(backupReminderKind({ lastBackupAt: last, updatedAt: last - 1 }, now)).toBe('stale');
  });

  it('a fresh backup after the last change shows nothing', () => {
    expect(backupReminderKind({ lastBackupAt: now - DAY, updatedAt: now - 2 * DAY }, now)).toBeNull();
    expect(backupReminderKind(null, now)).toBeNull();
  });
});

describe('unlock cooldown', () => {
  it('doubles from 1 s and caps at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 20].map(cooldownSeconds)).toEqual([0, 1, 2, 4, 8, 16, 30, 30, 30]);
  });
});
