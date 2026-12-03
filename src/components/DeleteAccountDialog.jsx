import { useEffect, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import Spinner from './Spinner.jsx';
import { AlertTriangle, Trash } from './Icons.jsx';
import { useApp } from './AppContext.js';
import { accountLabel } from '../lib/accounts.js';
import { monogramHue, monogramLetter } from '../lib/format.js';

/**
 * Delete account confirmation (spec §6: "Delete with a dialog naming the account and warning
 * 'Make sure you have this service's recovery codes or another way to sign in'").
 *
 * - role="alertdialog", small. The title names the account; the warning is the dialog's
 *   description (aria-describedby), so screen readers read it when the dialog opens; the body
 *   shows the issuer and account name once more.
 * - Initial focus is on Cancel, the safe choice.
 * - "Delete account" → actions.deleteAccount(id). Only when it resolved true: toast "Account
 *   deleted" and close. false = the app already showed the error; the dialog stays open with an
 *   inline note. While deleting, the button is aria-disabled (it keeps focus), Cancel is disabled
 *   and the Modal is busy.
 * - The card that opened the dialog is gone afterwards, so the Modal cannot return focus to its
 *   menu button. If focus was lost, it moves to the neighbouring card (the one that takes the
 *   deleted card's place, else the one before it), else to the empty state's "Add account"
 *   button or the "No accounts match" panel.
 */

/** Fixed ids rendered by AccountGrid.jsx and EmptyState.jsx. */
const CARD_ITEM_SELECTOR = '#pa-account-list > li';
const EMPTY_STATE_ADD_ID = 'pa-empty-add';
const NO_MATCH_ID = 'pa-no-match';
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const MAX_WAIT_FRAMES = 20;

/**
 * The grid item that should receive focus once the item containing `opener` is removed.
 * @param {Element|null} opener the element focused when the dialog opened (the card's menu button)
 * @returns {Element|null}
 */
function neighbourItem(opener) {
  if (!opener || !opener.isConnected || typeof opener.closest !== 'function') return null;
  const item = opener.closest(CARD_ITEM_SELECTOR);
  if (!item) return null;
  return item.nextElementSibling || item.previousElementSibling || null;
}

/**
 * After the dialog has unmounted: if focus fell to <body>, put it somewhere useful.
 * @param {Element|null} neighbour
 * @param {number} [attempt]
 */
function moveFocusAfterRemoval(neighbour, attempt = 0) {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
  window.requestAnimationFrame(() => {
    if (document.querySelector('[aria-modal="true"]')) {
      if (attempt < MAX_WAIT_FRAMES) moveFocusAfterRemoval(neighbour, attempt + 1);
      return;
    }
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    /** @type {HTMLElement|null} */
    let target = null;
    if (neighbour && neighbour.isConnected) target = neighbour.querySelector(FOCUSABLE);
    if (!target) target = document.getElementById(EMPTY_STATE_ADD_ID) || document.getElementById(NO_MATCH_ID);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  });
}

/**
 * @param {{ account: import('../lib/accounts.js').Account, onClose: () => void }} props
 */
export default function DeleteAccountDialog({ account, onClose }) {
  const { actions, toast } = useApp();
  const cancelRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  // Read during the first render, before the dialog takes focus: the card's menu button.
  const [opener] = useState(() =>
    typeof document === 'undefined' ? null : /** @type {Element|null} */ (document.activeElement),
  );
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const deletingRef = useRef(false);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!account) return null;

  const issuer = String(account.issuer ?? '').trim();
  const name = String(account.name ?? '').trim();
  const label = accountLabel(account);

  const onDelete = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    const neighbour = neighbourItem(opener);
    setDeleting(true);
    setFailed(false);
    let ok = false;
    try {
      ok = (await actions.deleteAccount(account.id)) === true;
    } catch {
      ok = false;
    }
    deletingRef.current = false;

    if (ok) {
      toast('Account deleted', { tone: 'success' });
      if (mountedRef.current) onClose();
      moveFocusAfterRemoval(neighbour);
      return;
    }
    if (!mountedRef.current) return;
    setDeleting(false);
    setFailed(true);
  };

  const description = (
    <div className="space-y-2">
      <p className="flex items-start gap-2 font-medium text-fg">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
        <span>{"Make sure you have this service's recovery codes or another way to sign in."}</span>
      </p>
      <p>This only removes it from PulseAuth; two-step verification stays on at the service.</p>
    </div>
  );

  const footer = (
    <>
      <button ref={cancelRef} type="button" className="btn btn-secondary" onClick={onClose} disabled={deleting}>
        Cancel
      </button>
      <button
        type="button"
        className="btn btn-danger"
        onClick={onDelete}
        aria-disabled={deleting ? 'true' : undefined}
      >
        {deleting ? <Spinner /> : <Trash className="h-4 w-4" />}
        {deleting ? 'Deleting…' : 'Delete account'}
      </button>
    </>
  );

  return (
    <Modal
      role="alertdialog"
      size="sm"
      title={`Delete ${label}?`}
      description={description}
      onClose={onClose}
      busy={deleting}
      initialFocusRef={cancelRef}
      footer={footer}
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded-xl border border-line bg-elev/60 p-3">
          <span
            className="monogram"
            style={{ '--mono-h': monogramHue(account.issuer || account.name) }}
            aria-hidden="true"
          >
            {monogramLetter(account.issuer, account.name)}
          </span>
          {issuer || name ? (
            <dl className="min-w-0 flex-1">
              {issuer ? (
                <>
                  <dt className="sr-only">Issuer</dt>
                  <dd className="truncate font-medium text-fg" title={issuer}>
                    {issuer}
                  </dd>
                </>
              ) : null}
              {name ? (
                <>
                  <dt className="sr-only">Account name</dt>
                  <dd className={`truncate ${issuer ? 'text-sm text-muted' : 'font-medium text-fg'}`} title={name}>
                    {name}
                  </dd>
                </>
              ) : null}
            </dl>
          ) : (
            <p className="min-w-0 flex-1 font-medium text-fg">Unnamed account</p>
          )}
        </div>

        {failed ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-fg"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
            <p className="min-w-0">The account wasn&apos;t deleted. Try again.</p>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
