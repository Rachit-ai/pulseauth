import { useId, useState } from 'react';
import Segmented from '../Segmented.jsx';
import Switch from '../Switch.jsx';
import ChangePassphraseDialog from '../ChangePassphraseDialog.jsx';
import { Key, Lock } from '../Icons.jsx';
import { useApp } from '../AppContext.js';
import { DEFAULT_PREFS } from '../../lib/prefs.js';
import { Callout, GroupTitle, PanelHeader } from './SettingsParts.jsx';

/**
 * Settings → Security (spec §4.4, §6, §7):
 * - Auto-lock 1 / 5 / 15 min / Never (prefs.autoLockMinutes, 0 = Never) with a caution for Never.
 * - "Blur codes by default" (prefs.privacyBlur; setBlurred applies it to the cards immediately).
 * - "Keyboard shortcuts" (prefs.shortcutsEnabled, WCAG 2.1.4).
 * - "Change master passphrase" opens ChangePassphraseDialog, rendered here as a nested dialog.
 * Demo mode has no encrypted vault: auto-lock and the passphrase are replaced by an explanation and
 * a "Create Encrypted Vault" button; blur and shortcuts still work.
 */

const AUTO_LOCK_OPTIONS = [
  { value: 1, label: '1 min' },
  { value: 5, label: '5 min' },
  { value: 15, label: '15 min' },
  { value: 0, label: 'Never' },
];

/**
 * @param {{ onCreateVault: () => void }} props  closes Settings and starts vault creation (demo)
 */
export default function SecuritySection({ onCreateVault }) {
  const { mode, prefs, updatePrefs, setBlurred } = useApp();
  const current = prefs || DEFAULT_PREFS;
  const isDemo = mode === 'demo';
  const [changeOpen, setChangeOpen] = useState(false);

  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const autoLockTitleId = `security-${uid}-autolock`;
  const autoLockHintId = `security-${uid}-autolock-hint`;
  const privacyTitleId = `security-${uid}-privacy`;
  const passphraseTitleId = `security-${uid}-passphrase`;
  const never = current.autoLockMinutes === 0;

  /** @param {boolean} next */
  const onBlurChange = (next) => {
    updatePrefs({ privacyBlur: next });
    setBlurred(next); // apply to the cards right away, not only after the next unlock
  };

  return (
    <div className="space-y-6">
      <PanelHeader
        title="Security"
        description="When the vault locks, how codes are shown, and your master passphrase."
      />

      {isDemo ? (
        <Callout tone="info" icon={Lock} title="Auto-lock and the master passphrase need an encrypted vault">
          <p>
            Demo mode keeps sample data in memory only, so there is no vault to lock and no passphrase to
            change. Create an encrypted vault to use these settings.
          </p>
          <button type="button" className="btn btn-primary mt-3" onClick={onCreateVault}>
            <Lock className="h-4 w-4" />
            Create Encrypted Vault
          </button>
        </Callout>
      ) : (
        <section aria-labelledby={autoLockTitleId} className="space-y-2">
          <GroupTitle id={autoLockTitleId}>Auto-lock</GroupTitle>
          <Segmented
            name="auto-lock"
            value={current.autoLockMinutes}
            options={AUTO_LOCK_OPTIONS}
            onChange={(minutes) => updatePrefs({ autoLockMinutes: minutes })}
            aria-label="Auto-lock"
            aria-describedby={autoLockHintId}
          />
          <p id={autoLockHintId} className="hint">
            Locks the vault after this long without pointer, keyboard or touch activity, also while the tab is
            in the background.
          </p>
          {/* Mounted before the caution appears, so choosing Never is announced politely. */}
          <div aria-live="polite">
            {never ? (
              <Callout tone="warn">
                Your vault stays unlocked until you lock it or close the tab. Anyone with access to this device
                can see your codes.
              </Callout>
            ) : null}
          </div>
        </section>
      )}

      <section aria-labelledby={privacyTitleId} className="space-y-2">
        <GroupTitle id={privacyTitleId}>Privacy and keyboard</GroupTitle>
        <div className="divide-y divide-line rounded-xl border border-line px-4">
          <Switch
            label="Blur codes by default"
            description="Codes stay blurred until you hover over, focus or tap a card. The eye button in the header switches this too."
            checked={current.privacyBlur}
            onChange={onBlurChange}
          />
          <Switch
            label="Keyboard shortcuts"
            description="Single-key shortcuts: L lock, B blur, / search, N add, ? help"
            checked={current.shortcutsEnabled}
            onChange={(next) => updatePrefs({ shortcutsEnabled: next })}
          />
        </div>
      </section>

      {isDemo ? null : (
        <section aria-labelledby={passphraseTitleId} className="space-y-2">
          <GroupTitle id={passphraseTitleId}>Master passphrase</GroupTitle>
          <p className="text-sm text-muted">
            Re-encrypts the vault with a key derived from a new passphrase. Backups made before the change still
            need the old passphrase.
          </p>
          <button type="button" className="btn btn-secondary" onClick={() => setChangeOpen(true)}>
            <Key className="h-4 w-4" />
            Change master passphrase
          </button>
        </section>
      )}

      {changeOpen ? <ChangePassphraseDialog onClose={() => setChangeOpen(false)} /> : null}
    </div>
  );
}
