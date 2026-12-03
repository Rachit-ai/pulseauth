import { useId } from 'react';
import { useApp } from './AppContext.js';
import { Plus } from './Icons.jsx';

/**
 * Empty vault (spec §6 "Empty state"): an inline-SVG illustration, "Add your first account" and
 * one primary action that opens the Add Account modal.
 *
 * The illustration is decorative (aria-hidden) and drawn only with theme tokens (fill-/stroke-
 * utilities over the CSS variables), so it follows the light and dark themes without any extra
 * code. The "Add account" button carries a fixed id: DeleteAccountDialog moves keyboard focus to
 * it when the last account is removed.
 */

/** Also referenced by DeleteAccountDialog.jsx (focus target after the last account is deleted). */
const ADD_BUTTON_ID = 'pa-empty-add';

/** An account card with a code and a countdown ring, a shield badge and a faint pulse orbit. */
function Illustration() {
  return (
    <svg viewBox="0 0 176 128" className="h-32 w-44" fill="none" aria-hidden="true" focusable="false">
      <circle cx="88" cy="66" r="58" className="fill-accent/5" />
      <circle
        cx="88"
        cy="66"
        r="58"
        className="stroke-accent/30"
        strokeWidth="1"
        strokeDasharray="1.5 6"
        strokeLinecap="round"
      />

      <rect x="32" y="38" width="112" height="62" rx="14" className="fill-card stroke-line" strokeWidth="1.5" />
      <rect x="44" y="50" width="16" height="16" rx="5" className="fill-accent/20" />
      <rect x="66" y="52" width="40" height="5" rx="2.5" className="fill-muted/40" />
      <rect x="66" y="61" width="26" height="4" rx="2" className="fill-muted/25" />

      <g className="fill-fg/70">
        <rect x="44" y="76" width="8" height="12" rx="2" />
        <rect x="55" y="76" width="8" height="12" rx="2" />
        <rect x="66" y="76" width="8" height="12" rx="2" />
        <rect x="81" y="76" width="8" height="12" rx="2" />
        <rect x="92" y="76" width="8" height="12" rx="2" />
        <rect x="103" y="76" width="8" height="12" rx="2" />
      </g>

      <circle cx="127" cy="82" r="8" className="stroke-line" strokeWidth="3" />
      <circle
        cx="127"
        cy="82"
        r="8"
        className="stroke-accent"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="50.27"
        strokeDashoffset="12.57"
        transform="rotate(-90 127 82)"
      />

      <path
        d="M144 20l12 4.5v8.5c0 7.6-5 13.4-12 15.75c-7-2.35-12-8.15-12-15.75v-8.5Z"
        className="fill-accent stroke-card"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path
        d="M139 33.5l3.5 3.5l6.5-6.75"
        className="stroke-on-accent"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function EmptyState() {
  const { mode, actions, prefs } = useApp();
  const headingId = `empty-state-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const shortcutsOn = !prefs || prefs.shortcutsEnabled !== false;

  return (
    <section
      aria-labelledby={headingId}
      className="card mx-auto flex w-full max-w-xl flex-col items-center px-6 py-10 text-center sm:px-10 sm:py-12"
    >
      <Illustration />

      <h2 id={headingId} className="mt-6 text-xl font-semibold tracking-tight text-fg">
        Add your first account
      </h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
        Scan the QR code a service shows when you turn on two-step verification, upload a screenshot of
        it, or type the setup key.
      </p>

      <button
        id={ADD_BUTTON_ID}
        type="button"
        className="btn btn-primary mt-6"
        onClick={() => actions.openModal('add')}
      >
        <Plus className="h-4 w-4" />
        Add account
      </button>

      {shortcutsOn ? (
        <p className="hint mt-3">
          or press <kbd className="kbd">N</kbd>
        </p>
      ) : null}

      <p className="mt-6 max-w-md text-sm leading-relaxed text-muted">
        <span className="font-medium text-fg">Moving from another device?</span> On that device, open Settings →
        Backup → Move accounts to another device. Then tap Add account here, choose Scan QR and scan its codes.
      </p>

      {mode === 'demo' ? (
        <p className="mt-6 max-w-sm border-t border-line pt-4 text-xs leading-relaxed text-muted">
          Demo mode: the sample accounts can be deleted, and anything you add here is temporary and not
          saved.
        </p>
      ) : null}
    </section>
  );
}
