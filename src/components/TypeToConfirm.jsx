import { useId } from 'react';

/**
 * Exact-match check for destructive confirmations (case-sensitive, no trimming).
 * @param {unknown} value
 * @param {string} [word]
 * @returns {boolean}
 */
export function isConfirmed(value, word = 'DELETE') {
  return typeof value === 'string' && value === word;
}

/**
 * "Type DELETE to confirm" field (Erase vault, Replace on import). The parent enables the
 * destructive button only when isConfirmed(value, word) is true.
 *
 * @param {{
 *   word?: string,
 *   value: string,
 *   onChange: (value: string) => void,
 *   id?: string,
 *   label?: import('react').ReactNode,
 * }} props
 */
export default function TypeToConfirm({ word = 'DELETE', value, onChange, id, label }) {
  const reactId = useId();
  const inputId = id || `confirm-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const hintId = `${inputId}-hint`;
  const matched = isConfirmed(value, word);

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="label">
        {label ?? (
          <>
            Type <span className="font-mono font-semibold">{word}</span> to confirm
          </>
        )}
      </label>
      <input
        id={inputId}
        type="text"
        className="input font-mono"
        value={value ?? ''}
        onChange={(event) => onChange?.(event.target.value)}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="characters"
        spellCheck={false}
        aria-describedby={hintId}
      />
      <p id={hintId} className="hint">
        {matched ? 'Confirmed.' : 'Case-sensitive, exactly as shown.'}
      </p>
    </div>
  );
}
