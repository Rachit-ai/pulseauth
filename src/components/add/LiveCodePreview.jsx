import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle } from '../Icons.jsx';
import { hotp, msRemaining, secondsRemaining, timeStep, totp } from '../../lib/totp.js';
import { subscribe } from '../../lib/ticker.js';
import { groupDigits, spacedDigits } from '../../lib/format.js';

/**
 * Live code preview for the Review & Save step (spec §5): the code an unsaved draft produces right
 * now, so the user can compare it with the code the service asks for before saving.
 *
 * - TOTP: subscribes to the shared ticker. The code is recomputed only when the time step changes
 *   (never per frame); the small countdown ring, the seconds text and data-level are written
 *   through refs, so React re-renders only when the code itself changes.
 * - HOTP: one code for the draft's counter.
 * - Async races: every computation is tagged; a result that arrives after the draft changed, the
 *   step moved on or the component unmounted is dropped.
 * - The code is not in a live region, so screen readers never re-announce it; it is read on
 *   demand as spaced digits.
 *
 * Unsaved drafts have no stable id, so keys are imported per computation (totp()/hotp()) rather
 * than cached in codes.js; the imported CryptoKey is non-extractable and dropped right away.
 *
 * @param {{
 *   draft: { type: 'totp'|'hotp', secret: string, algorithm: string, digits: number,
 *            period: number, counter: number } | null,
 *   invalidMessage?: string,
 * }} props `draft` must be a VALID draft (validateDraft().draft) or null
 */

const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const WARN_SECONDS = 7;
const CRIT_SECONDS = 3;

/** @typedef {{ status: 'pending'|'ready'|'error', code: string }} PreviewState */

/** @type {PreviewState} */
const PENDING = Object.freeze({ status: 'pending', code: '' });

/** Keeps the previous object when it already says "pending" (avoids a pointless re-render). */
const toPending = (/** @type {PreviewState} */ previous) => (previous.status === 'pending' ? previous : PENDING);

export default function LiveCodePreview({
  draft,
  invalidMessage = 'Enter a valid secret key to preview the code.',
}) {
  const headingId = `preview-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [result, setResult] = useState(/** @type {PreviewState} */ (PENDING));

  const levelRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const progressRef = useRef(/** @type {SVGCircleElement|null} */ (null));
  const secondsRef = useRef(/** @type {HTMLSpanElement|null} */ (null));

  const type = draft ? draft.type : null;
  const secret = draft ? draft.secret : '';
  const algorithm = draft ? draft.algorithm : 'SHA1';
  const digits = draft ? draft.digits : 6;
  const period = draft ? draft.period : 30;
  const counter = draft ? draft.counter : 0;

  // TOTP: layout effect so the ring and seconds are drawn before the first paint.
  useLayoutEffect(() => {
    if (type !== 'totp' || !secret) return undefined;
    let cancelled = false;
    /** @type {number|null} */
    let currentStep = null;
    /** @type {number|null} */
    let shownSeconds = null;
    /** @type {string|null} */
    let shownLevel = null;
    setResult(toPending);

    const unsubscribe = subscribe((now) => {
      let step;
      let seconds;
      let remainingMs;
      try {
        step = timeStep(now, period);
        seconds = secondsRemaining(now, period);
        remainingMs = msRemaining(now, period);
      } catch {
        return; // invalid clock value: leave the last frame on screen
      }

      // Per-frame visuals, written straight to the DOM (no React state per frame).
      const ring = progressRef.current;
      if (ring) {
        const fraction = Math.min(1, Math.max(0, remainingMs / (period * 1000)));
        ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - fraction));
      }
      if (seconds !== shownSeconds && secondsRef.current) {
        shownSeconds = seconds;
        secondsRef.current.textContent = String(seconds);
      }
      const level = seconds <= CRIT_SECONDS ? 'crit' : seconds <= WARN_SECONDS ? 'warn' : 'ok';
      if (level !== shownLevel && levelRef.current) {
        shownLevel = level;
        levelRef.current.dataset.level = level;
      }

      // The code changes only when the time step does.
      if (step !== currentStep) {
        currentStep = step;
        const requestedStep = step;
        totp({ secret, period, algorithm, digits, timestamp: now }).then(
          (code) => {
            if (!cancelled && requestedStep === currentStep) setResult({ status: 'ready', code });
          },
          () => {
            if (!cancelled && requestedStep === currentStep) setResult({ status: 'error', code: '' });
          },
        );
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [type, secret, algorithm, digits, period]);

  // HOTP: a single code for the draft's counter.
  useEffect(() => {
    if (type !== 'hotp' || !secret) return undefined;
    let cancelled = false;
    setResult(toPending);
    hotp({ secret, counter, algorithm, digits }).then(
      (code) => {
        if (!cancelled) setResult({ status: 'ready', code });
      },
      () => {
        if (!cancelled) setResult({ status: 'error', code: '' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [type, secret, algorithm, digits, counter]);

  if (!draft) {
    return (
      <section
        aria-labelledby={headingId}
        className="rounded-xl border border-dashed border-line bg-elev/50 p-4"
      >
        <h3 id={headingId} className="section-title">
          Live code preview
        </h3>
        <p className="mt-2 text-sm text-muted">{invalidMessage}</p>
      </section>
    );
  }

  const placeholder = groupDigits('•'.repeat(digits));

  return (
    <section aria-labelledby={headingId} className="rounded-xl border border-line bg-elev p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 id={headingId} className="section-title">
          Live code preview
        </h3>
        {type === 'totp' ? (
          <div ref={levelRef} className="flex items-center gap-1.5 text-xs text-muted">
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5 -rotate-90"
              aria-hidden="true"
              focusable="false"
            >
              <circle className="ring-track" cx="12" cy="12" r={RING_RADIUS} strokeWidth="2.5" />
              <circle
                ref={progressRef}
                className="ring-progress"
                cx="12"
                cy="12"
                r={RING_RADIUS}
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
              />
            </svg>
            <span>
              <span ref={secondsRef} className="ring-text font-semibold" /> s left
            </span>
          </div>
        ) : (
          <span className="chip">Counter {counter}</span>
        )}
      </div>

      <div className="mt-2 flex min-h-[2.5rem] items-center">
        {result.status === 'ready' ? (
          <p className="font-mono text-2xl font-semibold tabular-nums tracking-wide text-fg">
            <span aria-hidden="true">{groupDigits(result.code)}</span>
            <span className="sr-only">{spacedDigits(result.code)}</span>
          </p>
        ) : result.status === 'error' ? (
          <p className="field-error text-sm">
            <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
            <span>Can&rsquo;t compute a code for this key.</span>
          </p>
        ) : (
          <p className="font-mono text-2xl font-semibold tabular-nums tracking-wide text-muted">
            <span aria-hidden="true">{placeholder}</span>
            <span className="sr-only">Computing the code…</span>
          </p>
        )}
      </div>

      <p className="hint mt-2">
        {type === 'totp'
          ? 'Check that this matches the code the service asks for.'
          : `Code for counter ${counter}.`}
      </p>
    </section>
  );
}
