import { useEffect, useId, useRef, useState } from 'react';
import ScreenLayout from './ScreenLayout.jsx';
import PasswordInput from '../PasswordInput.jsx';
import StrengthMeter from '../StrengthMeter.jsx';
import Spinner from '../Spinner.jsx';
import { AlertTriangle } from '../Icons.jsx';
import { createVault, emptyPayload, VaultError } from '../../lib/vault.js';
import { createAccount } from '../../lib/accounts.js';
import { MIN_PASSPHRASE_LENGTH, scorePassphrase } from '../../lib/strength.js';

/**
 * Create the encrypted vault (spec §4.2). Validation is inline and field-level; the slow PBKDF2
 * derivation shows "Deriving key…" with every control disabled. Both passphrase fields are
 * cleared from state as soon as the attempt finishes.
 *
 * @param {{
 *   carryOver?: object[],
 *   onCreated: (payload: object) => void,
 *   onCancel: () => void,
 *   onUnlockInstead: () => void,
 * }} props
 */
export default function CreateVaultScreen({ carryOver = [], onCreated, onCancel, onUnlockInstead }) {
  const baseId = `create-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [bringOver, setBringOver] = useState(true);
  const [touched, setTouched] = useState({ passphrase: false, confirm: false, ack: false });
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState(/** @type {{ text: string, exists?: boolean }|null} */ (null));
  const mounted = useRef(true);
  const passRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const confirmRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const ackRef = useRef(/** @type {HTMLInputElement|null} */ (null));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const strength = scorePassphrase(passphrase);
  const passphraseError = !strength.acceptable
    ? passphrase.length < MIN_PASSPHRASE_LENGTH
      ? `Use at least ${MIN_PASSPHRASE_LENGTH} characters${passphrase.length ? ` (${passphrase.length} so far)` : ''}.`
      : `This passphrase is too easy to guess (${strength.label}). ${strength.hints[0] || 'Add more words or characters.'}`
    : '';
  const confirmError = confirm !== passphrase || !confirm ? (confirm ? "The passphrases don't match." : 'Type the passphrase again.') : '';
  const ackError = acknowledged ? '' : 'Confirm that you understand the passphrase cannot be recovered.';

  const show = (/** @type {'passphrase'|'confirm'|'ack'} */ field) => submitted || touched[field];
  const carryCount = carryOver.length;

  /** @param {import('react').FormEvent} event */
  const onSubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setFormError(null);
    if (passphraseError) {
      passRef.current?.focus();
      return;
    }
    if (confirmError) {
      confirmRef.current?.focus();
      return;
    }
    if (ackError) {
      ackRef.current?.focus();
      return;
    }

    setBusy(true);
    const now = Date.now();
    const payload = emptyPayload(now);
    if (carryCount > 0 && bringOver) {
      payload.accounts = carryOver.map((account) => ({ ...createAccount(account, now), pinned: !!account.pinned }));
    }
    const secret = passphrase;
    try {
      const saved = await createVault(secret, payload);
      if (!mounted.current) return;
      setPassphrase('');
      setConfirm('');
      setBusy(false);
      onCreated(saved);
    } catch (err) {
      if (!mounted.current) return;
      setBusy(false);
      setPassphrase('');
      setConfirm('');
      setSubmitted(false);
      setTouched({ passphrase: false, confirm: false, ack: true });
      if (err instanceof VaultError && err.code === 'EXISTS') {
        setFormError({ text: 'A vault was created in another tab. Unlock it instead.', exists: true });
      } else if (err instanceof VaultError) {
        setFormError({ text: err.message });
      } else {
        setFormError({ text: 'The vault could not be created. Nothing was saved.' });
      }
    }
  };

  const ackErrorId = `${baseId}-ack-error`;
  const strengthId = `${baseId}-strength`;

  return (
    <ScreenLayout>
      <form onSubmit={onSubmit} noValidate aria-busy={busy}>
        <h1 className="text-xl font-semibold text-fg">Create your encrypted vault</h1>
        <p className="mt-2 text-sm text-muted">
          Choose a master passphrase. It encrypts your accounts on this device and is never stored or sent anywhere. A
          few unrelated words make a passphrase that is strong and easy to remember.
        </p>

        <fieldset disabled={busy} className="mt-6 space-y-5">
          <div className="space-y-2">
            <PasswordInput
              ref={passRef}
              id={`${baseId}-pass`}
              label="Master passphrase"
              value={passphrase}
              onChange={setPassphrase}
              autoComplete="new-password"
              autoFocus
              required
              aria-describedby={strengthId}
              onBlur={() => setTouched((t) => ({ ...t, passphrase: true }))}
              error={show('passphrase') && passphraseError ? passphraseError : undefined}
            />
            <StrengthMeter password={passphrase} id={strengthId} />
          </div>

          <PasswordInput
            ref={confirmRef}
            id={`${baseId}-confirm`}
            label="Confirm passphrase"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
            required
            onBlur={() => setTouched((t) => ({ ...t, confirm: true }))}
            error={show('confirm') && confirmError ? confirmError : undefined}
          />

          <div className="space-y-1.5">
            <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-fg">
              <input
                ref={ackRef}
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0 accent-accent"
                checked={acknowledged}
                onChange={(event) => {
                  setAcknowledged(event.target.checked);
                  setTouched((t) => ({ ...t, ack: true }));
                }}
                aria-invalid={show('ack') && !!ackError}
                aria-describedby={show('ack') && ackError ? ackErrorId : undefined}
                required
              />
              <span>I understand a forgotten passphrase cannot be recovered</span>
            </label>
            {show('ack') && ackError ? (
              <p id={ackErrorId} className="field-error">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {ackError}
              </p>
            ) : null}
          </div>

          {carryCount > 0 ? (
            <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-line bg-elev px-3 py-2.5 text-sm text-fg">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0 accent-accent"
                checked={bringOver}
                onChange={(event) => setBringOver(event.target.checked)}
              />
              <span>
                Bring over the {carryCount === 1 ? 'account' : `${carryCount} accounts`} you added in demo mode
                <span className="mt-0.5 block text-xs text-muted">The sample accounts are never carried over.</span>
              </span>
            </label>
          ) : null}
        </fieldset>

        {formError ? (
          <div role="alert" className="mt-5 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-fg">
            <p className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              <span>{formError.text}</span>
            </p>
            {formError.exists ? (
              <button type="button" className="btn btn-secondary mt-3 w-full" onClick={onUnlockInstead}>
                Unlock instead
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="mt-6 flex flex-col gap-2">
          <button type="submit" className="btn btn-primary w-full" disabled={busy}>
            {busy ? (
              <>
                <Spinner className="h-4 w-4" />
                Deriving key…
              </>
            ) : (
              'Create vault'
            )}
          </button>
          <button type="button" className="btn btn-ghost w-full" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
        {busy ? (
          <p className="sr-only" role="status">
            Deriving key…
          </p>
        ) : null}
      </form>
    </ScreenLayout>
  );
}
