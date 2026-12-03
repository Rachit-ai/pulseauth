import { AlertTriangle, Download, Info, Refresh, Sparkles } from './Icons.jsx';

/**
 * Banners shown between the header and the account grid (spec §4.5, §7, §8), plus the storage
 * warning used on the welcome screen. Each is a labelled region so screen-reader users can find
 * it from the landmarks list; none of them steals focus or announces itself.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** A reminder shows again when the last backup is older than this. */
export const BACKUP_STALE_DAYS = 14;

/**
 * Which backup reminder applies, if any.
 * @param {{ lastBackupAt: number|null, updatedAt: number }|null|undefined} meta
 * @param {number} [now]
 * @returns {'never'|'changed'|'stale'|null}
 */
export function backupReminderKind(meta, now = Date.now()) {
  if (!meta) return null;
  if (meta.lastBackupAt === null || meta.lastBackupAt === undefined) return 'never';
  if (typeof meta.updatedAt === 'number' && meta.updatedAt > meta.lastBackupAt) return 'changed';
  if (now - meta.lastBackupAt > BACKUP_STALE_DAYS * DAY_MS) return 'stale';
  return null;
}

const BACKUP_COPY = {
  never: "Back up your vault: if this browser's storage is cleared, your accounts are gone.",
  changed: 'Accounts changed since your last backup.',
  stale: `Your last backup is more than ${BACKUP_STALE_DAYS} days old.`,
};

/**
 * Shared layout: icon + text on the left, actions on the right (stacked below 640 px).
 * @param {{ label: string, tone: 'warn'|'accent'|'neutral', icon: import('react').ReactNode,
 *   children: import('react').ReactNode, actions?: import('react').ReactNode }} props
 */
function BannerShell({ label, tone, icon, children, actions }) {
  const toneClass =
    tone === 'warn'
      ? 'border-warn/40 bg-warn/10'
      : tone === 'accent'
        ? 'border-accent/40 bg-accent/10'
        : 'border-line bg-elev';
  const iconClass = tone === 'warn' ? 'text-warn' : tone === 'accent' ? 'text-accent' : 'text-muted';
  return (
    <section
      aria-label={label}
      className={`flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${toneClass}`}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className={`mt-0.5 shrink-0 ${iconClass}`}>{icon}</span>
        <p className="text-sm text-fg">{children}</p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{actions}</div> : null}
    </section>
  );
}

/**
 * Persistent (not dismissible) notice while the demo is running.
 * @param {{ onCreateVault: () => void, onExit: () => void }} props
 */
export function DemoBanner({ onCreateVault, onExit }) {
  return (
    <BannerShell
      label="Demo mode"
      tone="warn"
      icon={<Sparkles className="h-5 w-5" />}
      actions={
        <>
          <button type="button" className="btn btn-primary" onClick={onCreateVault}>
            Create Encrypted Vault
          </button>
          <button type="button" className="btn btn-ghost" onClick={onExit}>
            Exit demo
          </button>
        </>
      }
    >
      <span className="font-medium">Demo mode</span> — sample data is temporary and not encrypted. Nothing is saved.
    </BannerShell>
  );
}

/**
 * Backup reminder. The caller decides visibility with backupReminderKind() and its own
 * session-only "Later" state.
 * @param {{ kind: 'never'|'changed'|'stale', lastBackupAt?: number|null, onBackup: () => void,
 *   onDismiss: () => void, busy?: boolean }} props
 */
export function BackupBanner({ kind, onBackup, onDismiss, busy = false }) {
  return (
    <BannerShell
      label="Backup reminder"
      tone="neutral"
      icon={<Download className="h-5 w-5" />}
      actions={
        <>
          <button type="button" className="btn btn-secondary" onClick={onBackup} disabled={busy}>
            <Download className="h-4 w-4" />
            Download backup
          </button>
          <button type="button" className="btn btn-ghost" onClick={onDismiss}>
            Later
          </button>
        </>
      }
    >
      {BACKUP_COPY[kind] || BACKUP_COPY.never}{' '}
      <span className="text-muted">The backup file stays encrypted with your master passphrase.</span>
    </BannerShell>
  );
}

/**
 * A new version is ready (or was activated by another tab). While the vault is unlocked the
 * button locks first, so the page never reloads with an open vault.
 * @param {{ unlocked: boolean, onApply: () => void, otherTab?: boolean }} props
 */
export function UpdateBanner({ unlocked, onApply, otherTab = false }) {
  return (
    <BannerShell
      label="Update available"
      tone="accent"
      icon={<Refresh className="h-5 w-5" />}
      actions={
        <button type="button" className="btn btn-primary" onClick={onApply}>
          {unlocked ? 'Lock & reload' : 'Reload'}
        </button>
      }
    >
      {otherTab
        ? 'PulseAuth was updated in another tab — reload to use the new version.'
        : 'Update ready — reload to use the new version.'}
      {unlocked ? <span className="text-muted"> Your vault locks first.</span> : null}
    </BannerShell>
  );
}

/** Local storage is blocked, so no vault can be saved in this browser profile. */
export function StorageBanner() {
  return (
    <div role="note" className="flex items-start gap-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-left">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warn" />
      <p className="text-sm text-fg">
        This browser is blocking local storage (private browsing or disabled site data), so a vault can&apos;t be saved
        here. Demo mode still works.
      </p>
    </div>
  );
}

/**
 * Small informational notice used on the pre-unlock screens.
 * @param {{ children: import('react').ReactNode, tone?: 'info'|'warn' }} props
 */
export function Notice({ children, tone = 'info' }) {
  const warn = tone === 'warn';
  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-left ${
        warn ? 'border-warn/40 bg-warn/10' : 'border-accent2/40 bg-accent2/10'
      }`}
    >
      {warn ? (
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warn" />
      ) : (
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-accent2" />
      )}
      <p className="text-sm text-fg">{children}</p>
    </div>
  );
}
