import { useContext } from 'react';
import Modal from './Modal.jsx';
import { AppContext } from './AppContext.js';

/**
 * Keyboard shortcut reference (spec §6). Works with or without AppContext; inside the app it
 * shows whether single-key shortcuts are on and links to the setting that switches them.
 *
 * @param {{ onClose: () => void }} props
 */
export default function ShortcutsHelp({ onClose }) {
  const ctx = useContext(AppContext);
  const enabled = ctx ? ctx.prefs.shortcutsEnabled : true;
  const unlocked = ctx ? ctx.mode === 'unlocked' : true;

  const rows = [
    { keys: ['L'], text: unlocked ? 'Lock the vault' : 'Lock the vault (not available in demo mode)' },
    { keys: ['B'], text: 'Hide or show all codes' },
    { keys: ['/'], text: 'Search accounts' },
    { keys: ['N'], text: 'Add an account' },
    { keys: ['?'], text: 'Show this list' },
    { keys: ['Esc'], text: 'Clear the search, or close the open dialog' },
  ];

  const openSecurity = () => {
    if (ctx) ctx.actions.openModal('settings', { section: 'security' });
  };

  return (
    <Modal
      title="Keyboard shortcuts"
      description="Single-key shortcuts work whenever you are not typing in a field and no dialog is open."
      onClose={onClose}
      size="sm"
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <ul className="divide-y divide-line">
        {rows.map((row) => (
          <li key={row.keys.join('+')} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-sm text-fg">{row.text}</span>
            <span className="flex shrink-0 items-center gap-1">
              {row.keys.map((key) => (
                <kbd key={key} className="kbd">
                  {key}
                </kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted">
        {enabled ? 'Single-key shortcuts are on.' : 'Single-key shortcuts are off; only Esc works.'} You can switch them{' '}
        {enabled ? 'off' : 'on'} in{' '}
        {ctx ? (
          <button type="button" className="link" onClick={openSecurity}>
            Settings › Security
          </button>
        ) : (
          'Settings › Security'
        )}
        .
      </p>
    </Modal>
  );
}
