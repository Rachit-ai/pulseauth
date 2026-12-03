import { useMemo } from 'react';
import { scorePassphrase } from '../lib/strength.js';

/**
 * Passphrase strength: a 4-segment bar, the label as text ("Strength: Fair") in a polite live
 * region, and the first hint. Strength is never shown by colour alone: the label text is always
 * present and the number of filled segments grows with the score.
 *
 * Empty input renders only an empty track (the live region stays mounted, empty, so the first
 * label is announced). Give the meter an `id` and pass it as aria-describedby on the field.
 *
 * @param {{ password: string, id?: string }} props
 */
export default function StrengthMeter({ password, id }) {
  const result = useMemo(() => {
    if (!password) return null;
    try {
      return scorePassphrase(password);
    } catch {
      return null;
    }
  }, [password]);

  const score = result ? result.score : 0;
  const filled = result ? Math.max(1, score) : 0;
  const tone = score <= 1 ? 'bg-danger' : score === 2 ? 'bg-warn' : 'bg-accent';
  const textTone = score <= 1 ? 'text-danger' : score === 2 ? 'text-warn' : 'text-accent';
  const hint = result && result.hints.length > 0 ? result.hints[0] : '';

  return (
    <div id={id} className="space-y-1.5">
      <div className="grid grid-cols-4 gap-1" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className={`h-1.5 rounded-full transition-colors ${index < filled ? tone : 'bg-line'}`}
          />
        ))}
      </div>
      <div className="flex min-h-[1rem] flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
        <span aria-live="polite" aria-atomic="true" className={`font-medium ${textTone}`}>
          {result ? `Strength: ${result.label}` : ''}
        </span>
        {hint ? <span className="text-muted">{hint}</span> : null}
      </div>
    </div>
  );
}
