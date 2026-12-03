import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import PasswordInput from './PasswordInput.jsx';
import Spinner from './Spinner.jsx';
import TypeToConfirm, { isConfirmed } from './TypeToConfirm.jsx';
import { AppContext } from './AppContext.js';
import { useToast } from './Toast.jsx';
import { AlertTriangle, ArrowLeft, Check, FileJson, Lock, Upload } from './Icons.jsx';
import {
  MAX_BACKUP_BYTES,
  VaultError,
  backupFilename,
  createVault,
  exportBackup as exportStoredVault,
  hasVault,
  importBackup,
  inspectVault,
  lock as lockVault,
  parseBackup,
} from '../lib/vault.js';
import { mergeAccounts } from '../lib/accounts.js';
import { downloadText } from '../lib/download.js';
import { formatDateTime } from '../lib/format.js';

/**
 * Import a backup file (spec §7 "Import", CONTRACT §7). Renders its own Modal.
 *
 *   1. Pick a file (drop zone or "Choose backup file"). It is read locally with file.text() and
 *      validated by vault.parseBackup() BEFORE any passphrase is asked for; problems show inline.
 *   2. Enter that backup's passphrase → "Decrypting…" → vault.importBackup() (decrypt only; it never
 *      touches storage or the current key).
 *   3. mode 'vault' (inside the unlocked app): Merge (commit + mergeAccounts, duplicates skipped)
 *      or Replace. mode 'restore' (welcome / locked / damaged screens, no AppContext): Replace only.
 *
 * Replace: when a vault is stored, the user types REPLACE, a safety backup of the stored envelope is
 * downloaded first (exported as found if it is damaged) and only then is the vault overwritten with
 * createVault(backupPassphrase, payload, { overwrite: true }); the backup's passphrase becomes the
 * master passphrase. Without a stored vault there is nothing to back up or confirm, and the vault is
 * created with overwrite: false, so a vault created meanwhile in another tab is never clobbered.
 *
 * Every failure (unreadable or hostile file, wrong passphrase, failed safety download, storage
 * full) stops before anything is written, so the current vault stays untouched. The backup
 * passphrase and the decrypted payload live only in this component's state and are dropped when
 * the flow finishes or closes (best-effort: JavaScript cannot wipe strings).
 */

const CONFIRM_WORD = 'REPLACE';
const SAFETY_PREFIX = 'pulseauth-safety-backup';
const TOTAL_STEPS = 3;
const TOO_BIG_MESSAGE = 'This file is larger than 5 MB, far too big to be a PulseAuth backup.';
const READ_FAILED_MESSAGE = "This file couldn't be read. Try choosing it again.";
const BAD_PASSPHRASE_MESSAGE = 'Incorrect passphrase or damaged backup.';

/** @typedef {'file'|'passphrase'|'choose'|'confirm'} Step */
/** @typedef {null|'reading'|'decrypting'|'merging'|'replacing'} Working */
/** @typedef {'pass'|'heading'|'confirm'|'chooseFile'} FocusTarget */
/** @typedef {import('../lib/vault.js').Payload} Payload */

/** @param {number} n @param {string} noun */
function plural(n, noun) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * File → text: Blob.text() where available, FileReader otherwise (older Safari). Local only.
 * @param {File} file
 * @returns {Promise<string>}
 */
function readFileText(file) {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsText(file);
  });
}

/**
 * The backup's `exportedAt` (not secret: it only helps pick the right passphrase), or null.
 * @param {string} text file contents that parseBackup() already accepted
 * @returns {number|null}
 */
