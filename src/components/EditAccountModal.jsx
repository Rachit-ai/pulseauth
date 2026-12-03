import { useEffect, useId, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import Spinner from './Spinner.jsx';
import { AlertTriangle, Key } from './Icons.jsx';
import { useApp } from './AppContext.js';
import { accountLabel } from '../lib/accounts.js';
import { MAX_LABEL_LENGTH } from '../lib/otpauth.js';

/**
 * Edit account (spec §6: "Edit issuer/name"; HOTP: "The counter is editable under Edit for
 * re-sync").
 *
 * - Issuer and Account name (each ≤ 256 characters, at least one required) and, for HOTP, the
 *   counter (whole number ≥ 0). Errors appear inline after the first Save attempt, are linked
 *   with aria-describedby + aria-invalid, and Save moves focus to the first invalid field.
 * - The secret key (and with it type, algorithm, digits and period) cannot be edited: delete the
 *   account and add it again.
 * - Save → actions.updateAccount(id, { issuer, name[, counter] }). Only when it resolved true:
 *   toast "Saved" (demo mode: "Changes applied (demo — not saved)", since demo never saves) and
 *   close. false = the app already showed the error; the dialog stays open with an inline note.
 *   Nothing changed → just close, no write.
 * - While saving: Save is aria-disabled (it keeps focus), the fields are read-only, Cancel is
 *   disabled and the Modal is busy (no Escape / backdrop close).
 * - After the dialog closes, focus returns to the card's menu button (Modal). A new issuer or
 *   name can move the card in the sorted grid, so the card is then scrolled into view for
 *   keyboard users.
 */

/** AccountGrid's list items (its list has this fixed id). */
const CARD_ITEM_SELECTOR = '#pa-account-list > li';
const MAX_WAIT_FRAMES = 20;

/** @typedef {{ labels?: string, issuer?: string, name?: string, counter?: string }} EditErrors */

/**
 * @param {{ issuer: string, name: string, counter: string }} values
 * @param {boolean} isHotp
 * @returns {EditErrors}
 */
function validate(values, isHotp) {
  /** @type {EditErrors} */
  const errors = {};
  const issuer = values.issuer.trim();
  const name = values.name.trim();
  if (!issuer && !name) errors.labels = 'Enter an issuer or an account name.';
  if (issuer.length > MAX_LABEL_LENGTH) errors.issuer = `Issuer must be ${MAX_LABEL_LENGTH} characters or fewer.`;
  if (name.length > MAX_LABEL_LENGTH) errors.name = `Account name must be ${MAX_LABEL_LENGTH} characters or fewer.`;
  if (isHotp) {
    const text = values.counter.trim();
    if (text === '') errors.counter = 'Enter the counter: a whole number, 0 or higher.';
    else if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
      errors.counter = 'Counter must be a whole number, 0 or higher.';
    }
  }
  return errors;
}

/**
 * Once the dialog has gone, scroll the card that got focus back into view (keyboard focus only;
 * the Modal restores focus with preventScroll).
 * @param {number} [attempt]
 */
function keepFocusedCardInView(attempt = 0) {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
  window.requestAnimationFrame(() => {
    if (document.querySelector('[aria-modal="true"]')) {
      if (attempt < MAX_WAIT_FRAMES) keepFocusedCardInView(attempt + 1);
      return;
    }
    const active = document.activeElement;
    const item = active && typeof active.closest === 'function' ? active.closest(CARD_ITEM_SELECTOR) : null;
    if (!item) return;
    let keyboard = true;
    try {
      keyboard = active.matches(':focus-visible');
    } catch {
      keyboard = true;
    }
    if (keyboard) item.scrollIntoView({ block: 'nearest' });
  });
}

