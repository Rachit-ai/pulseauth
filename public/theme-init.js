/*
 * PulseAuth theme bootstrap.
 *
 * Runs as a classic, parser-blocking script in <head> so a forced Light/Dark choice is applied
 * before the first paint (no flash of the wrong theme). It is an external file because the
 * Content-Security-Policy (script-src 'self') forbids inline scripts.
 *
 * It only reads the non-sensitive prefs object; "system" (or anything unexpected) leaves
 * data-theme unset so the CSS follows prefers-color-scheme. ES5 on purpose: no build step
 * touches files in public/.
 */
(function () {
  'use strict';
  try {
    var raw = window.localStorage.getItem('pulseauth:prefs');
    if (!raw) return;
    var prefs = JSON.parse(raw);
    var theme = prefs && prefs.theme;
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.setAttribute('data-theme', theme);
    }
  } catch (e) {
    // Storage disabled (private mode, sandboxed frame) or malformed JSON: follow the system theme.
  }
})();
