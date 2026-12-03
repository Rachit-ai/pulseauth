import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Modal from '../Modal.jsx';
import { useApp } from '../AppContext.js';
import { AlertTriangle, Camera, Image, Keyboard, Sparkles } from '../Icons.jsx';
import ScanTab from './ScanTab.jsx';
import UploadTab from './UploadTab.jsx';
import ReviewForm from './ReviewForm.jsx';
import MigrationSelect from './MigrationSelect.jsx';
import { isMigrationUri, isOtpauthUri, OtpauthError, parseMigration, parseOtpauth } from '../../lib/otpauth.js';
import { isEditableTarget } from '../../lib/shortcuts.js';

/**
 * Add account (spec §5): source tabs (Scan QR / Upload image / Enter manually) → Review & Save,
 * or → Google Authenticator import. One text handler serves every source; decoded content is
 * never echoed back to the user when it is not a setup code.
 *
 * Clean-up on close: unmounting stops the camera (ScanTab), qr.js has already wiped its
 * canvases and revoked object URLs, and the decoded text lives only in this component's state.
 *
 * @param {{ onClose: () => void }} props
 */

const NOT_SETUP_CODE = "This QR code isn't a two-step verification setup code.";

const TABS = [
  { id: 'scan', label: 'Scan QR', Icon: Camera },
  { id: 'upload', label: 'Upload image', Icon: Image },
  { id: 'manual', label: 'Enter manually', Icon: Keyboard },
];

/** Entry ids for migration drafts (React keys and checkbox ids; never derived from secrets). */
let entryCounter = 0;

function cameraLikely() {
  try {
    return Boolean(
      window.isSecureContext && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function',
    );
  } catch {
    return false;
  }
}

