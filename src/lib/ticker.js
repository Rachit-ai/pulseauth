/**
 * The one shared clock (spec §6, CONTRACT §3).
 *
 * Every countdown ring, the idle auto-lock check and the Settings clock subscribe here instead of
 * running their own timers. Subscribers receive the WALL-CLOCK time (Date.now()) and derive
 * everything from it, so the display can never drift and corrects itself instantly after the
 * clock changes or the tab wakes up.
 *
 * - Normal motion: one requestAnimationFrame loop drives all subscribers.
 * - prefers-reduced-motion: reduce: a setTimeout loop that fires just after each wall-clock
 *   second boundary, so rings step once per second.
 * - Hidden tab: the loop stops (rAF would pause anyway; background timers are throttled to
 *   uselessness). On visibilitychange → visible, window focus and pageshow every subscriber is
 *   called immediately with Date.now() and the loop restarts.
 * - The loop starts lazily on the first subscriber and stops when the last one leaves.
 * - A throwing subscriber is isolated: the others still run and the loop keeps going.
 *
 * Safe to import in Node (no window / document / matchMedia): subscribe() then falls back to the
 * setTimeout loop.
 */

/** @typedef {(nowMs: number) => void} TickFn */

/** @type {Set<{ fn: TickFn }>} one entry object per subscribe() call */
const subscribers = new Set();

let running = false;
let rafId = 0;
/** @type {ReturnType<typeof setTimeout>|null} */
let timeoutId = null;
let listenersAttached = false;

/** Fire a few ms after the second boundary so Math.floor(now / 1000) has surely advanced. */
const SECOND_ALIGN_SLACK_MS = 8;

const hasWindow = typeof window !== 'undefined';
const hasDocument = typeof document !== 'undefined';

/** @type {MediaQueryList|null} */
const reducedMotionQuery = (() => {
  if (!hasWindow || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return null;
  }
})();

/**
 * Live: reads the media query on every call, so it follows OS setting changes immediately.
 * @returns {boolean}
 */
export function prefersReducedMotion() {
  return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
}

// Switch loop flavour (rAF ⇄ per-second timeout) as soon as the OS setting changes.
if (reducedMotionQuery) {
  const onMotionPreferenceChange = () => {
    if (!running) return;
    stopLoop();
    emit(Date.now());
    startLoop();
  };
  try {
    if (typeof reducedMotionQuery.addEventListener === 'function') {
      reducedMotionQuery.addEventListener('change', onMotionPreferenceChange);
    } else if (typeof reducedMotionQuery.addListener === 'function') {
      reducedMotionQuery.addListener(onMotionPreferenceChange); // Safari < 14
    }
  } catch {
    // Without change events prefersReducedMotion() is still correct; only the loop flavour
    // waits until the next restart (tab hidden/visible or resubscribe).
  }
}

function isHidden() {
  return hasDocument && document.visibilityState === 'hidden';
}

function canUseAnimationFrame() {
  return (
    typeof globalThis.requestAnimationFrame === 'function' &&
    typeof globalThis.cancelAnimationFrame === 'function'
  );
}

/**
 * @param {{ fn: TickFn }} entry
 * @param {number} now
 */
function callSafely(entry, now) {
  try {
    entry.fn(now);
  } catch (error) {
    // Isolate the failure; console.* is stripped from production builds.
    console.error('[ticker] subscriber failed', error);
  }
}

/** @param {number} now */
function emit(now) {
  // Snapshot: subscribers may (un)subscribe while being called.
  for (const entry of Array.from(subscribers)) {
    if (subscribers.has(entry)) callSafely(entry, now);
  }
}

function onAnimationFrame() {
  rafId = 0;
  if (!running) return;
  emit(Date.now());
  if (running && rafId === 0 && timeoutId === null) {
    rafId = globalThis.requestAnimationFrame(onAnimationFrame);
  }
}

function scheduleSecondTick() {
  const delay = 1000 - (Date.now() % 1000) + SECOND_ALIGN_SLACK_MS;
  timeoutId = setTimeout(onSecondTick, delay);
}

function onSecondTick() {
  timeoutId = null;
  if (!running) return;
  emit(Date.now());
  if (running && timeoutId === null && rafId === 0) scheduleSecondTick();
}

function startLoop() {
  if (running || subscribers.size === 0 || isHidden()) return;
  running = true;
  if (!prefersReducedMotion() && canUseAnimationFrame()) {
    rafId = globalThis.requestAnimationFrame(onAnimationFrame);
  } else {
    scheduleSecondTick();
  }
}

function stopLoop() {
  running = false;
  if (rafId !== 0) {
    if (canUseAnimationFrame()) globalThis.cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (timeoutId !== null) {
    clearTimeout(timeoutId);
    timeoutId = null;
  }
}

/** Wake-up path: tab visible again, window focused, page restored from the bfcache. */
function resync() {
  if (subscribers.size === 0) return;
  if (isHidden()) {
    stopLoop();
    return;
  }
  emit(Date.now());
  startLoop();
}

function onVisibilityChange() {
  if (isHidden()) stopLoop();
  else resync();
}

function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;
  if (hasDocument) document.addEventListener('visibilitychange', onVisibilityChange);
  if (hasWindow && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', resync);
    window.addEventListener('pageshow', resync);
  }
}

function detachListeners() {
  if (!listenersAttached) return;
  listenersAttached = false;
  if (hasDocument) document.removeEventListener('visibilitychange', onVisibilityChange);
  if (hasWindow && typeof window.removeEventListener === 'function') {
    window.removeEventListener('focus', resync);
    window.removeEventListener('pageshow', resync);
  }
}

/**
 * Subscribe to the shared clock. `fn(nowMs)` is called once immediately, then every animation
 * frame (or every second under reduced motion) while the page is visible, and right away on
 * wake-up events. Do per-frame work through refs; never set React state on every call.
 * @param {TickFn} fn
 * @returns {() => void} unsubscribe (idempotent)
 */
export function subscribe(fn) {
  if (typeof fn !== 'function') throw new TypeError('ticker.subscribe expects a function');
  const entry = { fn };
  subscribers.add(entry);
  attachListeners();
  callSafely(entry, Date.now());
  startLoop();

  let active = true;
  return function unsubscribe() {
    if (!active) return;
    active = false;
    subscribers.delete(entry);
    if (subscribers.size === 0) {
      stopLoop();
      detachListeners();
    }
  };
}
