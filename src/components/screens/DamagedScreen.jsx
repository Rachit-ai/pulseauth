import { useId, useState } from 'react';
import ScreenLayout from './ScreenLayout.jsx';
import EraseVaultPanel from './EraseVaultPanel.jsx';
import { AlertTriangle, ChevronDown, Upload } from '../Icons.jsx';

/**
 * The stored vault failed the structural check (damaged, or written by a newer version).
 * Nothing is ever deleted automatically: the user can restore a backup or, after a typed
 * confirmation, erase the vault.
 *
 * @param {{ message?: string, onRestore: () => void, onErased: () => void, onAbout?: () => void,
 *   banner?: import('react').ReactNode }} props
 */
export default function DamagedScreen({ message, onRestore, onErased, onAbout, banner }) {
  const baseId = `damaged-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [eraseOpen, setEraseOpen] = useState(false);

  return (
    <ScreenLayout onAbout={onAbout} top={banner}>
      <div className="flex items-center gap-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warn/15 text-warn">
          <AlertTriangle className="h-5 w-5" />
        </span>
        <h1 className="text-xl font-semibold text-fg">This vault can&apos;t be opened</h1>
      </div>
      <div className="mt-4 space-y-3 text-sm">
        {message ? <p className="text-fg">{message}</p> : null}
        <p className="text-muted">
          Nothing has been deleted. Restore a backup to replace it, or erase it to start over.
        </p>
      </div>

      <button type="button" className="btn btn-primary mt-6 w-full" onClick={onRestore}>
        <Upload className="h-4 w-4" />
        Import backup
      </button>

      <div className="mt-6 border-t border-line pt-4">
        <button
          type="button"
          className="btn btn-ghost -mx-2 px-2"
          aria-expanded={eraseOpen}
          aria-controls={`${baseId}-erase`}
          onClick={() => setEraseOpen((open) => !open)}
        >
          Erase vault…
          <ChevronDown className={`h-4 w-4 transition-transform ${eraseOpen ? 'rotate-180' : ''}`} />
        </button>
        <div id={`${baseId}-erase`} hidden={!eraseOpen} className="mt-3">
          <EraseVaultPanel onErased={onErased} />
        </div>
      </div>
    </ScreenLayout>
  );
}
