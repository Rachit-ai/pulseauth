import { useEffect, useId, useRef, useState } from 'react';
import ScreenLayout from './ScreenLayout.jsx';
import EraseVaultPanel from './EraseVaultPanel.jsx';
import PasswordInput from '../PasswordInput.jsx';
import Spinner from '../Spinner.jsx';
import { Notice } from '../Banners.jsx';
import { ChevronDown, Unlock } from '../Icons.jsx';
import { GENERIC_UNLOCK_ERROR, unlock, VaultError } from '../../lib/vault.js';

/**
 * Failed attempts in this page session. Module-level on purpose: it survives the screen being
 * unmounted and remounted (lock → unlock screen again), but not a reload, and is never stored.
 * It only slows down guessing through this UI; the real protection is PBKDF2 (spec §4.3).
 */
let failedAttempts = 0;
/** Date.now() until which the Unlock button stays disabled. */
let cooldownUntil = 0;

/** @param {number} failures */
export function cooldownSeconds(failures) {
  if (failures <= 0) return 0;
  return Math.min(30, 2 ** (failures - 1));
}

const LOCK_NOTICES = {
  idle: 'Locked after inactivity.',
  'other-tab': 'Locked because PulseAuth was changed in another tab. Unlock to load the latest data.',
  update: 'Locked to install an update.',
  manual: 'Vault locked.',
  'created-elsewhere': 'A vault was created in another tab. Unlock it with the passphrase chosen there.',
};

/**
 * @param {{
 *   lockReason?: 'manual'|'idle'|'other-tab'|'update'|null,
 *   onUnlocked: (payload: object) => void,
 *   onRestore: () => void,
 *   onErased: () => void,
 *   onAbout: () => void,
 *   banner?: import('react').ReactNode,
 * }} props
 */
export default function UnlockScreen({ lockReason, onUnlocked, onRestore, onErased, onAbout, banner }) {
  const baseId = `unlock-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(true);
  const inputRef = useRef(/** @type {HTMLInputElement|null} */ (null));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const waitMs = Math.max(0, cooldownUntil - now);
  const waitSeconds = Math.ceil(waitMs / 1000);
  const coolingDown = waitMs > 0;

  // Tick only while a cooldown is running.
  useEffect(() => {
    if (!coolingDown) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [coolingDown]);

  // Give focus back to the field when the cooldown ends.
  const wasCooling = useRef(false);
  useEffect(() => {
    if (wasCooling.current && !coolingDown) inputRef.current?.focus();
    wasCooling.current = coolingDown;
  }, [coolingDown]);

  /** @param {import('react').FormEvent} event */
  const onSubmit = async (event) => {
    event.preventDefault();
    if (busy || coolingDown || !passphrase) return;
    setBusy(true);
    setError('');
    const attempt = passphrase;
    setPassphrase('');
    try {
      const payload = await unlock(attempt);
      failedAttempts = 0;
      cooldownUntil = 0;
      if (!mounted.current) return;
      setBusy(false);
      onUnlocked(payload);
    } catch (err) {
      if (!mounted.current) return;
      setBusy(false);
      if (err instanceof VaultError && err.code === 'UNSUPPORTED_VERSION') {
        setUnsupported(true);
        setError(err.message);
        return;
      }
      if (err instanceof VaultError && (err.code === 'LOCKED' || err.code === 'STORAGE' || err.code === 'NO_VAULT')) {
        setError(err.message);
        return;
      }
      failedAttempts += 1;
      cooldownUntil = Date.now() + cooldownSeconds(failedAttempts) * 1000;
      setNow(Date.now());
      setError(err instanceof VaultError ? err.message : GENERIC_UNLOCK_ERROR);
      // Focus returns to the field (after the cooldown it is enabled again).
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const notice = lockReason ? LOCK_NOTICES[lockReason] : '';
  // The countdown itself lives on the button; the error text stays stable so it is not re-read.
  const errorText = error
    ? `${error.endsWith('.') ? error : `${error}.`}${coolingDown ? ' Wait a moment before trying again.' : ''}`
    : '';

  return (
    <ScreenLayout onAbout={onAbout} top={banner}>
      <form onSubmit={onSubmit} noValidate aria-busy={busy}>
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
            <Unlock className="h-5 w-5" />
          </span>
          <h1 className="text-xl font-semibold text-fg">Unlock PulseAuth</h1>
        </div>

        {notice ? (
          <div className="mt-5">
            <Notice>{notice}</Notice>
          </div>
        ) : null}

        <div className="mt-5">
          <PasswordInput
            ref={inputRef}
            id={`${baseId}-pass`}
            label="Master passphrase"
            value={passphrase}
            onChange={(value) => {
              setPassphrase(value);
            }}
            autoComplete="current-password"
            autoFocus
            required
            disabled={busy}
            error={errorText || undefined}
          />
        </div>

        <button type="submit" className="btn btn-primary mt-4 w-full" disabled={busy || coolingDown || !passphrase}>
          {busy ? (
            <>
              <Spinner className="h-4 w-4" />
              Deriving key…
            </>
          ) : coolingDown ? (
            `Try again in ${waitSeconds} s`
          ) : (
            'Unlock'
          )}
        </button>
        {busy ? (
          <p className="sr-only" role="status">
            Deriving key…
          </p>
        ) : null}
      </form>

      {unsupported ? (
        <div className="mt-5 space-y-3">
          <p className="text-sm text-muted">
            Open it with the newer version of PulseAuth, or restore a backup made with this version.
          </p>
          <button type="button" className="btn btn-secondary w-full" onClick={onRestore}>
            Import backup
          </button>
        </div>
      ) : null}

      <div className="mt-6 border-t border-line pt-4">
        <button
          type="button"
          className="btn btn-ghost -mx-2 px-2"
          aria-expanded={forgotOpen}
          aria-controls={`${baseId}-forgot`}
          onClick={() => setForgotOpen((open) => !open)}
        >
          Forgot passphrase?
          <ChevronDown className={`h-4 w-4 transition-transform ${forgotOpen ? 'rotate-180' : ''}`} />
        </button>
        <div id={`${baseId}-forgot`} hidden={!forgotOpen} className="mt-3 space-y-4">
          <p className="text-sm text-muted">
            There is no recovery: PulseAuth never stores your passphrase and has no server that could reset it.
          </p>
          <button type="button" className="btn btn-secondary w-full" onClick={onRestore}>
            Import backup
          </button>
          <EraseVaultPanel onErased={onErased} />
        </div>
      </div>
    </ScreenLayout>
  );
}
