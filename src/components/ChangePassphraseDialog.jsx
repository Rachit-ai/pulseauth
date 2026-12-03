import { useEffect, useId, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import PasswordInput from './PasswordInput.jsx';
import StrengthMeter from './StrengthMeter.jsx';
import Spinner from './Spinner.jsx';
import { AlertTriangle, Check, Download } from './Icons.jsx';
import { useApp } from './AppContext.js';
import { VaultError, changePassphrase, isUnlocked } from '../lib/vault.js';
import { MIN_PASSPHRASE_LENGTH, scorePassphrase } from '../lib/strength.js';

/**
 * Change master passphrase (spec §7): verify the current passphrase → validate the new one (same
 * rules as Create: ≥ 10 characters and at least "Fair") → vault.changePassphrase() re-encrypts the
 * latest payload under a key from a fresh salt and IV → on success the fields are cleared and the
 * user is prompted to download a new backup, because older backups still need the old passphrase.
 *
 * - PBKDF2 runs twice (verify + derive), so the form is disabled and the Modal is `busy` while
 *   "Deriving key…" shows.
 * - BAD_PASSPHRASE → "Incorrect passphrase" on the current field (which is cleared).
 * - LOCKED while the vault is still unlocked means the stored vault was changed by another tab:
 *   like the shell does for a failed save, this toasts the error and locks with 'other-tab'.
 * - Any other failure (storage full or disabled, …) shows its plain-language message; the vault
 *   writes the new envelope with one setItem at the very end, so a failure never changes anything.
 * - Passphrase strings live only in this component's state and are cleared after use (best-effort:
 *   JavaScript cannot wipe strings).
 *
 * Needs AppContext (unlocked mode): getPayload, actions.exportBackup, actions.lock, toast.
 *
 * @param {{ onClose: () => void }} props
 */

/** @typedef {'current'|'next'|'confirm'} FieldName */
/** @typedef {{ current: string, next: string, confirm: string }} Values */

/** @type {FieldName[]} */
const FIELDS = ['current', 'next', 'confirm'];

/**
 * @param {Values} values
 * @returns {Partial<Record<FieldName, string>>}
 */
function validate({ current, next, confirm }) {
  /** @type {Partial<Record<FieldName, string>>} */
  const errors = {};
  if (!current) errors.current = 'Enter your current passphrase.';

  if (!next) {
    errors.next = 'Enter a new passphrase.';
  } else if (next.length < MIN_PASSPHRASE_LENGTH) {
    errors.next = `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  } else if (!scorePassphrase(next).acceptable) {
    errors.next = 'This passphrase is too easy to guess. Make it longer, for example a few unrelated words.';
  } else if (current && next.normalize('NFKC') === current.normalize('NFKC')) {
    // The vault NFKC-normalizes before PBKDF2, so these would derive the very same key.
    errors.next = 'Choose a passphrase that is different from the current one.';
  }

  if (!confirm) errors.confirm = 'Enter the new passphrase again.';
  else if (confirm !== next) errors.confirm = "Passphrases don't match.";
  return errors;
}

export default function ChangePassphraseDialog({ onClose }) {
  const { getPayload, actions, toast } = useApp();
  const reactId = useId();
  const baseId = `change-pass-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const formId = `${baseId}-form`;
  const meterId = `${baseId}-meter`;

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  /** Field errors appear after the first submit attempt and then follow every keystroke. */
  const [attempted, setAttempted] = useState(false);
  const [wrongCurrent, setWrongCurrent] = useState(false);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState(/** @type {null|'ok'|'failed'} */ (null));
  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState(
    /** @type {{ target: FieldName|'download', n: number }|null} */ (null),
  );

  const currentRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const nextRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const confirmRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const downloadRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Focus moves only after the re-render that re-enables the fieldset (a disabled input can't
  // take focus).
  useEffect(() => {
    if (!focusRequest || busy) return;
    const refs = { current: currentRef, next: nextRef, confirm: confirmRef, download: downloadRef };
    refs[focusRequest.target]?.current?.focus();
  }, [focusRequest, busy]);

  /** @param {FieldName|'download'} target */
  const requestFocus = (target) => setFocusRequest((prev) => ({ target, n: (prev ? prev.n : 0) + 1 }));

  const validation = attempted ? validate({ current, next, confirm }) : {};
  const currentError = wrongCurrent ? 'Incorrect passphrase' : validation.current;

  /** @param {unknown} err */
  const handleFailure = (err) => {
    if (err instanceof VaultError) {
      if (err.code === 'BAD_PASSPHRASE') {
        setCurrent('');
        setWrongCurrent(true);
        requestFocus('current');
        return;
      }
      if (err.code === 'LOCKED' && isUnlocked()) {
        // The stored vault no longer matches what this tab wrote: another tab changed it.
        toast(err.message, { tone: 'error' });
        actions.lock('other-tab');
        return;
      }
      setFormError(err.message);
      return;
    }
    setFormError('Something went wrong, so nothing was changed. Try again.');
  };

  /** @param {import('react').FormEvent} event */
  const onSubmit = async (event) => {
    event.preventDefault();
    if (busy || done) return;
    const values = { current, next, confirm };
    const errors = validate(values);
    setAttempted(true);
    setWrongCurrent(false);
    setFormError('');
    const firstInvalid = FIELDS.find((field) => errors[field]);
    if (firstInvalid) {
      requestFocus(firstInvalid);
      return;
    }

    setBusy(true);
    setAnnouncement('Deriving key…');
    try {
      await changePassphrase(values.current, values.next, getPayload());
    } catch (err) {
      if (!mountedRef.current) return;
      setBusy(false);
      setAnnouncement('');
      handleFailure(err);
      return;
    }
    if (!mountedRef.current) return;
    // Success: forget every passphrase string right away.
    setCurrent('');
    setNext('');
    setConfirm('');
    setAttempted(false);
    setBusy(false);
    setDone(true);
    setAnnouncement('Passphrase changed. Download a new backup now: older backups still need your old passphrase.');
    requestFocus('download');
  };

  const onDownload = async () => {
    if (exporting) return;
    setExporting(true);
    setExportResult(null);
    let ok = false;
    try {
      ok = (await actions.exportBackup()) === true;
    } catch {
      ok = false;
    }
    if (!mountedRef.current) return;
    setExporting(false);
    setExportResult(ok ? 'ok' : 'failed');
    setAnnouncement(ok ? 'Backup downloaded.' : 'The backup could not be downloaded.');
  };

  const footer = done ? (
    <>
      <button type="button" className="btn btn-secondary" onClick={onClose}>
        Done
      </button>
      <button
        ref={downloadRef}
        type="button"
        className="btn btn-primary"
        onClick={onDownload}
        aria-disabled={exporting ? 'true' : undefined}
      >
        {exporting ? <Spinner /> : <Download className="h-4 w-4" />}
        Download backup
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button
        type="submit"
        form={formId}
        className="btn btn-primary"
        aria-disabled={busy ? 'true' : undefined}
      >
        {busy ? (
          <>
            <Spinner />
            Deriving key…
          </>
        ) : (
          'Change passphrase'
        )}
      </button>
    </>
  );

  return (
    <Modal
      title="Change master passphrase"
      onClose={onClose}
      busy={busy}
      initialFocusRef={currentRef}
      footer={footer}
    >
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {done ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-accent/40 bg-accent/10 p-4">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
            <div className="min-w-0">
              <p className="font-semibold text-fg">Passphrase changed.</p>
              <p className="mt-1 text-sm text-muted">
                Download a new backup now: older backups still need your old passphrase.
              </p>
            </div>
          </div>
          {exportResult === 'ok' ? (
            <p className="flex items-center gap-2 text-sm text-fg">
              <Check className="h-4 w-4 shrink-0 text-accent" />
              Backup downloaded. Keep it somewhere other than this device.
            </p>
          ) : null}
          {exportResult === 'failed' ? (
            <p className="field-error">
              <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
              <span>The backup could not be downloaded. Try again, or later from Settings → Backup.</span>
            </p>
          ) : null}
        </div>
      ) : (
        <form id={formId} noValidate onSubmit={onSubmit} className="space-y-4">
          <p className="text-sm text-muted">
            Your vault is re-encrypted with a key derived from the new passphrase. A forgotten passphrase
            cannot be recovered, so choose one you will remember.
          </p>

          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <PasswordInput
              ref={currentRef}
              id={`${baseId}-current`}
              label="Current passphrase"
              autoComplete="current-password"
              value={current}
              onChange={(value) => {
                setCurrent(value);
                if (wrongCurrent) setWrongCurrent(false);
              }}
              error={currentError}
              required
            />

            <div className="space-y-2">
              <PasswordInput
                ref={nextRef}
                id={`${baseId}-next`}
                label="New passphrase"
                autoComplete="new-password"
                value={next}
                onChange={setNext}
                error={validation.next}
                hint={`At least ${MIN_PASSPHRASE_LENGTH} characters. A few unrelated words work well.`}
                aria-describedby={meterId}
                required
              />
              <StrengthMeter password={next} id={meterId} />
            </div>

            <PasswordInput
              ref={confirmRef}
              id={`${baseId}-confirm`}
              label="Confirm new passphrase"
              autoComplete="new-password"
              value={confirm}
              onChange={setConfirm}
              error={validation.confirm}
              required
            />
          </fieldset>

          {formError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-fg"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              <div className="min-w-0">
                <p className="font-semibold">Passphrase not changed</p>
                <p className="mt-0.5 text-muted">{formError}</p>
              </div>
            </div>
          ) : null}
        </form>
      )}
    </Modal>
  );
}
