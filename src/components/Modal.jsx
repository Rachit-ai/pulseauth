import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Close } from './Icons.jsx';

/**
 * Accessible modal dialog (CONTRACT §4, spec §9).
 *
 * - Portal into document.body; role="dialog" | "alertdialog", aria-modal, aria-labelledby (the
 *   <h2> title) and aria-describedby (when a description is given).
 * - Focus trap: Tab / Shift+Tab cycle inside the top-most dialog. Keys pressed while focus sits
 *   outside it (focus fell to <body> after the focused control was removed, or the pointer
 *   focused a toast) are caught by a capture-phase document listener: Tab re-enters the dialog,
 *   Escape closes it. There is deliberately no "focusin" yank, so password-manager inline menus
 *   and the toast's dismiss button keep working.
 * - Initial focus: initialFocusRef → first [data-autofocus] → an element a child already
 *   auto-focused → first focusable in the content → first focusable in the panel (close button
 *   or footer) → the panel itself. On unmount focus returns to the element focused before
 *   opening (if it is still in the document; when an outer and a nested dialog close in the
 *   same commit, the outer dialog's opener wins).
 * - Escape closes only the TOP-most dialog (module-level stack) and stops propagation, so app
 *   shortcuts and dialogs underneath never see it. `busy` disables Escape, backdrop and the
 *   close button.
 * - Body scroll lock, ref-counted across nested dialogs.
 * - Layout: bottom sheet below 640 px (full width, rounded top, safe-area padding), centred
 *   card from 640 px (max width sm 24rem / md 32rem / lg 42rem). Header and footer stay put;
 *   the content scrolls inside max-height 90vh.
 */

/** Max widths from 640 px up (below that every modal is a full-width bottom sheet). */
const SIZE_CLASSES = Object.freeze({
  sm: 'sm:max-w-sm', // 24rem
  md: 'sm:max-w-lg', // 32rem
  lg: 'sm:max-w-2xl', // 42rem
});

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'summary',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]',
].join(',');

/** @typedef {{ panel: HTMLElement }} ModalEntry */

/** @type {ModalEntry[]} open dialogs from bottom to top; one entry per mounted Modal */
const modalStack = [];

/** @param {ModalEntry|null} token */
function isTopModal(token) {
  return token !== null && modalStack.length > 0 && modalStack[modalStack.length - 1] === token;
}

/**
 * True when `el` sits inside a dialog panel that has already left the stack, i.e. an outer
 * dialog being torn down in the same commit as this nested one. React runs the outer dialog's
 * cleanup first (focus goes back to its opener); a nested dialog must not then pull focus onto
 * a button inside the outer panel that is about to be removed.
 * @param {HTMLElement} el
 */
function isInsideClosingDialog(el) {
  const host = el.closest('[aria-modal="true"]');
  return host !== null && !modalStack.some((entry) => entry.panel === host);
}

let scrollLockCount = 0;
/** @type {{ htmlOverflow: string, bodyOverflow: string, bodyPaddingRight: string }|null} */
let savedScrollStyles = null;

/** Hide page scrolling while any dialog is open; pad for the vanished scrollbar (no shift). */
function lockBodyScroll() {
  scrollLockCount += 1;
  if (scrollLockCount > 1) return;
  const { body, documentElement: html } = document;
  const scrollbarWidth = window.innerWidth - html.clientWidth;
  savedScrollStyles = {
    htmlOverflow: html.style.overflow,
    bodyOverflow: body.style.overflow,
    bodyPaddingRight: body.style.paddingRight,
  };
  if (scrollbarWidth > 0) {
    const current = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
    body.style.paddingRight = `${current + scrollbarWidth}px`;
  }
  html.style.overflow = 'hidden';
  body.style.overflow = 'hidden';
}

function unlockBodyScroll() {
  if (scrollLockCount === 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount > 0 || !savedScrollStyles) return;
  const { body, documentElement: html } = document;
  html.style.overflow = savedScrollStyles.htmlOverflow;
  body.style.overflow = savedScrollStyles.bodyOverflow;
  body.style.paddingRight = savedScrollStyles.bodyPaddingRight;
  savedScrollStyles = null;
}

/**
 * Tabbable, enabled, rendered and visible elements inside `container`, in DOM order.
 * `:disabled` also covers controls inside a disabled <fieldset> (a common "busy" pattern).
 * @param {Element|null} container
 * @returns {HTMLElement[]}
 */
function getFocusable(container) {
  if (!container) return [];
  return /** @type {HTMLElement[]} */ (Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR))).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      !el.closest('[inert]') &&
      el.getClientRects().length > 0 &&
      window.getComputedStyle(el).visibility !== 'hidden',
  );
}

