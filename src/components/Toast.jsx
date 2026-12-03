import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Close, Info } from './Icons.jsx';

/**
 * Toasts (CONTRACT §4, spec §6 "Copied!").
 *
 * - One always-mounted live region (role="status", aria-live="polite", aria-atomic="false" so
 *   only the newly added toast is announced), portalled into <body> so no ancestor's stacking
 *   context can trap it under a dialog. Fixed bottom-centre above the safe area, above modals.
 * - At most three toasts are visible; older ones drop off.
 * - Tone is conveyed by icon shape and, for errors, a visually hidden "Error:" prefix: never by
 *   colour alone.
 * - Success / info toasts are not interactive and let taps through to whatever is underneath
 *   (a bottom sheet's buttons, for example). Error toasts stay until dismissed or 6 s pass; their
 *   timer pauses while the toast is hovered or focused (WCAG 2.2.1), and they carry a dismiss
 *   button.
 */

/** @typedef {'info'|'success'|'error'} ToastTone */
/** @typedef {{ tone?: ToastTone, duration?: number }} ToastOptions */
/** @typedef {(message: import('react').ReactNode, options?: ToastOptions) => number} ToastFn */
/** @typedef {{ id: number, message: import('react').ReactNode, tone: ToastTone, duration: number }} ToastItemData */

const TOAST_DEFAULT_DURATION = Object.freeze({ success: 1500, info: 3000, error: 6000 });
const MAX_VISIBLE = 3;

/** @type {import('react').Context<ToastFn|null>} */
const ToastContext = createContext(/** @type {ToastFn|null} */ (null));

/** Used only if a component renders outside <ToastProvider>: never crash the page over a toast. */
const noopToast = /** @type {ToastFn} */ (() => 0);

/**
 * @param {{ children?: import('react').ReactNode }} props
 */
export function ToastProvider({ children }) {
  const [items, setItems] = useState(/** @type {ToastItemData[]} */ ([]));
  const nextId = useRef(1);

  const dismiss = useCallback((/** @type {number} */ id) => {
    setItems((list) => list.filter((item) => item.id !== id));
  }, []);

  /** @type {ToastFn} */
  const toast = useCallback((message, options = {}) => {
    const tone = options.tone === 'success' || options.tone === 'error' ? options.tone : 'info';
    const duration =
      typeof options.duration === 'number' && Number.isFinite(options.duration) && options.duration > 0
        ? options.duration
        : TOAST_DEFAULT_DURATION[tone];
    const id = nextId.current;
    nextId.current += 1;
    setItems((list) => [...list, { id, message, tone, duration }].slice(-MAX_VISIBLE));
    return id;
  }, []);

  const region = (
    <div role="status" aria-live="polite" aria-atomic="false" className="toast-region">
      {items.map((item) => (
        <ToastItem key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>
  );

  return (
    <ToastContext.Provider value={toast}>
      {children}
      {typeof document !== 'undefined' && document.body ? createPortal(region, document.body) : region}
    </ToastContext.Provider>
  );
}

/**
 * `toast(message, { tone = 'info', duration })` → toast id. Defaults: success 1500 ms,
 * info 3000 ms, error 6000 ms (errors also get a dismiss button).
 * @returns {ToastFn}
 */
export function useToast() {
  return useContext(ToastContext) || noopToast;
}

const TONE_ICON = {
  success: { Icon: Check, className: 'text-accent' },
  info: { Icon: Info, className: 'text-accent2' },
  error: { Icon: AlertTriangle, className: 'text-danger' },
};

/**
 * @param {{ item: ToastItemData, onDismiss: (id: number) => void }} props
 */
function ToastItem({ item, onDismiss }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const isError = item.tone === 'error';
  const paused = isError && (hovered || focused);

  // The timer lives with the toast, so trimming to MAX_VISIBLE also clears its timer.
  useEffect(() => {
    if (paused) return undefined;
    const timer = setTimeout(() => onDismiss(item.id), item.duration);
    return () => clearTimeout(timer);
  }, [paused, item.id, item.duration, onDismiss]);

  const { Icon, className } = TONE_ICON[item.tone] || TONE_ICON.info;

  return (
    <div
      className={`shadow-popover flex w-full max-w-sm items-center gap-2.5 rounded-xl border bg-elev py-2.5 pl-3.5 text-sm text-fg animate-toast-in ${
        isError ? 'pointer-events-auto border-danger/50 pr-1.5' : 'pointer-events-none border-line pr-3.5'
      }`}
      onPointerEnter={isError ? () => setHovered(true) : undefined}
      onPointerLeave={isError ? () => setHovered(false) : undefined}
      onFocus={isError ? () => setFocused(true) : undefined}
      onBlur={isError ? () => setFocused(false) : undefined}
    >
      <Icon className={`h-4 w-4 shrink-0 ${className}`} />
      <p className="min-w-0 flex-1 break-words">
        {isError ? <span className="sr-only">Error: </span> : null}
        {item.message}
      </p>
      {isError ? (
        <button
          type="button"
          className="btn-icon -my-2"
          aria-label="Dismiss notification"
          onClick={() => onDismiss(item.id)}
        >
          <Close className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}
