/*
 * PulseAuth service worker (spec section 8). Hand-written: no Workbox, no runtime caching.
 *
 * scripts/postbuild.js fills in the two constants right below this comment after `vite build`:
 * the build hash (which names this release's cache) and the list of every built file to
 * precache. The unprocessed template in public/ is never used: src/lib/sw-register.js registers
 * production builds only, and a copy without a precache list refuses to install.
 *
 * Lifecycle
 *   install   Download every precache URL fresh from the network into this release's cache.
 *             Any failure fails the whole install, so a broken deploy never replaces a working
 *             offline copy. The new worker then WAITS: the page shows "Update ready - reload"
 *             and asks it to take over (SKIP_WAITING message) only when reloading is safe,
 *             never while the vault is unlocked.
 *   activate  Delete the caches of older PulseAuth releases, then control the open pages.
 *   fetch     Same-origin GET only. App navigations get the cached shell (index.html), other
 *             precached files are served cache-first with a network fallback, and nothing is
 *             ever added to the cache at runtime.
 *
 * Privacy: vault data never passes through here. The app keeps it in localStorage and makes no
 * requests after loading, so the only traffic this worker sees is the app's own static files.
 */
'use strict';

const BUILD_HASH = "__BUILD_HASH__";
const PRECACHE = [/*__PRECACHE__*/];

const CACHE_PREFIX = 'pulseauth-';
const CACHE_NAME = CACHE_PREFIX + BUILD_HASH;

// Every URL is resolved against the registration scope (the folder that holds index.html), so
// the app works from any static host and any sub-path.
const SCOPE_URL = self.registration.scope;
// The shell (index.html) is precached under './' itself, the URL the app is opened at.
const SHELL_URL = new URL('./', SCOPE_URL).href;
const PRECACHE_URLS = PRECACHE.map((path) => new URL(path, SCOPE_URL).href);
const PRECACHED = new Set(PRECACHE_URLS);

// Vary is ignored: a precached file is the same whatever the request headers, and a host that
// varies on Accept would otherwise make lookups miss exactly when the device is offline.
const MATCH_OPTIONS = { cacheName: CACHE_NAME, ignoreVary: true };

/* ------------------------------------------------------------------------------------------ */
/* install                                                                                     */
/* ------------------------------------------------------------------------------------------ */

self.addEventListener('install', (event) => {
  // No skipWaiting() here: an update waits until the page explicitly asks for it.
  event.waitUntil(precache());
});

async function precache() {
  if (PRECACHE_URLS.length === 0) {
    // The postbuild step never ran. A worker with nothing cached would only get in the way.
    throw new Error('PulseAuth service worker has no precache list');
  }
  try {
    // Download everything before writing anything, so a failed download leaves no partial cache.
    const responses = await Promise.all(PRECACHE_URLS.map(fetchForPrecache));
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(PRECACHE_URLS.map((url, index) => cache.put(url, responses[index])));
  } catch (error) {
    // The cache name is unique to this release (the build hash also covers this file), so this
    // can never delete the cache that an older, still-active worker is serving from.
    await caches.delete(CACHE_NAME).catch(() => false);
    throw error;
  }
}

async function fetchForPrecache(url) {
  // cache: 'reload' bypasses the HTTP cache, so a new release never mixes in stale files.
  const response = await fetch(url, { cache: 'reload' });
  if (!response.ok) {
    // Fail the install rather than store an error page as if it were part of the app.
    throw new Error('Precache failed with HTTP ' + response.status + ' for ' + url);
  }
  return response.redirected ? withoutRedirect(response) : response;
}

/**
 * Browsers refuse a redirected response as the answer to a navigation, so store a copy with the
 * same body, status and headers but without the redirect flag.
 * @param {Response} response
 * @returns {Promise<Response>}
 */
async function withoutRedirect(response) {
  const body = await response.blob();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/* ------------------------------------------------------------------------------------------ */
/* activate and update hand-over                                                               */
/* ------------------------------------------------------------------------------------------ */

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

async function activate() {
  try {
    // Only PulseAuth's own caches from older releases; other caches on the origin are not ours.
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
        .map((name) => caches.delete(name)),
    );
  } finally {
    // Runs even if the clean-up failed (the next activation retries it). Takes control of pages
    // opened before any worker existed (the first visit); pages keep running the code they
    // already loaded, and only their later requests go through this worker.
    await self.clients.claim();
  }
}

self.addEventListener('message', (event) => {
  const data = event.data;
  // Sent only by applyUpdate() in src/lib/sw-register.js, after the user chose to reload.
  if (data && data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

/* ------------------------------------------------------------------------------------------ */
/* fetch                                                                                       */
/* ------------------------------------------------------------------------------------------ */

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(answerNavigation(request, url));
  } else if (PRECACHED.has(url.href)) {
    event.respondWith(cacheFirst(request));
  }
  // Anything else was never precached: the browser fetches it normally and it is not cached.
});

/**
 * Navigations: the cached copy first, then the network, then a minimal offline page.
 * @param {Request} request
 * @param {URL} url
 * @returns {Promise<Response>}
 */
async function answerNavigation(request, url) {
  const cached = await fromCache(navigationTarget(url));
  if (cached) return cached;
  try {
    return await fetch(request);
  } catch (error) {
    return offlinePage();
  }
}

/**
 * The cache key that answers a navigation. The app is a single page, so './' and './index.html'
 * (with any query string) both get the shell, and a precached file opened directly (for example
 * ./manifest.json) gets itself. Other paths are not given the shell: index.html uses relative
 * asset URLs (Vite base './'), which would resolve against the wrong folder there and leave a
 * blank page, so those go to the network like any unknown URL.
 * @param {URL} url
 * @returns {string}
 */
function navigationTarget(url) {
  const path = url.origin + url.pathname;
  if (path === SHELL_URL || path === SHELL_URL + 'index.html') return SHELL_URL;
  return path;
}

/**
 * Precached files: cache first, network as a fallback (for example if the browser evicted an
 * entry). Responses from the network are passed through, never stored.
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function cacheFirst(request) {
  const cached = await fromCache(request);
  return cached || fetch(request);
}

/**
 * Looks a request up in this release's cache only. A broken or missing cache must not break
 * loading, so lookup errors fall through to the network.
 * @param {Request|string} key
 * @returns {Promise<Response|undefined>}
 */
async function fromCache(key) {
  try {
    return await caches.match(key, MATCH_OPTIONS);
  } catch (error) {
    return undefined;
  }
}

/**
 * Last resort for a navigation that neither the cache nor the network can answer.
 * @returns {Response}
 */
function offlinePage() {
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="dark light">' +
    '<title>PulseAuth is offline</title></head><body>' +
    '<h1>PulseAuth is offline</h1>' +
    '<p>This page is not saved for offline use on this device. ' +
    'Reconnect to the internet, then reload.</p>' +
    '<p><a href="' + escapeAttribute(SHELL_URL) + '">Open PulseAuth</a></p>' +
    '</body></html>';
  return new Response(html, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'",
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeAttribute(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
