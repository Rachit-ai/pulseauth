/**
 * Save text as a file without any network request: Blob → object URL → temporary <a download>.
 *
 * Used for the encrypted backup and the pre-Replace safety backup (spec §7). Those files hold
 * only the encrypted envelope, never plaintext.
 *
 * Revocation: the object URL is revoked on a timer rather than immediately. iOS Safari shows a
 * "Download?" prompt and resolves the blob URL only after the user confirms; revoking at once
 * makes that download fail. The blob holds ciphertext only, so keeping it alive briefly is safe.
 */

const REVOKE_DELAY_MS = 40_000;

/**
 * @param {string} filename suggested file name, e.g. pulseauth-backup-2026-12-02-1405.json
 * @param {string} text file contents
 * @param {string} [mime]
 * @returns {boolean} true if the download was started
 */
export function downloadText(filename, text, mime = 'application/json') {
  if (
    typeof document === 'undefined' ||
    !document.body ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }

  /** @type {string|null} */
  let url = null;
  /** @type {HTMLAnchorElement|null} */
  let anchor = null;
  try {
    const blob = new Blob([text], { type: mime });
    url = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    return true;
  } catch {
    return false;
  } finally {
    if (anchor) anchor.remove();
    if (url) {
      const objectUrl = url;
      setTimeout(() => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Already revoked or unsupported: nothing to clean up.
        }
      }, REVOKE_DELAY_MS);
    }
  }
}
