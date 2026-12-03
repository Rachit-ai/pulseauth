import { useEffect, useId, useRef, useState } from 'react';
import ImportBackupFlow from '../ImportBackupFlow.jsx';
import Spinner from '../Spinner.jsx';
import { Download, Key, Lock, QrCode, Upload } from '../Icons.jsx';
import { useApp } from '../AppContext.js';
import { formatDateTime, formatRelative } from '../../lib/format.js';
import { Callout, GroupTitle, PanelHeader } from './SettingsParts.jsx';

/**
 * Settings → Backup (spec §7):
 * - "Last backup: <date> (<relative>)" or "Never" (meta.lastBackupAt lives inside the vault).
 * - "Download encrypted backup" → actions.exportBackup(), which records lastBackupAt, downloads the
 *   encrypted envelope and reports the result with its own toast.
 * - "Import backup" → <ImportBackupFlow mode="vault" />, rendered here as a nested dialog.
 * - Why backups matter: they keep the passphrase that was in use when they were made, and browsers
 *   (Safari especially) may clear the storage of rarely used sites unless the app is installed.
 * Demo mode: both buttons are disabled with an explanation; nothing is ever saved there.
 */

/**
 * @param {{ onCreateVault: () => void }} props  closes Settings and starts vault creation (demo)
 */
export default function BackupSection({ onCreateVault }) {
  const { mode, meta, accounts, actions } = useApp();
  const accountCount = Array.isArray(accounts) ? accounts.length : 0;
  const isDemo = mode === 'demo';
  const [exporting, setExporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const mountedRef = useRef(false);
  const exportingRef = useRef(false);

  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const statusTitleId = `backup-${uid}-status`;
  const notesTitleId = `backup-${uid}-notes`;
  const moveTitleId = `backup-${uid}-move`;
  const moveHintId = `backup-${uid}-move-hint`;
  const actionsHintId = `backup-${uid}-actions-hint`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lastBackupAt =
    meta && typeof meta.lastBackupAt === 'number' && Number.isFinite(meta.lastBackupAt) ? meta.lastBackupAt : null;
  const changedSince =
    lastBackupAt !== null && !!meta && typeof meta.updatedAt === 'number' && meta.updatedAt > lastBackupAt;

  const onExport = async () => {
    if (isDemo || exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      // Success and failure are both reported by the app (toast); a success also updates
      // meta.lastBackupAt, which re-renders "Last backup" below.
      await actions.exportBackup();
    } catch {
      // exportBackup reports its own failures.
    } finally {
      exportingRef.current = false;
      if (mountedRef.current) setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PanelHeader
        title="Backup"
        description="A backup is a copy of your encrypted vault in a single file. Keep a recent one somewhere other than this device."
      />

      {isDemo ? (
        <Callout tone="info" icon={Lock} title="Backups need an encrypted vault">
          <p>
            Demo data is temporary and never saved, so there is nothing to back up and no vault to import into.
          </p>
          <button type="button" className="btn btn-primary mt-3" onClick={onCreateVault}>
            <Lock className="h-4 w-4" />
            Create Encrypted Vault
          </button>
        </Callout>
      ) : (
        <section aria-labelledby={statusTitleId} className="space-y-2">
          <GroupTitle id={statusTitleId}>Status</GroupTitle>
          <div className="rounded-xl border border-line p-4">
            <p className="text-sm text-fg">
              <span className="font-medium">Last backup:</span>{' '}
              {lastBackupAt !== null ? `${formatDateTime(lastBackupAt)} (${formatRelative(lastBackupAt)})` : 'Never'}
            </p>
            {lastBackupAt === null ? (
              <p className="hint mt-1">This vault has not been backed up yet.</p>
            ) : changedSince ? (
              <p className="hint mt-1">Accounts changed since then.</p>
            ) : null}
          </div>
        </section>
      )}

      <div className="space-y-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            className="btn btn-primary"
            onClick={onExport}
            disabled={isDemo}
            aria-disabled={exporting ? 'true' : undefined}
            aria-describedby={actionsHintId}
          >
            {exporting ? <Spinner /> : <Download className="h-4 w-4" />}
            Download encrypted backup
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setImportOpen(true)}
            disabled={isDemo}
            aria-describedby={actionsHintId}
          >
            <Upload className="h-4 w-4" />
            Import backup
          </button>
        </div>
        <p id={actionsHintId} className="hint">
          {isDemo
            ? 'Not available in demo mode.'
            : 'The download stays encrypted. Import adds the accounts from a backup file to this vault, or replaces the vault with it.'}
        </p>
      </div>

      <section aria-labelledby={moveTitleId} className="space-y-2">
        <GroupTitle id={moveTitleId}>Move to another device</GroupTitle>
        <p id={moveHintId} className="text-sm text-muted">
          {accountCount === 0
            ? 'Add an account first. Then you can show QR codes that copy your accounts to another device.'
            : 'Show QR codes that copy all your accounts to PulseAuth on your phone or another computer. Scan them with Add account → Scan QR there. Nothing is sent over the internet.'}
        </p>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => actions.openModal('move')}
          disabled={accountCount === 0}
          aria-describedby={moveHintId}
        >
          <QrCode className="h-4 w-4" />
          Move accounts to another device
        </button>
      </section>

      <section aria-labelledby={notesTitleId} className="space-y-2">
        <GroupTitle id={notesTitleId}>Good to know</GroupTitle>
        <Callout tone="info" icon={Key}>
          Each backup is encrypted with the master passphrase that was in use when it was made. After a passphrase
          change, older backups still need the old passphrase.
        </Callout>
        <Callout tone="warn">
          Browsers, Safari especially, may clear the storage of sites you rarely use unless PulseAuth is installed
          to the Home Screen. A recent backup is your way back if that happens.
        </Callout>
      </section>

      {importOpen ? <ImportBackupFlow mode="vault" onClose={() => setImportOpen(false)} /> : null}
    </div>
  );
}
