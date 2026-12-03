import { useId, useState } from 'react';
import TypeToConfirm, { isConfirmed } from '../TypeToConfirm.jsx';
import { AlertTriangle, Download, Trash } from '../Icons.jsx';
import { exportBackup, VaultError, wipe } from '../../lib/vault.js';
import { downloadText } from '../../lib/download.js';

/**
 * Typed-confirmation erase (spec §4.3): the user types DELETE, then "Erase vault" removes the
 * stored envelope. Never automatic. Optionally offers to download a copy of the stored data first
 * (it stays encrypted; useful when the passphrase may still turn up later).
 *
 * @param {{ onErased: () => void, offerDownload?: boolean }} props
 */
export default function EraseVaultPanel({ onErased, offerDownload = true }) {
  const [confirmText, setConfirmText] = useState('');
  const [error, setError] = useState('');
  const [downloadNote, setDownloadNote] = useState('');
  const errorId = `erase-error-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const confirmed = isConfirmed(confirmText, 'DELETE');

  const downloadCopy = () => {
    setError('');
    try {
      const { filename, json } = exportBackup();
      if (downloadText(filename, json)) setDownloadNote(`Downloaded ${filename}. It is still encrypted.`);
      else setDownloadNote('The copy could not be downloaded. Allow downloads for this page and try again.');
    } catch (err) {
      setDownloadNote(err instanceof VaultError ? err.message : 'The stored data could not be read.');
    }
  };

  const erase = () => {
    if (!confirmed) return;
    setError('');
    try {
      wipe();
    } catch (err) {
      setError(err instanceof VaultError ? err.message : 'The vault could not be erased.');
      return;
    }
    setConfirmText('');
    onErased();
  };

  return (
    <div className="space-y-4 rounded-xl border border-danger/40 bg-danger/5 p-4">
      <p className="flex items-start gap-2 text-sm text-fg">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
        <span>
          Erasing deletes the encrypted vault from this browser. Without a backup, every account in it is gone for good,
          and you will need each service&apos;s recovery codes to sign in again.
        </span>
      </p>
      {offerDownload ? (
        <div className="space-y-1.5">
          <button type="button" className="btn btn-secondary w-full" onClick={downloadCopy}>
            <Download className="h-4 w-4" />
            Download an encrypted copy first
          </button>
          {downloadNote ? (
            <p className="hint" role="status">
              {downloadNote}
            </p>
          ) : null}
        </div>
      ) : null}
      <TypeToConfirm word="DELETE" value={confirmText} onChange={setConfirmText} />
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
      <button
        type="button"
        className="btn btn-danger w-full"
        disabled={!confirmed}
        onClick={erase}
        aria-describedby={error ? errorId : undefined}
      >
        <Trash className="h-4 w-4" />
        Erase vault
      </button>
    </div>
  );
}
