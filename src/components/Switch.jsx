import { useId } from 'react';

/**
 * On/off setting row: `<button role="switch" aria-checked>` inside a <label>, so the whole row
 * (label text, description, switch) is one ≥ 44 px click target without any extra handlers.
 * The switch is named by the label text only (aria-labelledby); the description is linked with
 * aria-describedby. State is shown by thumb position as well as colour.
 *
 * @param {{
 *   id?: string,
 *   checked: boolean,
 *   onChange: (next: boolean) => void,
 *   label: import('react').ReactNode,
 *   description?: import('react').ReactNode,
 *   disabled?: boolean,
 * }} props
 */
export default function Switch({ id, checked, onChange, label, description, disabled = false }) {
  const reactId = useId();
  const switchId = id || `switch-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const labelId = `${switchId}-label`;
  const descriptionId = description ? `${switchId}-desc` : undefined;
  const isOn = Boolean(checked);

  return (
    <label
      htmlFor={switchId}
      className={`flex min-h-[44px] select-none items-center justify-between gap-4 py-1.5 ${
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span id={labelId} className="block text-sm font-medium text-fg">
          {label}
        </span>
        {description ? (
          <span id={descriptionId} className="hint mt-0.5 block">
            {description}
          </span>
        ) : null}
      </span>
      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        disabled={disabled}
        onClick={() => onChange?.(!isOn)}
        className="switch-track disabled:cursor-not-allowed"
      >
        <span className="switch-thumb" aria-hidden="true" />
      </button>
    </label>
  );
}