/** @param {HTMLElement|null|undefined} el */
function tryFocus(el) {
  if (!el || typeof el.focus !== 'function') return false;
  el.focus({ preventScroll: true });
  return document.activeElement === el;
}

/**
 * @param {HTMLElement} panel
 * @param {HTMLElement|null} content
 * @param {{ current: HTMLElement|null }|undefined} initialFocusRef
 * @param {HTMLElement|null} remembered the target chosen by an earlier run of this mount effect
 *   (React StrictMode re-runs it in development after focus went back to the opener)
 */
function focusInitial(panel, content, initialFocusRef, remembered) {
  const active = /** @type {HTMLElement|null} */ (document.activeElement);
  const candidates = [
    initialFocusRef ? initialFocusRef.current : null,
    /** @type {HTMLElement|null} */ (panel.querySelector('[data-autofocus]')),
    remembered,
    active && active !== panel && panel.contains(active) ? active : null, // a child's autoFocus
    getFocusable(content)[0],
    getFocusable(panel)[0],
  ];
  for (const el of candidates) {
    if (el && panel.contains(el) && tryFocus(el)) return;
  }
  panel.focus({ preventScroll: true });
}

/**
 * Move focus for a Tab press so that it cycles inside the panel. Returns true when it moved
 * focus itself (the caller then cancels the browser's default Tab handling).
 * @param {HTMLElement} panel
 * @param {boolean} backwards Shift+Tab
 * @returns {boolean}
 */
