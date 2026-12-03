import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Spinner from '../Spinner.jsx';
import { AlertTriangle, Upload } from '../Icons.jsx';
import { decodeQrFromBlob, QrError } from '../../lib/qr.js';

/**
 * Decode a QR code from an image (spec §5.2): drag and drop, a file picker, or an image pasted
 * anywhere in the Add dialog (handed in as `pendingBlob`). The image is never previewed or kept:
 * it is the secret. qr.js wipes its canvases and revokes object URLs after every attempt.
 *
 * @param {{
 *   onText: (text: string) => void,
 *   pendingBlob?: { blob: Blob, id: number } | null,
 *   onReset?: () => void,
 *   error?: string,
 * }} props
 */
export default function UploadTab({ onText, pendingBlob, onReset, error }) {
  const baseId = `upload-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [dragDepth, setDragDepth] = useState(0);
  const inputRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const tokenRef = useRef(0);
  const mounted = useRef(true);
  const onTextRef = useRef(onText);
  const onResetRef = useRef(onReset);
  useEffect(() => {
    onTextRef.current = onText;
    onResetRef.current = onReset;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      tokenRef.current += 1;
    };
  }, []);

  const decode = useCallback(async (/** @type {Blob} */ blob) => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    if (onResetRef.current) onResetRef.current();
    setMessage('');
    setBusy(true);
    try {
      const text = await decodeQrFromBlob(blob);
      if (!mounted.current || token !== tokenRef.current) return;
      setBusy(false);
      onTextRef.current(text);
    } catch (err) {
      if (!mounted.current || token !== tokenRef.current) return;
      setBusy(false);
      setMessage(err instanceof QrError && err.message ? err.message : 'The image could not be read.');
    }
  }, []);

  useEffect(() => {
    if (pendingBlob && pendingBlob.blob) decode(pendingBlob.blob);
  }, [pendingBlob, decode]);

  /** @param {import('react').ChangeEvent<HTMLInputElement>} event */
  const onPick = (event) => {
    const file = event.target.files && event.target.files[0];
    // Reset so picking the same file again still fires a change event.
    event.target.value = '';
    if (file) decode(file);
  };

  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDragEnter = (event) => {
    event.preventDefault();
    setDragDepth((depth) => depth + 1);
  };
  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDragOver = (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };
  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDragLeave = (event) => {
    event.preventDefault();
    setDragDepth((depth) => Math.max(0, depth - 1));
  };
  /** @param {import('react').DragEvent<HTMLDivElement>} event */
  const onDrop = (event) => {
    event.preventDefault();
    setDragDepth(0);
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
    const file = files.find((item) => item.type.startsWith('image/')) || files[0];
    if (file) decode(file);
    else setMessage('Drop an image file of the QR code.');
  };

  const shown = message || error || '';
  const dragging = dragDepth > 0;

  return (
    <div className="space-y-3">
      <div
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        aria-busy={busy}
        className={`flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
          dragging ? 'border-accent bg-accent/10' : 'border-line bg-elev/50'
        }`}
      >
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-accent">
          {busy ? <Spinner className="h-6 w-6" /> : <Upload className="h-6 w-6" />}
        </span>
        <p id={`${baseId}-hint`} className="max-w-xs text-sm text-muted">
          {busy
            ? 'Reading QR code…'
            : 'Drop, paste (Ctrl+V / Cmd+V) or choose a screenshot of the QR code. Up to 10 MB and 4096 px.'}
        </p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          aria-describedby={`${baseId}-hint`}
        >
          Choose image
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={onPick}
        />
      </div>
      {busy ? (
        <p className="sr-only" role="status">
          Reading QR code…
        </p>
      ) : null}
      {shown && !busy ? (
        <p role="alert" className="flex items-start gap-2 text-sm text-danger">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{shown}</span>
        </p>
      ) : null}
      <p className="hint">The image is read on this device and is not kept or shown.</p>
    </div>
  );
}