function readExportedAt(text) {
  try {
    const obj = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    const value = obj && typeof obj.exportedAt === 'string' ? Date.parse(obj.exportedAt) : Number.NaN;
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** @param {{ types?: ReadonlyArray<string>|DOMStringList }|null|undefined} dataTransfer */
function carriesFiles(dataTransfer) {
  if (!dataTransfer || !dataTransfer.types) return false;
  return Array.from(/** @type {ArrayLike<string>} */ (dataTransfer.types)).includes('Files');
}

/**
 * @param {{ added: number, skipped: number, demo: boolean }} result
 */
function importedMessage({ added, skipped, demo }) {
  let text = `Imported ${plural(added, 'account')}`;
  if (skipped > 0) text += ` (${plural(skipped, 'duplicate')} skipped)`;
  if (demo) text += ' (demo — not saved)';
  return text;
}

/**
 * @param {{ title?: string, children: import('react').ReactNode }} props
 */
function ErrorAlert({ title, children }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-fg"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <div className="min-w-0">
        {title ? <p className="font-semibold">{title}</p> : null}
        <p className={title ? 'mt-0.5 text-muted' : ''}>{children}</p>
      </div>
    </div>
  );
}

/**
 * @param {{ number: number, title: string, headingRef: import('react').RefObject<HTMLHeadingElement> }} props
 */
function StepHeading({ number, title, headingRef }) {
  return (
    <div className="space-y-1">
      <p className="section-title">
        Step {number} of {TOTAL_STEPS}
      </p>
      <h3 ref={headingRef} tabIndex={-1} className="rounded-md text-base font-semibold text-fg">
        {title}
      </h3>
    </div>
  );
}

/**
 * @param {{ info: { name: string, exportedAt: number|null }, onChangeFile: () => void, disabled: boolean }} props
 */
function FileSummary({ info, onChangeFile, disabled }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-elev py-1.5 pl-3 pr-1.5">
      <FileJson className="h-5 w-5 shrink-0 text-muted" />
      <div className="min-w-0 flex-1 py-1">
        <p className="truncate text-sm font-medium text-fg" title={info.name}>
          {info.name}
        </p>
        <p className="hint">
          {info.exportedAt !== null ? `Exported ${formatDateTime(info.exportedAt)}` : 'Export date unknown'}
        </p>
      </div>
      <button type="button" className="btn btn-ghost shrink-0 px-3" onClick={onChangeFile} disabled={disabled}>
        Change file
      </button>
    </div>
  );
}

/**
 * @param {{
 *   mode?: 'restore'|'vault',
 *   onClose: () => void,
 *   onRestored?: (payload: Payload) => void,
 * }} props
 */
