import { useEffect, useRef } from 'react';
import { subscribe } from './ticker.js';

/**
 * Auto-lock after inactivity (spec §4.4).
 *
 * Activity = pointer, keyboard, touch, wheel and scroll events anywhere in the page (capture
 * phase, passive), recorded at most once per second. The idle check runs:
 * - on every ticker frame while the tab is visible (one subtraction and one comparison);
 * - every 5 s from a plain interval, because requestAnimationFrame stops in hidden tabs;
 * - immediately when the tab becomes visible again or the window regains focus, so a laptop that
 *   wakes from sleep locks before anything is shown.
 *
 * Wall-clock time (Date.now()) is used on purpose: it keeps running while the device sleeps,
 * which a monotonic page clock may not.
 */

/** Events that count as user activity. */
export const ACTIVITY_EVENTS = Object.freeze(['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll']);

/** Activity is recorded at most this often (ms). */
export const ACTIVITY_THROTTLE_MS = 1000;

/** Fallback check interval for hidden tabs (ms). */
export const HIDDEN_CHECK_MS = 5000;

/**
 * @param {number} lastActivity ms since epoch
 * @param {number} now ms since epoch
 * @param {number} minutes idle limit; 0 (or less) means never
 * @returns {boolean}
 */
export function isIdle(lastActivity, now, minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return false;
  return now - lastActivity >= minutes * 60000;
}

/**
 * Calls `onIdle` once when no activity was seen for `minutes`. Re-arming happens whenever
 * `enabled` or `minutes` change (the app passes enabled = unlocked, so every unlock starts a
 * fresh idle period).
 *
 * @param {{ enabled: boolean, minutes: number, onIdle: () => void }} options
 */
export function useIdleLock({ enabled, minutes, onIdle }) {
  const onIdleRef = useRef(onIdle);
  useEffect(() => {
    onIdleRef.current = onIdle;
  });

  useEffect(() => {
    if (!enabled || !Number.isFinite(minutes) || minutes <= 0) return undefined;
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    let lastActivity = Date.now();
    let fired = false;

    const markActive = () => {
      const now = Date.now();
      if (now - lastActivity < ACTIVITY_THROTTLE_MS) return;
      lastActivity = now;
    };

    const check = () => {
      if (fired) return;
      if (isIdle(lastActivity, Date.now(), minutes)) {
        fired = true;
        try {
          onIdleRef.current();
        } catch {
          // The lock callback must never break the page; the next unlock re-arms the timer.
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };

    const listenerOptions = { capture: true, passive: true };
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, markActive, listenerOptions);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', check);
    const interval = window.setInterval(check, HIDDEN_CHECK_MS);
    const unsubscribe = subscribe(check);

    return () => {
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, markActive, listenerOptions);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', check);
      window.clearInterval(interval);
      unsubscribe();
    };
  }, [enabled, minutes]);
}
