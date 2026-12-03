/**
 * Non-sensitive preferences (spec §1.4, CONTRACT §2/§3).
 *
 * localStorage key `pulseauth:prefs` holds exactly four keys: theme, autoLockMinutes,
 * privacyBlur and shortcutsEnabled. Nothing that reveals which services someone uses ever goes
 * here: issuers, account names, counters and backup timestamps live inside the encrypted vault.
 */

export const PREFS_KEY = 'pulseauth:prefs';

/** Appearance choices; 'system' follows prefers-color-scheme. */
export const THEMES = Object.freeze(['system', 'light', 'dark']);

/** Idle auto-lock choices in minutes; 0 means Never. */
export const AUTO_LOCK_CHOICES = Object.freeze([1, 5, 15, 0]);

/** @typedef {{ theme: 'system'|'light'|'dark', autoLockMinutes: 0|1|5|15, privacyBlur: boolean, shortcutsEnabled: boolean }} Prefs */

/** @type {Readonly<Prefs>} */
export const DEFAULT_PREFS = Object.freeze({
  theme: 'system',
  autoLockMinutes: 5,
  privacyBlur: false,
  shortcutsEnabled: true,
});

/** Browser `theme-color` values per theme (match --bg in src/index.css and the manifest). */
const THEME_COLORS = Object.freeze({ light: '#FAFAFA', dark: '#09090B' });

/**
 * localStorage, resolved lazily: merely touching it throws in some sandboxed iframes and when
 * site data is blocked.
 * @returns {Storage|null}
 */
function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** @param {unknown} value */
function toMinutes(value) {
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return value;
}

/**
 * Validate every field independently, falling back per field.
 * @param {unknown} input untrusted object (parsed JSON, form state, …)
 * @param {Prefs} [fallback] values used for missing or invalid fields
 * @returns {Prefs} a fresh object with exactly the four known keys
 */
export function sanitizePrefs(input, fallback = DEFAULT_PREFS) {
  const src = input !== null && typeof input === 'object' ? /** @type {Record<string, unknown>} */ (input) : {};
  const minutes = toMinutes(src.autoLockMinutes);
  return {
    theme: THEMES.includes(/** @type {string} */ (src.theme))
      ? /** @type {Prefs['theme']} */ (src.theme)
      : fallback.theme,
    autoLockMinutes: AUTO_LOCK_CHOICES.includes(/** @type {number} */ (minutes))
      ? /** @type {Prefs['autoLockMinutes']} */ (minutes)
      : fallback.autoLockMinutes,
    privacyBlur: typeof src.privacyBlur === 'boolean' ? src.privacyBlur : fallback.privacyBlur,
    shortcutsEnabled:
      typeof src.shortcutsEnabled === 'boolean' ? src.shortcutsEnabled : fallback.shortcutsEnabled,
  };
}

/**
 * Read prefs. Never throws: missing storage, missing key, corrupt JSON or invalid fields all fall
 * back to DEFAULT_PREFS (per field).
 * @param {Storage|null} [storage] injectable for tests; defaults to localStorage
 * @returns {Prefs}
 */
export function loadPrefs(storage = defaultStorage()) {
  let raw = null;
  try {
    raw = storage ? storage.getItem(PREFS_KEY) : null;
  } catch {
    raw = null;
  }
  if (typeof raw !== 'string' || raw === '') return { ...DEFAULT_PREFS };

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  return sanitizePrefs(parsed, DEFAULT_PREFS);
}

/**
 * Persist prefs. Writes only the four known keys; missing or invalid fields keep their currently
 * stored value. Catches quota / disabled-storage errors.
 * @param {Partial<Prefs>} prefs
 * @param {Storage|null} [storage] injectable for tests; defaults to localStorage
 * @returns {boolean} true only if the write succeeded
 */
export function savePrefs(prefs, storage = defaultStorage()) {
  if (!storage) return false;
  try {
    const next = sanitizePrefs(prefs, loadPrefs(storage));
    storage.setItem(PREFS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/**
 * Apply an Appearance choice: 'light' / 'dark' set <html data-theme>, anything else ('system')
 * removes it so the prefers-color-scheme media query decides. Also keeps the
 * <meta name="theme-color"> tags (browser toolbar colour) in step with a forced theme.
 * No-op outside a browser.
 * @param {string} theme
 */
export function applyTheme(theme) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const forced = theme === 'light' || theme === 'dark' ? theme : null;
  const root = document.documentElement;
  if (forced) root.setAttribute('data-theme', forced);
  else root.removeAttribute('data-theme');
  syncThemeColorMeta(forced);
}

/**
 * Forced theme: every theme-color meta shows that theme's colour. System: each meta shows the
 * colour of the scheme named in its own media query (metas without one are left alone).
 * @param {'light'|'dark'|null} forced
 */
function syncThemeColorMeta(forced) {
  let metas;
  try {
    metas = document.querySelectorAll('meta[name="theme-color"]');
  } catch {
    return;
  }
  metas.forEach((meta) => {
    const media = (meta.getAttribute('media') || '').toLowerCase();
    const own = media.includes('light') ? 'light' : media.includes('dark') ? 'dark' : null;
    const scheme = forced || own;
    if (scheme) meta.setAttribute('content', THEME_COLORS[scheme]);
  });
}
