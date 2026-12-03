import { forwardRef, memo, useImperativeHandle, useRef } from 'react';

/**
 * Countdown ring of one TOTP account (spec §6 "Drift-free timer", CONTRACT §8).
 *
 * The ring never re-renders per frame. AccountCard subscribes to the shared ticker and calls the
 * imperative handle on every tick:
 *
 *   ringRef.current.update(fraction, secs, level)
 *     fraction  ms remaining / period ms, in (0, 1]  → stroke-dashoffset of the progress arc
 *     secs      whole seconds remaining (period … 1)  → the number inside the ring
 *     level     'ok' | 'warn' (≤ 7 s) | 'crit' (≤ 3 s) → data-level, which recolours the arc and
 *               the number through .ring-progress / .ring-text (index.css)
 *
 * Each value is written only when it changed: the seconds text once per second, data-level at
 * most three times per period, and the dash offset is rounded to quarter pixels, so most frames
 * cost a few comparisons and no DOM write at all. data-level holds no secret.
 *
 * There is deliberately no CSS transition on the dash offset: with normal motion the ticker runs
 * every animation frame, and under prefers-reduced-motion it fires once per second, so the ring
 * steps instead of animating. The seconds are always shown as a number (never colour alone); the
 * whole graphic is aria-hidden and a static visually hidden sentence states the period instead,
 * so nothing is announced every second.
 *
 * React only renders the static markup: the progress circle has no style prop and the seconds
 * span has no children, so later re-renders never undo the imperative writes, and data-level
 * stays as written because its JSX value never changes.
 */

const RADIUS = 19;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** Dash offsets are rounded to 1 / OFFSET_STEPS px: smooth to the eye, few style writes. */
const OFFSET_STEPS = 4;

/** @typedef {'ok'|'warn'|'crit'} RingLevel */
/**
 * @typedef {Object} CountdownRingHandle
 * @property {(fraction: number, secs: number, level: RingLevel) => void} update
 */

const CountdownRing = forwardRef(
  /**
   * @param {{ period: number, className?: string }} props
   * @param {import('react').ForwardedRef<CountdownRingHandle>} ref
   */
  function CountdownRing({ period, className = '' }, ref) {
    const rootRef = useRef(/** @type {HTMLDivElement|null} */ (null));
    const progressRef = useRef(/** @type {SVGCircleElement|null} */ (null));
    const secondsRef = useRef(/** @type {HTMLSpanElement|null} */ (null));
    /** What is currently on screen, so unchanged values are never written again. */
    const shownRef = useRef({ offset: Number.NaN, secs: Number.NaN, level: /** @type {string} */ ('ok') });

    useImperativeHandle(
      ref,
      () => ({
        update(fraction, secs, level) {
          const shown = shownRef.current;

          const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
          const offset = Math.round(CIRCUMFERENCE * (1 - clamped) * OFFSET_STEPS) / OFFSET_STEPS;
          const progress = progressRef.current;
          if (progress && offset !== shown.offset) {
            shown.offset = offset;
            progress.style.strokeDashoffset = String(offset);
          }

          const seconds = secondsRef.current;
          if (seconds && secs !== shown.secs) {
            shown.secs = secs;
            seconds.textContent = String(secs);
          }

          const root = rootRef.current;
          if (root && level !== shown.level) {
            shown.level = level;
            root.dataset.level = level;
          }
        },
      }),
      [],
    );

    const periodSeconds = Number.isFinite(period) && period > 0 ? period : 30;
    const description =
      periodSeconds === 1 ? 'Code refreshes every second' : `Code refreshes every ${periodSeconds} seconds`;

    return (
      <div ref={rootRef} className={`relative h-11 w-11 shrink-0 ${className}`.trim()} data-level="ok">
        <svg viewBox="0 0 44 44" className="h-11 w-11" aria-hidden="true" focusable="false">
          <circle className="ring-track" cx="22" cy="22" r={RADIUS} strokeWidth="3" />
          <circle
            ref={progressRef}
            className="ring-progress"
            cx="22"
            cy="22"
            r={RADIUS}
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            transform="rotate(-90 22 22)"
          />
        </svg>
        <span
          ref={secondsRef}
          aria-hidden="true"
          className="ring-text absolute inset-0 flex items-center justify-center font-mono text-xs font-semibold leading-none tabular-nums"
        />
        <span className="sr-only">{description}</span>
      </div>
    );
  },
);

export default memo(CountdownRing);
