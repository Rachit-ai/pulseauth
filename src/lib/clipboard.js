/**
 * Copy text (OTP codes, Transfer-QR secrets) to the clipboard.
 *
 * 1. navigator.clipboard.writeText: secure contexts, needs a user gesture. Called first, with no
 *    await before it, so the click's user activation is still valid.
 * 2. Fallback for embeds without clipboard permission: an off-screen readonly <textarea>,
 *    select(), document.execCommand('copy'), then the value is cleared and the element removed.
 *
 * The helper textarea is inserted next to the focused element's dialog (if any) so a modal's
 * focus trap never pulls focus away mid-copy, and focus + selection are restored afterwards.
 * Styles are set through CSSOM (el.style.x = …), which CSP `style-src 'self'` allows.
 * Never logs the copied text.
 */

/**
 * @param {string} text raw text to copy (codes: digits only, no grouping spaces)
 * @returns {Promise<boolean>} true if the text reached the clipboard
 */
export async function copyText(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');

  try {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    const secure = typeof window === 'undefined' || window.isSecureContext !== false;
    if (secure && clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(value);
      return true;
    }
  } catch {
    // Permission denied, document not focused, sandboxed iframe … try the legacy path.
  }
  return legacyCopy(value);
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function legacyCopy(value) {
  if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') {
    return false;
  }

  const previouslyFocused = /** @type {HTMLElement|null} */ (document.activeElement);
  const selection = typeof document.getSelection === 'function' ? document.getSelection() : null;
  const savedRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;

  const host =
    (previouslyFocused && previouslyFocused.closest && previouslyFocused.closest('[role="dialog"],[role="alertdialog"]')) ||
    document.body;

  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.readOnly = true; // no on-screen keyboard on mobile
  textarea.tabIndex = -1;
  textarea.setAttribute('aria-hidden', 'true');
  const style = textarea.style;
  style.position = 'fixed';
  style.top = '0';
  style.left = '-9999px';
  style.width = '1px';
  style.height = '1px';
  style.opacity = '0';
  style.pointerEvents = 'none';
  style.fontSize = '16px'; // prevents iOS zoom-on-focus

  let ok = false;
  host.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, value.length); // iOS ignores select() on readonly fields
    ok = document.execCommand('copy') === true;
  } catch {
    ok = false;
  } finally {
    textarea.value = '';
    textarea.remove();
    if (selection && savedRange) {
      try {
        selection.removeAllRanges();
        selection.addRange(savedRange);
      } catch {
        // Best effort only.
      }
    }
    if (previouslyFocused && previouslyFocused !== document.body && previouslyFocused.isConnected) {
      try {
        previouslyFocused.focus({ preventScroll: true });
      } catch {
        // Best effort only.
      }
    }
  }
  return ok;
}