/** @param {DataTransfer} data */
function firstImage(data) {
  const files = Array.from(data.files || []);
  const file = files.find((item) => item.type && item.type.startsWith('image/'));
  if (file) return file;
  for (const item of Array.from(data.items || [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const blob = item.getAsFile();
      if (blob) return blob;
    }
  }
  return null;
}

/**
 * Merges one decoded export QR code into the batch list: same export (batch id) → same batch;
 * drafts are de-duplicated by type + secret across everything scanned so far; the scanned
 * indices are remembered so "K of N" is right even when a code is scanned twice.
 * @param {import('./MigrationSelect.jsx').Batch[]} batches
 * @param {{ drafts: any[], batch: { size: number, index: number, id: number|null }, unsupported: any[] }} result
 */
function mergeMigration(batches, result) {
  const info = result.batch || { size: 1, index: 0, id: null };
  const size = Number.isInteger(info.size) && info.size > 0 ? info.size : 1;
  const index = Number.isInteger(info.index) && info.index >= 0 ? info.index : 0;
  entryCounter += 1;
  const key = info.id !== null && info.id !== undefined ? `export-${info.id}` : `export-single-${entryCounter}`;

  const seen = new Set();
  for (const batch of batches) {
    for (const entry of batch.entries) seen.add(`${entry.draft.type}:${entry.draft.secret}`);
  }
  const fresh = [];
  for (const draft of result.drafts || []) {
    const signature = `${draft.type}:${draft.secret}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    entryCounter += 1;
    fresh.push({ uid: entryCounter, draft });
  }

  const position = batches.findIndex((batch) => batch.key === key);
  if (position < 0) {
    return [...batches, { key, size, scanned: [index], entries: fresh, unsupported: [...(result.unsupported || [])] }];
  }
  const current = batches[position];
  const repeat = current.scanned.includes(index);
  const merged = {
    ...current,
    size: Math.max(current.size, size),
    scanned: repeat ? current.scanned : [...current.scanned, index],
    entries: [...current.entries, ...fresh],
    unsupported: repeat ? current.unsupported : [...current.unsupported, ...(result.unsupported || [])],
  };
  return batches.map((batch, i) => (i === position ? merged : batch));
}

export default function AddAccountModal({ onClose }) {
  const { mode } = useApp();
  const baseId = `add-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [step, setStep] = useState(/** @type {'source'|'review'|'migration'} */ ('source'));
  const [tab, setTab] = useState(() => (cameraLikely() ? 'scan' : 'upload'));
  const [review, setReview] = useState(/** @type {{ draft: any, source: string, key: number }|null} */ (null));
  const [batches, setBatches] = useState(/** @type {import('./MigrationSelect.jsx').Batch[]} */ ([]));
  const [sourceError, setSourceError] = useState('');
  const [pendingBlob, setPendingBlob] = useState(/** @type {{ blob: Blob, id: number }|null} */ (null));
  /** True after "Scan next code": the camera starts without another tap. */
  const [autoStartScan, setAutoStartScan] = useState(false);
  const tabRefs = useRef(/** @type {Record<string, HTMLButtonElement|null>} */ ({}));
  const initialFocusRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const stepRef = useRef(step);
  stepRef.current = step;
  const counterRef = useRef(0);

  const handleText = useCallback((/** @type {string} */ raw, /** @type {string} */ source) => {
    const text = typeof raw === 'string' ? raw.trim() : '';
    setSourceError('');
    setPendingBlob(null);
    if (isOtpauthUri(text)) {
      try {
        const draft = parseOtpauth(text);
        counterRef.current += 1;
        setReview({ draft, source, key: counterRef.current });
        setStep('review');
      } catch (err) {
        setSourceError(err instanceof OtpauthError && err.message ? err.message : NOT_SETUP_CODE);
      }
      return;
    }
    if (isMigrationUri(text)) {
      try {
        const result = parseMigration(text);
        setBatches((current) => mergeMigration(current, result));
        setStep('migration');
      } catch (err) {
        setSourceError(err instanceof OtpauthError && err.message ? err.message : NOT_SETUP_CODE);
      }
      return;
    }
    // Never echo what was decoded: it may be anything, including someone else's data.
    setSourceError(NOT_SETUP_CODE);
  }, []);

  // Paste anywhere in the dialog: an image goes to Upload; an otpauth / export link pasted
  // outside a text field is handled directly. Text fields keep their normal paste behaviour.
  useEffect(() => {
    /** @param {ClipboardEvent} event */
    const onPaste = (event) => {
      const data = event.clipboardData;
      if (!data) return;
      const image = firstImage(data);
      if (image) {
        if (stepRef.current === 'review') return; // keep the draft being reviewed
        event.preventDefault();
        counterRef.current += 1;
        setSourceError('');
        setStep('source');
        setTab('upload');
        setPendingBlob({ blob: image, id: counterRef.current });
        return;
      }
      if (isEditableTarget(event.target)) return;
      const text = data.getData('text');
      if (text && (isOtpauthUri(text) || isMigrationUri(text))) {
        event.preventDefault();
        handleText(text, 'paste');
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [handleText]);

  const selectTab = (/** @type {string} */ id) => {
    setAutoStartScan(false);
    setTab(id);
    setSourceError('');
    setPendingBlob(null);
  };

  /** @param {import('react').KeyboardEvent<HTMLButtonElement>} event */
  const onTabKeyDown = (event) => {
    const index = TABS.findIndex((item) => item.id === tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const id = TABS[next].id;
    selectTab(id);
    tabRefs.current[id]?.focus();
  };

  const demoNote =
    mode === 'demo' ? (
      <div className="mb-4 flex items-start gap-2 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-fg">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
        <span>Demo mode: accounts you add here are not saved or encrypted. Create an encrypted vault to keep them.</span>
      </div>
    ) : null;

  const errorAlert = sourceError ? (
    <p role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-fg">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <span>{sourceError}</span>
    </p>
  ) : null;

  /** @type {import('react').ReactNode} */
  let body;
  let description = 'Scan the QR code the service shows, upload a screenshot of it, or type the setup key.';

  if (step === 'review' && review) {
    description = 'Check the details, then save.';
    body = (
      <>
        {errorAlert}
        <ReviewForm
          key={review.key}
          initialDraft={review.draft}
          source={/** @type {any} */ (review.source)}
          onDone={onClose}
          onBack={() => {
            setReview(null);
            setStep('source');
          }}
          onText={(text) => handleText(text, 'paste')}
        />
      </>
    );
  } else if (step === 'migration') {
    description = 'Accounts from an export QR code (PulseAuth or Google Authenticator).';
    body = (
      <>
        {errorAlert}
        <MigrationSelect
          batches={batches}
          onImported={onClose}
          onScanMore={() => {
            setStep('source');
            setAutoStartScan(true);
            setTab(cameraLikely() ? 'scan' : 'upload');
          }}
          onBack={() => {
            setBatches([]);
            setAutoStartScan(false);
            setStep('source');
          }}
        />
      </>
    );
  } else {
    body = (
      <>
        <div role="tablist" aria-label="How to add the account" className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-elev p-1">
          {TABS.map(({ id, label, Icon }) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                ref={(element) => {
                  tabRefs.current[id] = element;
                  if (selected) initialFocusRef.current = element;
                }}
                id={`${baseId}-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${baseId}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(id)}
                onKeyDown={onTabKeyDown}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors sm:flex-row sm:gap-2 sm:text-sm ${
                  selected ? 'bg-card text-fg shadow-sm ring-1 ring-line' : 'text-muted hover:text-fg'
                }`}
              >
                <Icon className={`h-4 w-4 ${selected ? 'text-accent' : ''}`} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
        <div id={`${baseId}-panel`} role="tabpanel" aria-labelledby={`${baseId}-tab-${tab}`} className="mt-4">
          {tab === 'scan' ? (
            <ScanTab
              active
              autoStart={autoStartScan}
              onText={(text) => handleText(text, 'scan')}
              onSwitchToUpload={() => selectTab('upload')}
              onReset={() => setSourceError('')}
              error={sourceError}
            />
          ) : null}
          {tab === 'upload' ? (
            <UploadTab
              onText={(text) => handleText(text, 'upload')}
              pendingBlob={pendingBlob}
              onReset={() => setSourceError('')}
              error={sourceError}
            />
          ) : null}
          {tab === 'manual' ? (
            <>
              {errorAlert}
              <ReviewForm key="manual" source="manual" initialDraft={null} onDone={onClose} onText={(text) => handleText(text, 'paste')} />
            </>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <Modal title="Add account" description={description} onClose={onClose} size="lg" initialFocusRef={initialFocusRef}>
      {demoNote}
      {body}
    </Modal>
  );
}