function cycleFocus(panel, backwards) {
  const focusable = getFocusable(panel);
  if (focusable.length === 0) {
    panel.focus({ preventScroll: true });
    return true;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof Node && panel.contains(active);
  if (backwards) {
    if (!inside || active === first || active === panel) {
      last.focus();
      return true;
    }
  } else if (!inside || active === last) {
    first.focus();
    return true;
  }
  return false;
}

/**
 * @param {Object} props
 * @param {import('react').ReactNode} props.title
 * @param {import('react').ReactNode} [props.description]
 * @param {() => void} [props.onClose] omit for a dialog that cannot be dismissed
 * @param {import('react').ReactNode} [props.children]
 * @param {import('react').ReactNode} [props.footer] action row (stacked on mobile with the last
 *   child on top, right-aligned from 640 px); stays visible while the content scrolls
 * @param {'sm'|'md'|'lg'} [props.size]
 * @param {'dialog'|'alertdialog'} [props.role]
 * @param {{ current: HTMLElement|null }} [props.initialFocusRef]
 * @param {boolean} [props.closeOnBackdrop]
 * @param {boolean} [props.hideCloseButton]
 * @param {boolean} [props.busy] while true: no Escape, no backdrop close, close button disabled
 */
export default function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  size = 'md',
  role = 'dialog',
  initialFocusRef,
  closeOnBackdrop = true,
  hideCloseButton = false,
  busy = false,
}) {
  const reactId = useId();
  const baseId = `modal-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const titleId = `${baseId}-title`;
  const descriptionId = description ? `${baseId}-desc` : undefined;

  const panelRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const contentRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const contentInnerRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const tokenRef = useRef(/** @type {ModalEntry|null} */ (null));
  const initialTargetRef = useRef(/** @type {HTMLElement|null} */ (null));

  // Read during the first render, before a child's autoFocus can move focus into the dialog.
  const [focusedBeforeOpen] = useState(() =>
    typeof document === 'undefined' ? null : /** @type {HTMLElement|null} */ (document.activeElement),
  );
  // A long text-only body must still be scrollable from the keyboard (axe:
  // scrollable-region-focusable): it becomes a focusable region only in that case.
  const [needsScrollFocus, setNeedsScrollFocus] = useState(false);

  // Latest props for listeners that are registered once per mount.
  const latest = useRef({ onClose, busy, closeOnBackdrop });
  useLayoutEffect(() => {
    latest.current = { onClose, busy, closeOnBackdrop };
  });

  const requestClose = useCallback(() => {
    const { onClose: close, busy: isBusy } = latest.current;
    if (!isBusy && typeof close === 'function') close();
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;

    /** @type {ModalEntry} */
    const token = { panel };
    tokenRef.current = token;
    modalStack.push(token);
    lockBodyScroll();

    // Return focus to the opener. If it is gone (this dialog replaced another one), fall back to
    // whatever outside element holds focus now.
    let returnTarget = focusedBeforeOpen;
    if (!returnTarget || !returnTarget.isConnected || panel.contains(returnTarget)) {
      const active = /** @type {HTMLElement|null} */ (document.activeElement);
      returnTarget = active && !panel.contains(active) ? active : null;
    }

    const remembered = initialTargetRef.current;
    focusInitial(panel, contentRef.current, initialFocusRef, remembered && remembered.isConnected ? remembered : null);
    const focusedNow = /** @type {HTMLElement|null} */ (document.activeElement);
    initialTargetRef.current = focusedNow && panel.contains(focusedNow) ? focusedNow : null;

    /**
     * Capture phase, so it runs before any app-level shortcut listener. Keys whose target is
     * inside the panel are left to the panel's own handler (and to widgets inside it, such as
     * a Menu, which may consume Escape first).
     */
    const onDocumentKeyDown = (/** @type {KeyboardEvent} */ event) => {
      if (!isTopModal(token) || event.defaultPrevented) return;
      if (event.target instanceof Node && panel.contains(event.target)) return;
      if (event.key === 'Escape') {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        cycleFocus(panel, event.shiftKey);
      }
    };
    document.addEventListener('keydown', onDocumentKeyDown, true);

    return () => {
      document.removeEventListener('keydown', onDocumentKeyDown, true);
      const index = modalStack.lastIndexOf(token);
      if (index !== -1) modalStack.splice(index, 1);
      if (tokenRef.current === token) tokenRef.current = null;
      unlockBodyScroll();
      if (
        returnTarget &&
        returnTarget !== document.body &&
        returnTarget.isConnected &&
        typeof returnTarget.focus === 'function' &&
        !isInsideClosingDialog(returnTarget)
      ) {
        returnTarget.focus({ preventScroll: true });
      }
    };
    // Mount/unmount only; later prop changes are read through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-evaluate after every render and whenever the content resizes.
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const overflowing = content.scrollHeight > content.clientHeight + 1;
    const next = overflowing && getFocusable(content).length === 0;
    setNeedsScrollFocus((prev) => (prev === next ? prev : next));
  });
  useLayoutEffect(() => {
    const content = contentRef.current;
    const inner = contentInnerRef.current;
    if (!content || !inner || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const overflowing = content.scrollHeight > content.clientHeight + 1;
      const next = overflowing && getFocusable(content).length === 0;
      setNeedsScrollFocus((prev) => (prev === next ? prev : next));
    });
    observer.observe(content);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  const onPanelKeyDown = (/** @type {import('react').KeyboardEvent} */ event) => {
    // Nested dialogs bubble through the React tree: only the top-most one reacts.
    if (!isTopModal(tokenRef.current)) return;
    if (event.key === 'Escape') {
      if (event.nativeEvent.isComposing) return; // Escape cancels IME composition first
      event.preventDefault();
      event.stopPropagation();
      requestClose();
      return;
    }
    if (event.key === 'Tab' && panelRef.current && cycleFocus(panelRef.current, event.shiftKey)) {
      event.preventDefault();
    }
  };

  const onBackdropClick = () => {
    if (latest.current.closeOnBackdrop) requestClose();
  };

  if (typeof document === 'undefined') return null;

  const showCloseButton = !hideCloseButton && typeof onClose === 'function';
  const sizeClass = SIZE_CLASSES[size] || SIZE_CLASSES.md;

  return createPortal(
    <div className="px-safe fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <div
        className="modal-backdrop absolute inset-0 animate-fade-in"
        aria-hidden="true"
        // Keep focus inside the dialog: a press on the scrim must not move focus to <body>.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onBackdropClick}
      />
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy ? 'true' : undefined}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
        className={`modal-panel pb-safe relative flex w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-card text-fg outline-none animate-sheet-in sm:rounded-2xl sm:border sm:animate-dialog-in ${sizeClass}`}
      >
        <div className="flex shrink-0 items-start gap-3 px-5 pb-3 pt-5">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold leading-snug text-fg">
              {title}
            </h2>
            {description ? (
              <div id={descriptionId} className="mt-1 text-sm text-muted">
                {description}
              </div>
            ) : null}
          </div>
          {showCloseButton ? (
            <button
              type="button"
              className="btn-icon -mr-2 -mt-2"
              aria-label="Close"
              onClick={requestClose}
              disabled={busy}
            >
              <Close />
            </button>
          ) : null}
        </div>

        <div
          ref={contentRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 focus-visible:outline-offset-[-2px]"
          tabIndex={needsScrollFocus ? 0 : undefined}
          role={needsScrollFocus ? 'region' : undefined}
          aria-labelledby={needsScrollFocus ? titleId : undefined}
        >
          <div ref={contentInnerRef}>{children}</div>
        </div>

        {footer ? (
          <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-line px-5 py-3 sm:flex-row sm:items-center sm:justify-end">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
