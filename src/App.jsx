import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext } from './components/AppContext.js';
import { useToast } from './components/Toast.jsx';
import Header from './components/Header.jsx';
import { BackupBanner, DemoBanner, UpdateBanner, backupReminderKind } from './components/Banners.jsx';
import AccountGrid from './components/AccountGrid.jsx';
import EditAccountModal from './components/EditAccountModal.jsx';
import DeleteAccountDialog from './components/DeleteAccountDialog.jsx';
import AddAccountModal from './components/add/AddAccountModal.jsx';
import TransferQrModal from './components/TransferQrModal.jsx';
import MoveAccountsModal from './components/MoveAccountsModal.jsx';
import SettingsModal from './components/settings/SettingsModal.jsx';
import AboutModal from './components/AboutModal.jsx';
import ImportBackupFlow from './components/ImportBackupFlow.jsx';
import ShortcutsHelp from './components/ShortcutsHelp.jsx';
import UnsupportedScreen from './components/screens/UnsupportedScreen.jsx';
import WelcomeScreen from './components/screens/WelcomeScreen.jsx';
import CreateVaultScreen from './components/screens/CreateVaultScreen.jsx';
import UnlockScreen from './components/screens/UnlockScreen.jsx';
import DamagedScreen from './components/screens/DamagedScreen.jsx';
import * as vault from './lib/vault.js';
import { clearKeyCache } from './lib/codes.js';
import { makeDemoAccounts } from './lib/accounts.js';
import { applyTheme, loadPrefs, savePrefs } from './lib/prefs.js';
import { downloadText } from './lib/download.js';
import { applyUpdate, registerServiceWorker } from './lib/sw-register.js';
import { useIdleLock } from './lib/idle.js';
import { useShortcuts } from './lib/shortcuts.js';

/**
 * Application shell (spec §4–§8): picks the screen, owns the decrypted account list while the
 * vault is unlocked (or the demo runs), and provides AppContext (CONTRACT §6) to everything
 * rendered on the unlocked and demo screens.
 *
 * Screens: 'unsupported' | 'welcome' | 'create' | 'locked' | 'damaged' | 'unlocked' | 'demo'
 * (plus 'error' if start-up itself fails, so the page is never blank).
 *
 * Security notes
 * - The AES key never enters React: it stays module-private in lib/vault.js.
 * - Every change is written to the vault FIRST and shown only after the write succeeded.
 * - Demo data never reaches storage; persistPayload() refuses outright outside 'unlocked'.
 * - Locking drops the decrypted accounts from state and refs and the HMAC key cache, and closes
 *   every dialog (which wipes QR canvases and stops the camera). Clearing memory in JavaScript is
 *   best effort: strings cannot be zeroed, they become unreachable and are garbage-collected.
 */

/** @typedef {import('./components/AppContext.js').AppContextValue} AppContextValue */
/** @typedef {'manual'|'idle'|'other-tab'|'update'|'created-elsewhere'} LockReason */

/** @returns {boolean} WebCrypto is usable here (secure context + subtle + getRandomValues) */
function cryptoAvailable() {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
        window.isSecureContext &&
        globalThis.crypto &&
        globalThis.crypto.subtle &&
        typeof globalThis.crypto.getRandomValues === 'function',
    );
  } catch {
    return false;
  }
}

/**
 * Maps the stored vault's structural state to a screen.
 * @param {{ state: string, message?: string }} info
 */
function screenForVault(info) {
  if (info.state === 'ok') return { screen: 'locked', damagedMessage: '' };
  if (info.state === 'damaged' || info.state === 'unsupported') {
    return { screen: 'damaged', damagedMessage: info.message || "The stored vault is damaged and can't be opened." };
  }
  return { screen: 'welcome', damagedMessage: '' };
}

/** Start-up checks; never throws. */
function detectBoot() {
  try {
    if (!cryptoAvailable()) return { screen: 'unsupported', storageOk: false, damagedMessage: '', error: '' };
    const storageOk = vault.storageAvailable();
    return { ...screenForVault(vault.inspectVault()), storageOk, error: '' };
  } catch (err) {
    return {
      screen: 'error',
      storageOk: false,
      damagedMessage: '',
      error: err instanceof Error && err.message ? err.message : 'Start-up failed.',
    };
  }
}

