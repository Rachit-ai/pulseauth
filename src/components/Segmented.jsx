import { useId, useRef } from 'react';

/**
 * Segmented control with radio-group semantics (CONTRACT §4): `role="radiogroup"` of
 * `role="radio"` buttons, one tab stop (roving tabindex on the selected option, or the first one
 * when nothing is selected). Arrow keys move focus and select (wrapping), Home/End jump; Space and
 * Enter select the focused option. The selected segment has an outline and bold text, not just a
 * different background.
 *
 * Extra props (aria-describedby, aria-label when there is no visible label, …) go to the
 * radiogroup element; `className` is appended to it.
 *
 * @template T
 * @param {{
 *   label?: import('react').ReactNode,
 *   value: T,
 *   options: Array<{ value: T, label: import('react').ReactNode, icon?: import('react').ReactNode }>,
 *   onChange: (value: T) => void,
 *   name?: string,
 *   className?: string,
 * } & Record<string, unknown>} props
 */
export default function Segmented({ label, value, options, onChange, name, className = '', ...rest }) {
  const reactId = useId();
  const baseId = `${name ? `seg-${String(name).replace(/[^a-zA-Z0-9_-]/g, '')}-` : 'seg-'}${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const labelId = label ? `${baseId}-label` : undefined;
  const buttonsRef = useRef(/** @type {Array<HTMLButtonElement|null>} */ ([]));

  const list = Array.isArray(options) ? options : [];
  const selectedIndex = list.findIndex((option) => Object.is(option.value, value));
  const tabStopIndex = selectedIndex >= 0 ? selectedIndex : 0;

  /** @param {number} index */
  const selectAt = (index) => {
    const option = list[index];
    if (!option) return;
    buttonsRef.current[index]?.focus();
    if (!Object.is(option.value, value)) onChange?.(option.value);
  };

  /**
   * @param {import('react').KeyboardEvent} event
   * @param {number} index
   */
  const onKeyDown = (event, index) => {
    const count = list.length;
    if (count === 0) return;
    let next = -1;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % count;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + count) % count;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    selectAt(next);
  };

  buttonsRef.current.length = list.length;

  return (
    <div className="space-y-1.5">
      {label ? (
        <div id={labelId} className="label">
          {label}
        </div>
      ) : null}
      <div
        {...rest}
        role="radiogroup"
        aria-labelledby={labelId}
        className={`flex w-full gap-1 rounded-xl border border-line bg-elev p-0.5 ${className}`}
      >
        {list.map((option, index) => {
          const selected = index === selectedIndex;
          return (
            <button
              key={String(option.value)}
              ref={(el) => {
                buttonsRef.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={index === tabStopIndex ? 0 : -1}
              onClick={() => selectAt(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className="inline-flex min-h-[44px] min-w-0 flex-1 select-none items-center justify-center gap-1.5 rounded-[10px] border border-transparent px-3 text-sm font-medium text-muted transition-colors hover:text-fg aria-checked:border-muted aria-checked:bg-card aria-checked:font-semibold aria-checked:text-fg aria-checked:shadow-sm"
            >
              {option.icon ? (
                <span className="shrink-0" aria-hidden="true">
                  {option.icon}
                </span>
              ) : null}
              <span className="truncate">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
