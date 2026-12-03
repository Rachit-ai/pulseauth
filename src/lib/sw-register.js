/**
 * Service-worker registration and the "Update ready — reload" hand-over (spec section 8).
 *
 * - Production builds only: the dev server serves the unprocessed sw.js template and needs HMR.
 * - Only on https: or a loopback host, the origins where browsers allow service workers.
 * - Never activates an update by itself. A new worker waits until the UI calls applyUpdate(),
 *   which the app does only when a reload is safe (never while the vault is unlocked).
 * - Every browser call is wrapped in try/catch: sandboxed iframes, in-app browsers and some
 *   private modes throw on navigator.serviceWorker or reject register(). The app then simply
 *   runs without offline support.
 */

const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

/** Update checks triggered by the page becoming visible again run at most once a minute. */
const VISIBLE_UPDATE_INTERVAL_MS = 60 * 1000;

/** Guards applyUpdate(): the page reloads at most once, however many signals arrive. */
let reloading = false;

/** performance.now() of the last update check (monotonic, unaffected by clock changes). */
let lastUpdateCheck = 0;

/** @type {ServiceWorkerRegistration|null} registration used by the visibility listener */
let visibilityRegistration = null;

/**
 * Registers ./sw.js (scope ./) and reports updates that are ready to apply. Call it once, at
 * startup; registration itself waits for the window's load event so precaching never competes
 * with the first render.
 *
 * `onUpdateReady(registration)` is called whenever a new worker finishes installing while this
 * page is controlled by an older one, and at startup when such a worker is already waiting. It
 * is never called for the very first install, when there is nothing to update.
 *
 * @param {{ onUpdateReady?: (registration: ServiceWorkerRegistration) => void }} [options]
 * @returns {Promise<ServiceWorkerRegistration|null>} the registration, or null when service
 *   workers are unavailable or not used here. Never rejects.
 */
export function registerServiceWorker({ onUpdateReady } = {}) {
  try {
    if (!import.meta.env.PROD) return Promise.resolve(null);
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return Promise.resolve(null);
    }
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    const { protocol, hostname } = window.location;
    if (protocol !== 'https:' && !LOOPBACK_HOSTNAMES.includes(hostname)) {
      return Promise.resolve(null);
    }
  } catch {
    return Promise.resolve(null);
  }
  // Errors past this point (a throwing navigator.serviceWorker getter in a sandboxed frame,
  // register() rejecting on a bad MIME type or a blocked origin) all end up in this catch.
  return whenLoaded()
    .then(() => register(onUpdateReady))
    .catch(() => null);
}

/**
 * Hands control to the waiting worker, then reloads the page exactly once, when that worker has
 * taken over ('controllerchange'). The caller decides when this is safe: the app locks the vault
 * before calling it. There is deliberately no timer fallback, so the page can never reload
 * later on, behind the user's back, after they have unlocked the vault again.
 *
 * Calling it again is harmless: the listener is added once and the reload still happens once.
 * Without a waiting worker (another tab already applied the update, so this page's controller
 * has already changed) it reloads straight away to pick up the new version.
 *
 * @param {ServiceWorkerRegistration|null|undefined} registration
 */
export function applyUpdate(registration) {
  try {
    const waiting = registration ? registration.waiting : null;
    if (!waiting) {
      reloadOnce();
      return;
    }
    // Listen before asking, so even an instant hand-over cannot be missed. Adding the same
    // function twice is a no-op, which keeps repeated calls to one listener.
    navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
    waiting.postMessage({ type: 'SKIP_WAITING' });
  } catch {
    // The user asked for the new version; a plain reload is the best remaining option.
    reloadOnce();
  }
}

/** Resolves once the window has loaded, so precaching never competes with the first render. */
function whenLoaded() {
  return new Promise((resolve) => {
    if (document.readyState === 'complete') {
      resolve();
    } else {
      window.addEventListener('load', () => resolve(), { once: true });
    }
  });
}

/**
 * @param {((registration: ServiceWorkerRegistration) => void)|undefined} onUpdateReady
 * @returns {Promise<ServiceWorkerRegistration>}
 */
async function register(onUpdateReady) {
  const container = navigator.serviceWorker;
  // updateViaCache 'none': update checks always ask the server for sw.js, so a long HTTP cache
  // lifetime on the host can never hide a new release.
  const registration = await container.register('./sw.js', {
    scope: './',
    updateViaCache: 'none',
  });

  const notify = () => {
    // An update needs an older worker that is active and controls this page. Without a
    // controller the page runs on the network (first visit or a hard reload); without an active
    // worker this is the very first install, even if a worker of a parent scope controls us.
    if (!registration.active || !container.controller) return;
    if (typeof onUpdateReady !== 'function') return;
    try {
      onUpdateReady(registration);
    } catch {
      // A failing UI callback must not break the registration.
    }
  };

  /** @type {WeakSet<ServiceWorker>} workers whose state changes are already observed */
  const tracked = new WeakSet();
  /** @param {ServiceWorker|null} worker */
  const track = (worker) => {
    if (!worker || tracked.has(worker)) return;
    tracked.add(worker);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed') notify();
    });
  };

  registration.addEventListener('updatefound', () => track(registration.installing));
  // An update may already be installing, or be waiting since an earlier visit.
  track(registration.installing);
  if (registration.waiting) notify();

  checkForUpdatesWhenVisible(registration);
  return registration;
}

/**
 * Installed apps and long-lived tabs can stay open for days, so also look for a new version
 * when the page becomes visible again. This only fetches the app's own sw.js; failures (offline,
 * unregistered) are ignored and the next check simply tries again.
 *
 * @param {ServiceWorkerRegistration} registration
 */
function checkForUpdatesWhenVisible(registration) {
  const alreadyListening = visibilityRegistration !== null;
  visibilityRegistration = registration;
  // The browser checks for updates on every page load, so the clock starts now.
  lastUpdateCheck = performance.now();
  if (alreadyListening) return;

  document.addEventListener('visibilitychange', () => {
    try {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      const now = performance.now();
      if (now - lastUpdateCheck < VISIBLE_UPDATE_INTERVAL_MS) return;
      lastUpdateCheck = now;
      const pending = visibilityRegistration.update();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      // Blocked or unregistered: nothing to do until the next visible check.
    }
  });
}

function reloadOnce() {
  if (reloading) return;
  reloading = true;
  try {
    window.location.reload();
  } catch {
    // Nothing else to try; the next manual reload picks up the new version.
  }
}
