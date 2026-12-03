import { forwardRef, useId, useState } from 'react';
import { AlertTriangle, Eye, EyeOff } from './Icons.jsx';

/**
 * Passphrase field with a visible label and a Show/Hide toggle (CONTRACT §4).
 *
 * - `onChange` receives the string, not the event.
 * - Spell-check, auto-correct and auto-capitalise are off; autoComplete is passed through
 *   ("new-password" on Create, "current-password" on Unlock).
 * - The toggle is a toggle button (WAI-ARIA APG): a constant name ("Show passphrase" by
 *   default) plus aria-pressed and aria-controls, so assistive tech announces "Show passphrase,
 *   toggle button, pressed" while the text is visible. Swapping the name to "Hide passphrase"
 *   as well would announce "Hide passphrase, pressed", which reads as the opposite state. The
 *   icon switches between Eye and EyeOff for sighted users.
 * - Errors render with an icon and are linked through aria-describedby + aria-invalid.
 * - The forwarded ref points at the <input>. Unknown props (placeholder, onBlur, onPaste,
 *   inputMode, aria-describedby, …) are passed to the <input>; an incoming aria-describedby is
 *   merged with the error/hint ids.
 *
 * @typedef {Object} PasswordInputProps
 * @property {string} [id]
 * @property {import('react').ReactNode} label
 * @property {string} value
 * @property {(value: string) => void} onChange
 * @property {string} [autoComplete]
 * @property {import('react').ReactNode} [error]
 * @property {import('react').ReactNode} [hint]
 * @property {boolean} [disabled]
 * @property {boolean} [autoFocus]
 * @property {(event: import('react').KeyboardEvent<HTMLInputElement>) => void} [onKeyDown]
 * @property {string} [name]
 * @property {boolean} [required]
 * @property {string} [toggleLabel] accessible name of the show/hide button
 * @property {string} [inputClassName] extra classes for the <input> (e.g. 'font-mono')
 */

const PasswordInput = forwardRef(
  /**
   * @param {PasswordInputProps & Record<string, unknown>} props
   * @param {import('react').ForwardedRef<HTMLInputElement>} ref
   */
  function PasswordInput(
    {
      id,
      label,
      value,
      onChange,
      autoComplete = 'current-password',
      error,
      hint,
      disabled = false,
      autoFocus = false,
      onKeyDown,
      name,
      required = false,
      toggleLabel = 'Show passphrase',
      inputClassName = '',
      'aria-describedby': extraDescribedBy,
      ...rest
    },
    ref,
  ) {
    const reactId = useId();
    const inputId = id || `pw-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const hintId = hint ? `${inputId}-hint` : undefined;
    const errorId = error ? `${inputId}-error` : undefined;
    const describedBy = [errorId, hintId, extraDescribedBy].filter(Boolean).join(' ') || undefined;
    const [visible, setVisible] = useState(false);

    return (
      <div className="space-y-1.5">
        <label htmlFor={inputId} className="label">
          {label}
        </label>
        <div className="relative">
          <input
            {...rest}
            ref={ref}
            id={inputId}
            name={name}
            type={visible ? 'text' : 'password'}
            className={`input pr-12 ${inputClassName}`}
            value={value ?? ''}
            onChange={(event) => onChange?.(event.target.value)}
            onKeyDown={onKeyDown}
            autoComplete={autoComplete}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            disabled={disabled}
            autoFocus={autoFocus}
            required={required}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={describedBy}
          />
          <button
            type="button"
            className="btn-icon absolute right-0 top-0"
            aria-label={toggleLabel}
            aria-pressed={visible}
            aria-controls={inputId}
            onClick={() => setVisible((v) => !v)}
            disabled={disabled}
          >
            {visible ? <EyeOff /> : <Eye />}
          </button>
        </div>
        {hint ? (
          <p id={hintId} className="hint">
            {hint}
          </p>
        ) : null}
        {error ? (
          <p id={errorId} className="field-error">
            <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
    );
  },
);

export default PasswordInput;