export default function ImportBackupFlow({ mode = 'vault', onClose, onRestored }) {
  // Null on the welcome / locked / damaged screens (restore mode); useToast() works everywhere.
  const ctx = useContext(AppContext);
  const toast = useToast();
  const vaultMode = mode !== 'restore' && ctx !== null && ctx !== undefined;
  const isDemo = vaultMode && ctx.mode === 'demo';

  const reactId = useId();
  const baseId = `import-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const formId = `${baseId}-form`;
  const confirmId = `${baseId}-confirm`;

  const [step, setStep] = useState(/** @type {Step} */ ('file'));
  const [working, setWorking] = useState(/** @type {Working} */ (null));
  const [file, setFile] = useState(/** @type {{ name: string, exportedAt: number|null }|null} */ (null));
  const [envelope, setEnvelope] = useState(/** @type {object|null} */ (null));
  const [passphrase, setPassphrase] = useState('');
  const [payload, setPayload] = useState(/** @type {Payload|null} */ (null));
  const [fileError, setFileError] = useState('');
  const [passError, setPassError] = useState('');
  const [actionError, setActionError] = useState('');
  const [confirmText, setConfirmText] = useState('');
  /** What a Replace would overwrite, captured when the Replace step opens. */
  const [target, setTarget] = useState(
    /** @type {{ exists: boolean, state: 'none'|'ok'|'damaged'|'unsupported' }} */ ({ exists: false, state: 'none' }),
  );
  const [dragDepth, setDragDepth] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState(/** @type {{ target: FocusTarget, n: number }|null} */ (null));

  const fileInputRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const chooseButtonRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const dropZoneRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const passRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const headingRef = useRef(/** @type {HTMLHeadingElement|null} */ (null));
  const mountedRef = useRef(false);
  /** Latest callbacks and context for code that resumes after an await. */
  const latest = useRef({ ctx, onClose, onRestored, toast });
  useLayoutEffect(() => {
    latest.current = { ctx, onClose, onRestored, toast };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A file dropped anywhere outside the drop zone must not make the browser open it (and leave
  // the app). Only file drags are touched; the zone handles its own events.
  useEffect(() => {
    /** @param {DragEvent} event */
    const outsideZone = (event) =>
      !(dropZoneRef.current && event.target instanceof Node && dropZoneRef.current.contains(event.target));
    /** @param {DragEvent} event */
    const onWindowDragOver = (event) => {
      if (!outsideZone(event) || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };
    /** @param {DragEvent} event */
    const onWindowDrop = (event) => {
      if (outsideZone(event) && carriesFiles(event.dataTransfer)) event.preventDefault();
    };
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('drop', onWindowDrop);
    return () => {
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('drop', onWindowDrop);
    };
  }, []);

  // Focus moves after the re-render that re-enables the controls.
  useEffect(() => {
    if (!focusRequest || working) return;
    /** @type {HTMLElement|null} */
    let el = null;
    if (focusRequest.target === 'pass') el = passRef.current;
    else if (focusRequest.target === 'confirm') el = document.getElementById(confirmId);
    else if (focusRequest.target === 'chooseFile') el = chooseButtonRef.current;
    else el = headingRef.current;
    if (el) el.focus();
  }, [focusRequest, working, confirmId]);

  /** @param {FocusTarget} focusTarget */
  const requestFocus = (focusTarget) =>
    setFocusRequest((prev) => ({ target: focusTarget, n: (prev ? prev.n : 0) + 1 }));

  const busy = working !== null;
  const accountCount = payload ? payload.accounts.length : 0;
  const currentCount = vaultMode && Array.isArray(ctx.accounts) ? ctx.accounts.length : 0;
  const ctxAccounts = vaultMode ? ctx.accounts : null;

  /** Merge preview: how many accounts would be added / skipped as duplicates right now. */
  const preview = useMemo(() => {
    if (!payload || !Array.isArray(ctxAccounts)) return null;
    const result = mergeAccounts(ctxAccounts, payload.accounts);
    return { added: result.added, skipped: result.skipped };
  }, [payload, ctxAccounts]);

  // -------------------------------------------------------------------------------------------
  // Step 1: file
  // -------------------------------------------------------------------------------------------

  /** @param {File|null|undefined} picked */
  const handleFile = async (picked) => {
    if (!picked || busy) return;
    setFileError('');
    if (picked.size > MAX_BACKUP_BYTES) {
      // Checked before reading, so a huge file is never loaded into memory.
      setFileError(TOO_BIG_MESSAGE);
      return;
    }
    setWorking('reading');
    let text;
    try {
      text = await readFileText(picked);
    } catch {
      if (!mountedRef.current) return;
      setWorking(null);
      setFileError(READ_FAILED_MESSAGE);
      return;
    }
    if (!mountedRef.current) return;

    let parsed;
    try {
      parsed = parseBackup(text, picked.size);
    } catch (err) {
      setWorking(null);
      // VaultError messages never echo file contents.
      setFileError(err instanceof VaultError ? err.message : 'This file is not a valid PulseAuth backup.');
      return;
    }

    setWorking(null);
    setEnvelope(parsed);
    setFile({ name: String(picked.name || 'Backup file'), exportedAt: readExportedAt(text) });
    setPassphrase('');
    setPassError('');
    setPayload(null);
    setActionError('');
    setStep('passphrase');
    setAnnouncement('Backup file accepted. Enter its passphrase.');
    requestFocus('pass');
  };

  /** @param {import('react').ChangeEvent<HTMLInputElement>} event */
  const onFileInputChange = (event) => {
    const input = event.target;
    const picked = input.files && input.files.length > 0 ? input.files[0] : null;
    // Reset so choosing the same file again still fires a change event.
    input.value = '';
    handleFile(picked);
  };

  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDragEnter = (event) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDragDepth((depth) => depth + 1);
  };

  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDragOver = (event) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  };

  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDragLeave = (event) => {
    if (!carriesFiles(event.dataTransfer)) return;
    setDragDepth((depth) => Math.max(0, depth - 1));
  };

  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDrop = (event) => {
    event.preventDefault();
    setDragDepth(0);
    const files = event.dataTransfer ? event.dataTransfer.files : null;
    if (!files || files.length === 0) return;
    if (files.length > 1) {
      setFileError('Drop one backup file at a time.');
      return;
    }
    handleFile(files[0]);
  };

  const startOver = () => {
    if (busy) return;
    setPassphrase('');
    setPayload(null);
    setEnvelope(null);
    setFile(null);
    setFileError('');
    setPassError('');
    setActionError('');
    setConfirmText('');
    setStep('file');
    setAnnouncement('');
    requestFocus('chooseFile');
  };

  // -------------------------------------------------------------------------------------------
  // Step 2: passphrase
  // -------------------------------------------------------------------------------------------

  /** Captures what Replace would overwrite and opens the Replace step. */
  const openReplaceStep = () => {
    const exists = hasVault();
    const inspected = exists ? inspectVault() : { state: /** @type {'none'} */ ('none') };
    setTarget({ exists, state: exists ? inspected.state : 'none' });
    setConfirmText('');
    setActionError('');
    setStep('confirm');
    requestFocus(exists ? 'confirm' : 'heading');
  };

  /** @param {import('react').FormEvent} event */
  const onDecrypt = async (event) => {
    event.preventDefault();
    if (busy || !envelope) return;
    if (!passphrase) {
      setPassError('Enter the passphrase of this backup.');
      requestFocus('pass');
      return;
    }
    setPassError('');
    setWorking('decrypting');
    setAnnouncement('Decrypting…');
    /** @type {Payload} */
    let decrypted;
    try {
      decrypted = await importBackup(/** @type {any} */ (envelope), passphrase);
    } catch (err) {
      if (!mountedRef.current) return;
      setWorking(null);
      setAnnouncement('');
      setPassphrase('');
      setPassError(err instanceof VaultError && err.code === 'NO_CRYPTO' ? err.message : BAD_PASSPHRASE_MESSAGE);
      requestFocus('pass');
      return;
    }
    if (!mountedRef.current) return;
    setWorking(null);
    setPayload(decrypted);
    setAnnouncement(`Backup decrypted: ${plural(decrypted.accounts.length, 'account')} in this backup.`);
    if (vaultMode) {
      setActionError('');
      setStep('choose');
      requestFocus('heading');
    } else {
      openReplaceStep();
    }
  };

  // -------------------------------------------------------------------------------------------
  // Step 3: merge or replace
  // -------------------------------------------------------------------------------------------

  const onMerge = async () => {
    const current = latest.current.ctx;
    if (busy || !payload || !current || typeof current.commit !== 'function') return;
    setWorking('merging');
    setActionError('');
    setAnnouncement('Merging…');
    const incoming = payload.accounts;
    /** @type {{ added: number, skipped: number }|null} */
    let result = null;
    let ok = false;
    try {
      ok =
        (await current.commit((accounts) => {
          const merged = mergeAccounts(accounts, incoming);
          result = { added: merged.added, skipped: merged.skipped };
          return merged.accounts;
        })) === true;
    } catch {
      ok = false;
    }
    if (!mountedRef.current) return;
    setWorking(null);
    if (!ok || !result) {
      setAnnouncement('');
      setActionError('Nothing was imported. Your vault is unchanged.');
      return;
    }
    const { toast: notify, onClose: close } = latest.current;
    setPassphrase('');
    setPayload(null);
    setEnvelope(null);
    notify(importedMessage({ ...result, demo: isDemo }), { tone: 'success', duration: 4000 });
    if (typeof close === 'function') close();
  };

  const backToChoose = () => {
    if (busy) return;
    setConfirmText('');
    setActionError('');
    setStep('choose');
    requestFocus('heading');
  };

  const onReplace = async () => {
    if (busy || !payload) return;
    const existsNow = hasVault();
    if (existsNow && !target.exists) {
      // A vault appeared (another tab?) after this step opened: show what will be overwritten first.
      openReplaceStep();
      setActionError('A vault now exists on this device. Read what replacing it means, then confirm.');
      return;
    }
    if (existsNow && !isConfirmed(confirmText, CONFIRM_WORD)) return;

    setWorking('replacing');
    setActionError('');

    /** @type {string|null} */
    let safetyFile = null;
    if (existsNow) {
      // 1. Safety backup of the stored envelope (as found when damaged). Stop on any failure.
      setAnnouncement('Downloading a safety backup of the current vault…');
      try {
        const now = new Date();
        const backup = exportStoredVault(now);
        const filename = backupFilename(now, SAFETY_PREFIX);
        if (!downloadText(filename, backup.json)) {
          setWorking(null);
          setAnnouncement('');
          setActionError(
            'The safety backup could not be downloaded, so nothing was replaced. Allow downloads for this page and try again.',
          );
          return;
        }
        safetyFile = filename;
      } catch (err) {
        setWorking(null);
        setAnnouncement('');
        setActionError(
          `The safety backup could not be created, so nothing was replaced.${
            err instanceof VaultError ? ` ${err.message}` : ''
          }`,
        );
        return;
      }
    }

    // 2. Write the backup as the vault, encrypted under a fresh salt and IV.
    setAnnouncement('Deriving key…');
    /** @type {Payload} */
    let saved;
    try {
      saved = await createVault(passphrase, payload, { overwrite: existsNow });
    } catch (err) {
      if (!mountedRef.current) return;
      setWorking(null);
      setAnnouncement('');
      if (err instanceof VaultError && err.code === 'EXISTS') {
        openReplaceStep();
        setActionError(
          'A vault was created on this device in the meantime, perhaps in another tab. Nothing was replaced. Read what replacing it means, then confirm.',
        );
        return;
      }
      const detail = err instanceof VaultError ? err.message : 'The vault could not be written.';
      setActionError(`${detail} ${existsNow ? 'Your current vault is unchanged.' : 'Nothing was saved.'}`);
      return;
    }

    const { ctx: current, onRestored: restored, onClose: close, toast: notify } = latest.current;
    const canHandOver = vaultMode ? !!current && !!current.actions : typeof restored === 'function';
    if (!mountedRef.current || !canHandOver) {
      // The flow was closed (the app locked, for example) while the new vault was written. It is
      // safely stored; forget its key so nothing stays unlocked behind a locked screen.
      lockVault();
      return;
    }

    // 3. Hand the new vault to the app.
    setWorking(null);
    setPassphrase('');
    setPayload(null);
    setEnvelope(null);
    setConfirmText('');
    if (vaultMode) current.actions.replaceVault(saved);
    else restored(saved);
    notify(
      safetyFile
        ? 'Backup restored. Check your downloads for the safety backup of the previous vault.'
        : 'Backup restored',
      { tone: 'success', duration: safetyFile ? 6000 : 3000 },
    );
    if (typeof close === 'function') close();
  };

  // -------------------------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------------------------

  const title = vaultMode ? 'Import backup' : 'Restore from backup';
  const dragActive = dragDepth > 0;

  /** @type {import('react').ReactNode} */
  let body = null;
  /** @type {import('react').ReactNode} */
  let footer = null;

  const cancelButton = (
    <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
      Cancel
    </button>
  );

  const decryptedLine = (
    <p className="flex items-center gap-2 text-sm text-fg">
      <Check className="h-4 w-4 shrink-0 text-accent" />
      <span>
        Decrypted: <span className="font-semibold">{plural(accountCount, 'account')}</span> in this backup.
      </span>
    </p>
  );

  if (step === 'file') {
    body = (
      <div className="space-y-4">
        <StepHeading number={1} title="Choose a backup file" headingRef={headingRef} />
        <p className="text-sm text-muted">
          {vaultMode
            ? 'Add the accounts from a PulseAuth backup to this vault, or replace the vault with it.'
            : 'Recreate your vault on this device from a PulseAuth backup.'}{' '}
          The file is read only by this browser and stays encrypted until you enter its passphrase.
        </p>
        <div
          ref={dropZoneRef}
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={`flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
            dragActive ? 'border-accent bg-accent/10' : 'border-line'
          }`}
        >
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-elev text-muted">
            <FileJson className="h-6 w-6" />
          </span>
          <div className="space-y-1">
            <p className="text-sm font-medium text-fg">
              {dragActive ? 'Drop the file to check it' : 'Drag a backup file here'}
            </p>
            <p className="hint">A .json file named like pulseauth-backup-….json, up to 5 MB</p>
          </div>
          <button
            ref={chooseButtonRef}
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              if (!busy) fileInputRef.current?.click();
            }}
            aria-disabled={busy ? 'true' : undefined}
          >
            {working === 'reading' ? <Spinner /> : <Upload className="h-4 w-4" />}
            Choose backup file
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={onFileInputChange}
          />
        </div>
        {fileError ? <ErrorAlert title="This file can't be imported">{fileError}</ErrorAlert> : null}
      </div>
    );
    footer = cancelButton;
  } else if (step === 'passphrase' && file) {
    body = (
      <form id={formId} noValidate onSubmit={onDecrypt} className="space-y-4">
        <StepHeading number={2} title="Enter the backup's passphrase" headingRef={headingRef} />
        <FileSummary info={file} onChangeFile={startOver} disabled={busy} />
        <fieldset disabled={busy} className="min-w-0">
          <PasswordInput
            ref={passRef}
            id={`${baseId}-passphrase`}
            label="Backup passphrase"
            autoComplete="current-password"
            value={passphrase}
            onChange={(value) => {
              setPassphrase(value);
              if (passError) setPassError('');
            }}
            error={passError}
            hint="The master passphrase that was in use when this backup was made. Backups made before a passphrase change need the old passphrase."
            required
          />
        </fieldset>
      </form>
    );
    footer = (
      <>
        {cancelButton}
        <button type="submit" form={formId} className="btn btn-primary" aria-disabled={busy ? 'true' : undefined}>
          {working === 'decrypting' ? (
            <>
              <Spinner />
              Decrypting…
            </>
          ) : (
            <>
              <Lock className="h-4 w-4" />
              Decrypt backup
            </>
          )}
        </button>
      </>
    );
  } else if (step === 'choose' && file && payload) {
    const added = preview ? preview.added : 0;
    const skipped = preview ? preview.skipped : 0;
    let mergeText;
    if (accountCount === 0) mergeText = 'This backup contains no accounts, so there is nothing to add.';
    else if (added === 0) mergeText = 'Every account in this backup is already in this vault, so there is nothing to add.';
    else if (skipped === 0) mergeText = `Add all ${plural(added, 'account')} to this vault. None of them are here yet.`;
    else mergeText = `Add the ${plural(added, 'new account')} and skip ${plural(skipped, 'duplicate')}.`;

    body = (
      <div className="space-y-4">
        <StepHeading number={3} title="Merge or replace" headingRef={headingRef} />
        <FileSummary info={file} onChangeFile={startOver} disabled={busy} />
        {decryptedLine}
        <div className="space-y-3">
          <div className="rounded-xl border border-line p-4">
            <h4 className="text-sm font-semibold text-fg">Merge into this vault</h4>
            <p className="mt-1 text-sm text-muted">{mergeText}</p>
            {isDemo ? (
              <p className="hint mt-1">Demo mode: merged accounts are kept only until you leave the demo.</p>
            ) : null}
            <button
              type="button"
              className="btn btn-primary mt-3 w-full sm:w-auto"
              onClick={onMerge}
              disabled={added === 0}
              aria-disabled={busy ? 'true' : undefined}
            >
              {working === 'merging' ? (
                <>
                  <Spinner />
                  Merging…
                </>
              ) : added > 0 ? (
                `Merge ${plural(added, 'account')}`
              ) : (
                'Nothing to merge'
              )}
            </button>
          </div>

          {isDemo ? (
            <p className="hint">Replacing a vault needs an encrypted vault; demo mode has none.</p>
          ) : (
            <div className="rounded-xl border border-danger/40 p-4">
              <h4 className="text-sm font-semibold text-fg">Replace this vault</h4>
              <p className="mt-1 text-sm text-muted">
                Overwrite this vault ({plural(currentCount, 'account')}) with the backup. The backup&apos;s
                passphrase becomes your master passphrase.
              </p>
              <button
                type="button"
                className="btn btn-secondary mt-3 w-full text-danger sm:w-auto"
                onClick={openReplaceStep}
                aria-disabled={busy ? 'true' : undefined}
              >
                Replace vault…
              </button>
            </div>
          )}
        </div>
        {actionError ? <ErrorAlert>{actionError}</ErrorAlert> : null}
      </div>
    );
    footer = cancelButton;
  } else if (step === 'confirm' && file && payload) {
    const confirmed = isConfirmed(confirmText, CONFIRM_WORD);
    const unreadable = target.state === 'damaged' || target.state === 'unsupported';
    let headline;
    let replacedLine;
    if (vaultMode) {
      headline = 'Your current vault will be overwritten.';
      replacedLine = `The ${plural(currentCount, 'account')} in it ${currentCount === 1 ? 'is' : 'are'} replaced by the ${plural(accountCount, 'account')} from this backup.`;
    } else {
      headline = 'The vault stored on this device will be overwritten.';
      if (target.state === 'unsupported') {
        replacedLine = `It was made by a newer version of PulseAuth and can't be opened here. It is replaced by the ${plural(accountCount, 'account')} from this backup.`;
      } else if (target.state === 'damaged') {
        replacedLine = `It is damaged and can't be opened. It is replaced by the ${plural(accountCount, 'account')} from this backup.`;
      } else {
        replacedLine = `It is replaced by the ${plural(accountCount, 'account')} from this backup.`;
      }
    }

    body = (
      <div className="space-y-4">
        <StepHeading
          number={3}
          title={target.exists ? (vaultMode ? 'Replace this vault' : 'Replace the stored vault') : 'Restore the vault'}
          headingRef={headingRef}
        />
        <FileSummary info={file} onChangeFile={startOver} disabled={busy} />
        {decryptedLine}
        {target.exists ? (
          <>
            <div className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm">
              <p className="flex items-start gap-2 font-semibold text-fg">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <span>{headline}</span>
              </p>
              <ul className="mt-2 list-disc space-y-1.5 pl-6 text-muted marker:text-muted">
                <li>{replacedLine}</li>
                <li>
                  First, a safety backup of it downloads as{' '}
                  <span className="break-all font-mono text-fg">pulseauth-safety-backup-….json</span>.{' '}
                  {unreadable
                    ? 'It contains the stored data exactly as found, so a repair or a newer version of PulseAuth may still open it.'
                    : 'It stays encrypted with that vault’s passphrase.'}
                </li>
                <li>From then on, this backup&apos;s passphrase is the master passphrase that unlocks the vault.</li>
              </ul>
            </div>
            <fieldset disabled={busy} className="min-w-0">
              <TypeToConfirm id={confirmId} word={CONFIRM_WORD} value={confirmText} onChange={setConfirmText} />
            </fieldset>
          </>
        ) : (
          <p className="text-sm text-muted">
            PulseAuth creates an encrypted vault on this device with the {plural(accountCount, 'account')} from this
            backup. From now on, unlock it with this backup&apos;s passphrase.
          </p>
        )}
        {actionError ? <ErrorAlert title="Nothing was replaced">{actionError}</ErrorAlert> : null}
      </div>
    );
    footer = (
      <>
        {vaultMode ? (
          <button type="button" className="btn btn-secondary" onClick={backToChoose} disabled={busy}>
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
        ) : (
          cancelButton
        )}
        <button
          type="button"
          className={target.exists ? 'btn btn-danger' : 'btn btn-primary'}
          onClick={onReplace}
          disabled={target.exists && !confirmed}
          aria-disabled={busy ? 'true' : undefined}
        >
          {working === 'replacing' ? (
            <>
              <Spinner />
              Deriving key…
            </>
          ) : target.exists ? (
            'Replace vault'
          ) : (
            'Restore vault'
          )}
        </button>
      </>
    );
  }

  return (
    <Modal title={title} onClose={onClose} busy={busy} footer={footer}>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {body}
    </Modal>
  );
}