/** @param {{ id: string, children: import('react').ReactNode }} props */
function FieldError({ id, children }) {
  return (
    <p id={id} className="field-error">
      <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** @param {...(string|false|null|undefined)} ids */
function describedBy(...ids) {
  return ids.filter(Boolean).join(' ') || undefined;
}

/**
 * @param {{ account: import('../lib/accounts.js').Account, onClose: () => void }} props
 */
export default function EditAccountModal({ account, onClose }) {
  const { actions, toast, mode } = useApp();
  const reactId = useId();
  const baseId = `edit-account-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const formId = `${baseId}-form`;
  const issuerId = `${baseId}-issuer`;
  const nameId = `${baseId}-name`;
  const counterId = `${baseId}-counter`;

  const isHotp = account?.type === 'hotp';
  const [issuer, setIssuer] = useState(() => String(account?.issuer ?? ''));
  const [name, setName] = useState(() => String(account?.name ?? ''));
  const [counter, setCounter] = useState(() => String(account?.counter ?? 0));
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const issuerRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const nameRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const counterRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const savingRef = useRef(false);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!account) return null;

  /** @type {EditErrors} */
  const errors = attempted ? validate({ issuer, name, counter }, isHotp) : {};
  const labelsErrorId = errors.labels ? `${baseId}-labels-error` : undefined;
  const issuerErrorId = errors.issuer ? `${issuerId}-error` : undefined;
  const nameErrorId = errors.name ? `${nameId}-error` : undefined;
  const counterErrorId = errors.counter ? `${counterId}-error` : undefined;
  const issuerInvalid = Boolean(errors.labels || errors.issuer);
  const nameInvalid = Boolean(errors.labels || errors.name);

  /** @param {import('react').FormEvent} event */
  const onSubmit = async (event) => {
    event.preventDefault();
    if (savingRef.current) return;
    const found = validate({ issuer, name, counter }, isHotp);
    setAttempted(true);
    setSaveFailed(false);
    if (found.labels || found.issuer) {
      issuerRef.current?.focus();
      return;
    }
    if (found.name) {
      nameRef.current?.focus();
      return;
    }
    if (found.counter) {
      counterRef.current?.focus();
      return;
    }

    /** @type {{ issuer: string, name: string, counter?: number }} */
    const patch = { issuer: issuer.trim(), name: name.trim() };
    if (isHotp) patch.counter = Number(counter.trim());
    const unchanged =
      patch.issuer === account.issuer &&
      patch.name === account.name &&
      (!isHotp || patch.counter === account.counter);
    if (unchanged) {
      onClose();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    let ok = false;
    try {
      ok = (await actions.updateAccount(account.id, patch)) === true;
    } catch {
      ok = false;
    }
    savingRef.current = false;

    if (ok) {
      toast(mode === 'demo' ? 'Changes applied (demo — not saved)' : 'Saved', { tone: 'success' });
      if (mountedRef.current) onClose();
      keepFocusedCardInView();
      return;
    }
    if (!mountedRef.current) return;
    setSaving(false);
    setSaveFailed(true);
  };

  const footer = (
    <>
      <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
        Cancel
      </button>
      <button
        type="submit"
        form={formId}
        className="btn btn-primary"
        aria-disabled={saving ? 'true' : undefined}
      >
        {saving ? (
          <>
            <Spinner />
            Saving…
          </>
        ) : (
          'Save'
        )}
      </button>
    </>
  );

  return (
    <Modal
      title="Edit account"
      description={accountLabel(account)}
      onClose={onClose}
      busy={saving}
      initialFocusRef={issuerRef}
      footer={footer}
    >
      <form id={formId} noValidate onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={issuerId} className="label">
            Issuer
          </label>
          <input
            ref={issuerRef}
            id={issuerId}
            name="issuer"
            type="text"
            className="input"
            value={issuer}
            onChange={(event) => setIssuer(event.target.value)}
            maxLength={MAX_LABEL_LENGTH}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            readOnly={saving}
            aria-invalid={issuerInvalid ? 'true' : undefined}
            aria-describedby={describedBy(labelsErrorId, issuerErrorId, `${issuerId}-hint`)}
          />
          <p id={`${issuerId}-hint`} className="hint">
            The service or company, for example GitHub.
          </p>
          {errors.labels ? <FieldError id={/** @type {string} */ (labelsErrorId)}>{errors.labels}</FieldError> : null}
          {errors.issuer ? <FieldError id={/** @type {string} */ (issuerErrorId)}>{errors.issuer}</FieldError> : null}
        </div>

        <div className="space-y-1.5">
          <label htmlFor={nameId} className="label">
            Account name
          </label>
          <input
            ref={nameRef}
            id={nameId}
            name="account-name"
            type="text"
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={MAX_LABEL_LENGTH}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={saving}
            aria-invalid={nameInvalid ? 'true' : undefined}
            aria-describedby={describedBy(labelsErrorId, nameErrorId, `${nameId}-hint`)}
          />
          <p id={`${nameId}-hint`} className="hint">
            Usually your email address or username at that service.
          </p>
          {errors.name ? <FieldError id={/** @type {string} */ (nameErrorId)}>{errors.name}</FieldError> : null}
        </div>

        {isHotp ? (
          <div className="space-y-1.5">
            <label htmlFor={counterId} className="label">
              Counter
            </label>
            <input
              ref={counterRef}
              id={counterId}
              name="counter"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              className="input font-mono tabular-nums"
              value={counter}
              onChange={(event) => setCounter(event.target.value)}
              autoComplete="off"
              readOnly={saving}
              aria-invalid={errors.counter ? 'true' : undefined}
              aria-describedby={describedBy(counterErrorId, `${counterId}-hint`)}
            />
            <p id={`${counterId}-hint`} className="hint">
              Change only to re-sync with the service.
            </p>
            {errors.counter ? <FieldError id={/** @type {string} */ (counterErrorId)}>{errors.counter}</FieldError> : null}
          </div>
        ) : null}

        <div className="flex items-start gap-3 rounded-xl border border-line bg-elev/60 p-3 text-sm">
          <Key className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
          <p className="min-w-0 text-muted">
            <span className="font-medium text-fg">The secret key can&apos;t be edited.</span> To use a different
            key, delete this account and add it again.
          </p>
        </div>

        {saveFailed ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-fg"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
            <p className="min-w-0">Your changes weren&apos;t saved. Try again.</p>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