/**
 * The only path from the UI to vault storage. Throws before anything is written unless a real
 * vault is unlocked: demo data must never reach storage (spec §4.5).
 * @param {string} mode
 * @param {object} payload
 */
function persistPayload(mode, payload) {
  if (mode !== 'unlocked' || !vault.isUnlocked()) {
    throw new Error('Refusing to write: no vault is unlocked.');
  }
  return vault.save(payload);
}

/** updatedAt must change on every edit (codes.js keys its HMAC cache on it). */
function bumpedTime(previous) {
  const now = Date.now();
  return typeof previous === 'number' && previous >= now ? previous + 1 : now;
}

export default function App() {
  const toast = useToast();
  const [boot] = useState(detectBoot);

  // --- Screen -----------------------------------------------------------------------------------
  const [screen, setScreenState] = useState(boot.screen);
  const screenRef = useRef(boot.screen);
  const setScreen = useCallback((/** @type {string} */ next) => {
    screenRef.current = next;
    setScreenState(next);
  }, []);
  const [storageOk] = useState(boot.storageOk);
  const [damagedMessage, setDamagedMessage] = useState(boot.damagedMessage);
  const [welcomeNotice, setWelcomeNotice] = useState('');
  const [lockReason, setLockReason] = useState(/** @type {LockReason|null} */ (null));
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [carryOver, setCarryOver] = useState(/** @type {object[]} */ ([]));
  const createOriginRef = useRef(/** @type {'welcome'|'demo'} */ ('welcome'));

  // --- Preferences --------------------------------------------------------------------------------
  const [prefs, setPrefs] = useState(() => loadPrefs());
  const prefsRef = useRef(prefs);
  const [blurred, setBlurredState] = useState(() => prefs.privacyBlur);
  const blurredRef = useRef(blurred);

  useEffect(() => {
    applyTheme(prefs.theme);
  }, [prefs.theme]);

  const updatePrefs = useCallback((/** @type {object} */ patch) => {
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    // Demo mode saves nothing, preferences included; they apply in memory only.
    if (screenRef.current !== 'demo') savePrefs(next);
    applyTheme(next.theme);
  }, []);

  const setBlurred = useCallback(
    (/** @type {boolean} */ next) => {
      const value = Boolean(next);
      blurredRef.current = value;
      setBlurredState(value);
      if (prefsRef.current.privacyBlur !== value) updatePrefs({ privacyBlur: value });
    },
    [updatePrefs],
  );

  // --- Decrypted data ------------------------------------------------------------------------------
  const [accounts, setAccounts] = useState(/** @type {object[]} */ ([]));
  const [meta, setMeta] = useState(/** @type {any} */ (null));
  const accountsRef = useRef(/** @type {object[]} */ ([]));
  const metaRef = useRef(/** @type {any} */ (null));
  /** Bumped by lock / unlock / demo / replace: work started under an older generation is dropped. */
  const generationRef = useRef(0);
  /** One promise chain serialises every commit (CONTRACT §6). */
  const chainRef = useRef(/** @type {Promise<unknown>} */ (Promise.resolve()));
  const pendingCountersRef = useRef(new Set());

  const applyData = useCallback((nextAccounts, nextMeta) => {
    accountsRef.current = nextAccounts;
    metaRef.current = nextMeta;
    setAccounts(nextAccounts);
    setMeta(nextMeta);
  }, []);

  // --- UI state ------------------------------------------------------------------------------------
  const [modal, setModal] = useState(/** @type {{ type: string, props: any }|null} */ (null));
  const [query, setQuery] = useState('');
  const searchRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const mainRef = useRef(/** @type {HTMLElement|null} */ (null));
  const [backupDismissedFor, setBackupDismissedFor] = useState(/** @type {number|null} */ (null));
  const [backupBusy, setBackupBusy] = useState(false);
  const [updateRegistration, setUpdateRegistration] = useState(/** @type {ServiceWorkerRegistration|null} */ (null));
  const [updatedElsewhere, setUpdatedElsewhere] = useState(false);
  const applyingUpdateRef = useRef(false);

  // ------------------------------------------------------------------------------------------------
  // commit(updater, metaPatch) → Promise<boolean>
  // ------------------------------------------------------------------------------------------------
  const lockRef = useRef(/** @type {(reason?: LockReason) => void} */ (() => {}));

  const commit = useCallback(
    (/** @type {(accounts: object[]) => object[]} */ updater, /** @type {object} */ metaPatch = {}) => {
      const generation = generationRef.current;
      const run = async () => {
        const mode = screenRef.current;
        if (generation !== generationRef.current || (mode !== 'unlocked' && mode !== 'demo')) return false;
        const previous = accountsRef.current;
        const previousMeta = metaRef.current;
        /** @type {object[]} */
        let next;
        try {
          next = updater(previous);
          if (!Array.isArray(next)) throw new Error('That change could not be applied.');
        } catch (err) {
          toast(err instanceof Error && err.message ? err.message : 'That change could not be applied.', { tone: 'error' });
          return false;
        }
        const changed = next !== previous;
        const nextMeta = {
          ...previousMeta,
          ...metaPatch,
          updatedAt: changed ? bumpedTime(previousMeta && previousMeta.updatedAt) : previousMeta.updatedAt,
        };

        if (mode === 'demo') {
          // Memory only. No storage call exists on this path (and persistPayload would refuse).
          applyData(next, nextMeta);
          return true;
        }

        try {
          await persistPayload(mode, { schema: 1, accounts: next, meta: nextMeta });
        } catch (err) {
          if (generation !== generationRef.current) return false; // locked or replaced meanwhile
          const message = err instanceof Error && err.message ? err.message : 'The change could not be saved.';
          toast(message, { tone: 'error' });
          if (err instanceof vault.VaultError && err.code === 'LOCKED' && vault.isUnlocked()) {
            // The stored vault changed under us (another tab): lock rather than risk overwriting it.
            lockRef.current('other-tab');
          }
          return false;
        }
        if (generation !== generationRef.current) return false;
        applyData(next, nextMeta);
        return true;
      };
      const result = chainRef.current.then(run, run);
      chainRef.current = result.catch(() => false);
      return result;
    },
    [toast, applyData],
  );

  // ------------------------------------------------------------------------------------------------
  // Screen transitions
  // ------------------------------------------------------------------------------------------------
  const resetSession = useCallback(() => {
    generationRef.current += 1;
    clearKeyCache();
    pendingCountersRef.current.clear();
    applyData([], null);
    setModal(null);
    setQuery('');
  }, [applyData]);

  const lock = useCallback(
    (/** @type {LockReason} */ reason = 'manual') => {
      if (screenRef.current !== 'unlocked') return;
      vault.lock();
      // Drops accounts (state + refs), the HMAC key cache and every open dialog. Closing dialogs
      // unmounts them, which wipes QR canvases, revokes object URLs and stops the camera.
      resetSession();
      setRestoreOpen(false);
      setLockReason(reason);
      setScreen('locked');
    },
    [resetSession, setScreen],
  );
  lockRef.current = lock;

  const enterUnlocked = useCallback(
    (/** @type {{ accounts: object[], meta: object }} */ payload) => {
      generationRef.current += 1;
      clearKeyCache();
      applyData(payload.accounts, payload.meta);
      setModal(null);
      setQuery('');
      setRestoreOpen(false);
      setLockReason(null);
      setWelcomeNotice('');
      setScreen('unlocked');
    },
    [applyData, setScreen],
  );

  const startDemo = useCallback(() => {
    const now = Date.now();
    generationRef.current += 1;
    clearKeyCache();
    applyData(makeDemoAccounts(now), { createdAt: now, lastBackupAt: null, updatedAt: now });
    setModal(null);
    setQuery('');
    setRestoreOpen(false);
    setWelcomeNotice('');
    setScreen('demo');
  }, [applyData, setScreen]);

  const restoreSavedPrefs = useCallback(() => {
    const saved = loadPrefs();
    prefsRef.current = saved;
    setPrefs(saved);
    applyTheme(saved.theme);
    blurredRef.current = saved.privacyBlur;
    setBlurredState(saved.privacyBlur);
  }, []);

  const exitDemo = useCallback(() => {
    resetSession();
    // Preferences changed during the demo were never saved: go back to the stored ones.
    restoreSavedPrefs();
    setScreen('welcome');
  }, [resetSession, restoreSavedPrefs, setScreen]);

  const startCreateVault = useCallback(() => {
    if (screenRef.current === 'demo') {
      createOriginRef.current = 'demo';
      setCarryOver(accountsRef.current.filter((account) => !account.demoSample));
    } else {
      createOriginRef.current = 'welcome';
      setCarryOver([]);
    }
    setModal(null);
    setRestoreOpen(false);
    setScreen('create');
  }, [setScreen]);

  const cancelCreate = useCallback(() => {
    // Back to the demo with the same accounts (they were kept in state), or to the welcome screen.
    setScreen(createOriginRef.current === 'demo' && metaRef.current ? 'demo' : 'welcome');
  }, [setScreen]);

  const onVaultCreated = useCallback(
    (/** @type {{ accounts: object[], meta: object }} */ payload) => {
      const fromDemo = createOriginRef.current === 'demo';
      enterUnlocked(payload);
      setCarryOver([]);
      // Leaving the demo for a real vault: keep the preferences chosen during the demo.
      if (fromDemo) savePrefs(prefsRef.current);
      toast('Encrypted vault created', { tone: 'success', duration: 3000 });
    },
    [enterUnlocked, toast],
  );

  const onUnlockInstead = useCallback(() => {
    const target = screenForVault(vault.inspectVault());
    resetSession();
    setCarryOver([]);
    setDamagedMessage(target.damagedMessage);
    setLockReason(target.screen === 'locked' ? 'created-elsewhere' : null);
    setScreen(target.screen);
  }, [resetSession, setScreen]);

  const onErased = useCallback(() => {
    resetSession();
    setLockReason(null);
    setDamagedMessage('');
    setWelcomeNotice('The vault was erased from this browser.');
    setScreen('welcome');
  }, [resetSession, setScreen]);

  // ------------------------------------------------------------------------------------------------
  // Actions (stable identities)
  // ------------------------------------------------------------------------------------------------
  const openModal = useCallback((/** @type {string} */ type, /** @type {object} */ props = {}) => {
    setModal({ type, props: props || {} });
  }, []);
  const closeModal = useCallback(() => setModal(null), []);

  const addAccounts = useCallback(
    async (/** @type {object[]} */ list) => {
      if (!Array.isArray(list) || list.length === 0) return true;
      const ok = await commit((previous) => [...previous, ...list]);
      if (ok) {
        const demo = screenRef.current === 'demo';
        const base = list.length === 1 ? 'Account added' : `${list.length} accounts added`;
        toast(demo ? `${base} (demo — not saved)` : base, { tone: 'success', duration: demo ? 3000 : 2000 });
      }
      return ok;
    },
    [commit, toast],
  );

  const updateAccount = useCallback(
    (/** @type {string} */ id, /** @type {object} */ patch) =>
      commit((previous) => {
        const index = previous.findIndex((account) => account.id === id);
        if (index < 0) throw new Error('That account no longer exists.');
        const current = previous[index];
        const next = previous.slice();
        next[index] = { ...current, ...patch, id: current.id, createdAt: current.createdAt, updatedAt: bumpedTime(current.updatedAt) };
        return next;
      }),
    [commit],
  );

  const replaceAccount = useCallback(
    (/** @type {string} */ id, /** @type {any} */ draft) =>
      commit((previous) => {
        const index = previous.findIndex((account) => account.id === id);
        if (index < 0) throw new Error('That account no longer exists.');
        const current = previous[index];
        const next = previous.slice();
        next[index] = {
          ...current,
          type: draft.type,
          issuer: draft.issuer,
          name: draft.name,
          secret: draft.secret,
          algorithm: draft.algorithm,
          digits: draft.digits,
          period: draft.type === 'totp' ? draft.period : 30,
          counter: draft.type === 'hotp' ? draft.counter : 0,
          updatedAt: bumpedTime(current.updatedAt),
        };
        return next;
      }),
    [commit],
  );

  const deleteAccount = useCallback(
    (/** @type {string} */ id) =>
      commit((previous) => {
        if (!previous.some((account) => account.id === id)) return previous;
        return previous.filter((account) => account.id !== id);
      }),
    [commit],
  );

  const togglePin = useCallback(
    (/** @type {string} */ id) =>
      commit((previous) => {
        const index = previous.findIndex((account) => account.id === id);
        if (index < 0) throw new Error('That account no longer exists.');
        const current = previous[index];
        const next = previous.slice();
        next[index] = { ...current, pinned: !current.pinned, updatedAt: bumpedTime(current.updatedAt) };
        return next;
      }),
    [commit],
  );

  const incrementCounter = useCallback(
    async (/** @type {string} */ id) => {
      const pending = pendingCountersRef.current;
      if (pending.has(id)) return false;
      pending.add(id);
      try {
        return await commit((previous) => {
          const index = previous.findIndex((account) => account.id === id);
          if (index < 0) throw new Error('That account no longer exists.');
          const current = previous[index];
          if (current.type !== 'hotp') return previous;
          if (!Number.isSafeInteger(current.counter + 1)) throw new Error('The counter cannot go any higher.');
          const next = previous.slice();
          next[index] = { ...current, counter: current.counter + 1, updatedAt: bumpedTime(current.updatedAt) };
          return next;
        });
      } finally {
        pending.delete(id);
      }
    },
    [commit],
  );

  const exportBackupAction = useCallback(async () => {
    if (screenRef.current !== 'unlocked') {
      toast('Create an encrypted vault to make backups', { tone: 'info' });
      return false;
    }
    /** @type {{ filename: string, json: string }} */
    let file;
    try {
      file = vault.exportBackup();
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : 'The backup could not be created.', { tone: 'error' });
      return false;
    }
    if (!downloadText(file.filename, file.json)) {
      toast('The backup could not be downloaded. Allow downloads for this page and try again.', { tone: 'error' });
      return false;
    }
    // Record the time only once the download has started, so a failed download never hides the
    // backup reminder. The file itself is the stored envelope, encrypted as always.
    const recorded = await commit((list) => list, { lastBackupAt: Date.now() });
    toast(
      recorded
        ? 'Encrypted backup downloaded'
        : 'Encrypted backup downloaded, but the backup time could not be recorded.',
      { tone: recorded ? 'success' : 'info', duration: 3000 },
    );
    return true;
  }, [commit, toast]);

  const replaceVault = useCallback(
    (/** @type {{ accounts: object[], meta: object }} */ payload) => {
      // vault.createVault(..., { overwrite: true }) already holds the new key; queued commits made
      // for the previous vault are dropped by the generation bump.
      generationRef.current += 1;
      clearKeyCache();
      pendingCountersRef.current.clear();
      applyData(payload.accounts, payload.meta);
    },
    [applyData],
  );

  const getPayload = useCallback(() => ({ schema: 1, accounts: accountsRef.current, meta: metaRef.current }), []);

  const actions = useMemo(
    () => ({
      addAccounts,
      updateAccount,
      replaceAccount,
      deleteAccount,
      togglePin,
      incrementCounter,
      exportBackup: exportBackupAction,
      replaceVault,
      lock,
      openModal,
      closeModal,
      startCreateVault,
    }),
    [
      addAccounts,
      updateAccount,
      replaceAccount,
      deleteAccount,
      togglePin,
      incrementCounter,
      exportBackupAction,
      replaceVault,
      lock,
      openModal,
      closeModal,
      startCreateVault,
    ],
  );

  const mode = screen === 'unlocked' || screen === 'demo' ? screen : null;

  /** @type {AppContextValue|null} */
  const contextValue = useMemo(
    () =>
      mode
        ? {
            mode,
            accounts,
            meta,
            prefs,
            updatePrefs,
            blurred,
            setBlurred,
            toast,
            commit,
            getPayload,
            actions,
          }
        : null,
    [mode, accounts, meta, prefs, updatePrefs, blurred, setBlurred, toast, commit, getPayload, actions],
  );

  // ------------------------------------------------------------------------------------------------
  // Effects
  // ------------------------------------------------------------------------------------------------

  // Auto-lock after inactivity (unlocked only; re-armed at every unlock).
  useIdleLock({
    enabled: screen === 'unlocked',
    minutes: prefs.autoLockMinutes,
    onIdle: () => lock('idle'),
  });

  // Another tab changed or erased the vault.
  useEffect(
    () =>
      vault.onExternalChange(() => {
        const current = screenRef.current;
        if (current === 'unlocked') {
          lockRef.current('other-tab');
          return;
        }
        if (current !== 'welcome' && current !== 'locked' && current !== 'damaged' && current !== 'create') return;
        const target = screenForVault(vault.inspectVault());
        setDamagedMessage(target.damagedMessage);
        if (current === 'create') {
          if (target.screen === 'welcome') return; // still no vault: keep the form
          setLockReason(target.screen === 'locked' ? 'created-elsewhere' : null);
          setScreen(target.screen);
          return;
        }
        if (target.screen === current) return;
        if (target.screen === 'welcome') {
          setWelcomeNotice('The vault was erased in another tab.');
          setLockReason(null);
        } else if (target.screen === 'locked') {
          setLockReason(current === 'welcome' ? 'created-elsewhere' : null);
        }
        setScreen(target.screen);
      }),
    [setScreen],
  );

  // Service worker: register once; surface updates; never reload while unlocked.
  const swStartedRef = useRef(false);
  useEffect(() => {
    if (swStartedRef.current) return undefined;
    swStartedRef.current = true;
    registerServiceWorker({ onUpdateReady: (registration) => setUpdateRegistration(registration) });

    /** @type {ServiceWorkerContainer|null} */
    let container = null;
    try {
      container = import.meta.env.PROD && 'serviceWorker' in navigator ? navigator.serviceWorker : null;
    } catch {
      container = null;
    }
    if (!container) return undefined;
    let hadController = Boolean(container.controller);
    const onControllerChange = () => {
      if (!hadController) {
        // First install claiming this page: not an update.
        hadController = true;
        return;
      }
      if (applyingUpdateRef.current) return; // our own update: applyUpdate() reloads
      setUpdatedElsewhere(true);
    };
    container.addEventListener('controllerchange', onControllerChange);
    return undefined;
  }, []);

  const onApplyUpdate = useCallback(() => {
    applyingUpdateRef.current = true;
    if (screenRef.current === 'unlocked') lock('update');
    applyUpdate(updateRegistration);
  }, [lock, updateRegistration]);

  // Close a dialog whose account disappeared (deleted elsewhere, or the list was replaced).
  useEffect(() => {
    if (!modal || !modal.props || !modal.props.accountId) return;
    if (!accounts.some((account) => account.id === modal.props.accountId)) setModal(null);
  }, [modal, accounts]);

  // Entering the main screen: move focus to the account list (the previous screen is gone).
  useEffect(() => {
    if (screen !== 'unlocked' && screen !== 'demo') return undefined;
    const frame = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) mainRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [screen]);

  // Keyboard shortcuts (main screen only).
  useShortcuts(
    {
      lock: (event) => {
        if (screenRef.current !== 'unlocked') return;
        event.preventDefault();
        lock('manual');
      },
      blur: (event) => {
        event.preventDefault();
        setBlurred(!blurredRef.current);
      },
      search: (event) => {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      },
      add: (event) => {
        event.preventDefault();
        openModal('add');
      },
      help: (event) => {
        event.preventDefault();
        openModal('help');
      },
      escape: () => {
        setQuery((current) => (current ? '' : current));
      },
    },
    { enabled: screen === 'unlocked' || screen === 'demo', characterKeys: prefs.shortcutsEnabled },
  );

  // ------------------------------------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------------------------------------
  const updateAvailable = Boolean(updateRegistration) || updatedElsewhere;
  const updateBanner = updateAvailable ? (
    <UpdateBanner
      unlocked={screen === 'unlocked'}
      otherTab={!updateRegistration && updatedElsewhere}
      onApply={onApplyUpdate}
    />
  ) : null;

  const restoreOverlay = restoreOpen ? (
    <ImportBackupFlow mode="restore" onClose={() => setRestoreOpen(false)} onRestored={enterUnlocked} />
  ) : null;
  const aboutOverlay = aboutOpen ? <AboutModal onClose={() => setAboutOpen(false)} /> : null;

  if (screen === 'error') {
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <div role="alert" className="card w-full max-w-md p-6">
          <h1 className="text-lg font-semibold text-fg">PulseAuth could not start</h1>
          <p className="mt-2 text-sm text-muted">{boot.error || 'Start-up failed.'} Nothing was changed.</p>
          <button type="button" className="btn btn-primary mt-4 w-full" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  if (screen === 'unsupported') return <UnsupportedScreen />;

  if (screen === 'welcome') {
    return (
      <>
        <WelcomeScreen
          storageOk={storageOk}
          notice={welcomeNotice}
          onCreate={startCreateVault}
          onDemo={startDemo}
          onRestore={() => setRestoreOpen(true)}
          onAbout={() => setAboutOpen(true)}
          banner={updateBanner}
        />
        {restoreOverlay}
        {aboutOverlay}
      </>
    );
  }

  if (screen === 'create') {
    return (
      <CreateVaultScreen
        carryOver={carryOver}
        onCreated={onVaultCreated}
        onCancel={cancelCreate}
        onUnlockInstead={onUnlockInstead}
      />
    );
  }

  if (screen === 'locked') {
    return (
      <>
        <UnlockScreen
          lockReason={lockReason}
          onUnlocked={enterUnlocked}
          onRestore={() => setRestoreOpen(true)}
          onErased={onErased}
          onAbout={() => setAboutOpen(true)}
          banner={updateBanner}
        />
        {restoreOverlay}
        {aboutOverlay}
      </>
    );
  }

  if (screen === 'damaged') {
    return (
      <>
        <DamagedScreen
          message={damagedMessage}
          onRestore={() => setRestoreOpen(true)}
          onErased={onErased}
          onAbout={() => setAboutOpen(true)}
          banner={updateBanner}
        />
        {restoreOverlay}
        {aboutOverlay}
      </>
    );
  }

  // 'unlocked' | 'demo'
  const reminder = screen === 'unlocked' && accounts.length > 0 ? backupReminderKind(meta) : null;
  const showBackupBanner = Boolean(reminder) && backupDismissedFor !== (meta ? meta.updatedAt : null);
  const hasBanners = screen === 'demo' || updateAvailable || showBackupBanner;

  const onBannerBackup = async () => {
    setBackupBusy(true);
    try {
      await exportBackupAction();
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <AppContext.Provider value={contextValue}>
      <a
        href="#accounts"
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-card focus:px-4 focus:py-3 focus:text-sm focus:font-medium focus:text-fg focus:shadow-popover"
      >
        Skip to accounts
      </a>
      <Header
        mode={screen}
        query={query}
        onQueryChange={setQuery}
        searchRef={searchRef}
        blurred={blurred}
        onToggleBlur={() => setBlurred(!blurredRef.current)}
        onAdd={() => openModal('add')}
        onSettings={() => openModal('settings')}
        onLock={() => lock('manual')}
        onHelp={() => openModal('help')}
        onAbout={() => openModal('about')}
        shortcutsEnabled={prefs.shortcutsEnabled}
      />
      {hasBanners ? (
        <div className="px-safe">
          <div className="mx-auto w-full max-w-[1280px] space-y-3 px-4 pt-4 sm:px-6">
            {screen === 'demo' ? <DemoBanner onCreateVault={startCreateVault} onExit={exitDemo} /> : null}
            {updateBanner}
            {showBackupBanner && reminder ? (
              <BackupBanner
                kind={reminder}
                busy={backupBusy}
                onBackup={onBannerBackup}
                onDismiss={() => setBackupDismissedFor(meta ? meta.updatedAt : null)}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="px-safe pb-safe">
        <main
          id="accounts"
          ref={mainRef}
          tabIndex={-1}
          aria-label="Accounts"
          className="mx-auto w-full max-w-[1280px] px-4 pb-24 pt-4 focus:outline-none sm:px-6"
        >
          <h1 className="sr-only">{screen === 'demo' ? 'PulseAuth demo accounts' : 'Your accounts'}</h1>
          <AccountGrid accounts={accounts} query={query} />
        </main>
      </div>
      {renderModal(modal, accounts, closeModal)}
    </AppContext.Provider>
  );
}

/**
 * One dialog at a time, resolved from { type, props } (CONTRACT §6). Dialogs that need an account
 * render nothing when it no longer exists (an effect in App then clears the modal state).
 * @param {{ type: string, props: any }|null} modal
 * @param {object[]} accounts
 * @param {() => void} close
 */
function renderModal(modal, accounts, close) {
  if (!modal) return null;
  const props = modal.props || {};
  const account = props.accountId ? accounts.find((item) => item.id === props.accountId) || null : null;
  const key = `${modal.type}:${props.accountId || props.section || ''}`;
  switch (modal.type) {
    case 'add':
      return <AddAccountModal key={key} onClose={close} />;
    case 'edit':
      return account ? <EditAccountModal key={key} account={account} onClose={close} /> : null;
    case 'delete':
      return account ? <DeleteAccountDialog key={key} account={account} onClose={close} /> : null;
    case 'transfer':
      return account ? <TransferQrModal key={key} account={account} onClose={close} /> : null;
    case 'move':
      return <MoveAccountsModal key={key} onClose={close} />;
    case 'settings':
      return <SettingsModal key="settings" section={props.section} onClose={close} />;
    case 'about':
      return <AboutModal key={key} onClose={close} />;
    case 'help':
      return <ShortcutsHelp key={key} onClose={close} />;
    default:
      return null;
  }
}
