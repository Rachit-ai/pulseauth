import { useEffect, useId, useRef, useState } from 'react';
import Spinner from '../Spinner.jsx';
import { AlertTriangle, Camera, Image, QrCode } from '../Icons.jsx';
import { decodeFrame, loadJsQR, wipeCanvas } from '../../lib/qr.js';

/**
 * Live camera scanning (spec §5.1).
 *
 * - Nothing asks for camera permission until the user presses "Start camera".
 * - React 18 StrictMode-safe: each effect run owns its stream; a getUserMedia() that resolves
 *   after cleanup is stopped at once, so a double mount never leaves a camera running.
 * - About ten decodes per second, on a downscaled off-DOM canvas (≤ 640 px wide).
 * - On success every track is stopped and srcObject cleared BEFORE the text is handed on.
 * - Hiding the page pauses the camera; leaving the tab or closing the dialog stops it.
 *
 * @param {{
 *   active?: boolean,
 *   onText: (text: string) => void,
 *   onSwitchToUpload: () => void,
 *   onReset?: () => void,
 *   error?: string,
 * }} props
 */

const DECODE_INTERVAL_MS = 100;
const MAX_DECODE_WIDTH = 640;

/** @param {unknown} err */
export function cameraErrorMessage(err) {
  const name = err && typeof err === 'object' && 'name' in err ? String(/** @type {any} */ (err).name) : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was blocked. Allow the camera for this site in your browser settings, or upload a screenshot of the QR code instead.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy or unavailable. Close other apps that use it and try again.';
    default:
      return 'The camera could not be started.';
  }
}

export default function ScanTab({ active = true, autoStart = false, onText, onSwitchToUpload, onReset, error }) {
  const baseId = `scan-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  // autoStart: the user already asked to scan ("Scan next code"), so skip the Start camera step.
  const [wanted, setWanted] = useState(autoStart);
  const [phase, setPhase] = useState(/** @type {'idle'|'loading'|'scanning'|'paused'|'error'} */ ('idle'));
  const [cameraError, setCameraError] = useState('');
  const [devices, setDevices] = useState(/** @type {MediaDeviceInfo[]} */ ([]));
  const [deviceId, setDeviceId] = useState('');
  const [activeDeviceId, setActiveDeviceId] = useState('');
  const videoRef = useRef(/** @type {HTMLVideoElement|null} */ (null));
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  });

  const secure = typeof window !== 'undefined' && window.isSecureContext === true;
  const hasCamera =
    typeof navigator !== 'undefined' && !!navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';

  // Camera session: runs while the user wants the camera and this tab is shown.
  useEffect(() => {
    if (!wanted || !active) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;

    let cancelled = false;
    /** @type {MediaStream|null} */
    let stream = null;
    /** @type {number|null} */
    let frameHandle = null;
    /** @type {ReturnType<typeof setTimeout>|null} */
    let timer = null;
    /** @type {Function|null} */
    let jsQR = null;
    let lastDecode = 0;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const useFrameCallback = typeof video.requestVideoFrameCallback === 'function';

    const stopAll = () => {
      cancelled = true;
      if (frameHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(frameHandle);
      }
      frameHandle = null;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      stream = null;
      try {
        video.pause();
      } catch {
        // already paused
      }
      video.srcObject = null;
      wipeCanvas(canvas);
    };

    const scheduleNext = () => {
      if (cancelled) return;
      if (useFrameCallback) frameHandle = video.requestVideoFrameCallback(onFrame);
      else timer = setTimeout(onFrame, DECODE_INTERVAL_MS);
    };

    const onFrame = () => {
      frameHandle = null;
      timer = null;
      if (cancelled) return;
      const now = performance.now();
      if (useFrameCallback && now - lastDecode < DECODE_INTERVAL_MS) {
        scheduleNext();
        return;
      }
      lastDecode = now;
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (width > 0 && height > 0 && ctx && jsQR) {
        const scale = Math.min(1, MAX_DECODE_WIDTH / width);
        const w = Math.max(1, Math.round(width * scale));
        const h = Math.max(1, Math.round(height * scale));
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        /** @type {string|null} */
        let text = null;
        try {
          ctx.drawImage(video, 0, 0, w, h);
          text = decodeFrame(jsQR, ctx, w, h);
        } catch {
          text = null;
        }
        if (text) {
          // Camera off first, then hand the text on.
          stopAll();
          setWanted(false);
          setPhase('idle');
          onTextRef.current(text);
          return;
        }
      }
      scheduleNext();
    };

    const run = async () => {
      setPhase('loading');
      setCameraError('');
      try {
        jsQR = await loadJsQR();
      } catch (err) {
        if (cancelled) return;
        setWanted(false);
        setPhase('error');
        setCameraError(err instanceof Error && err.message ? err.message : 'The QR reader could not be loaded.');
        return;
      }
      if (cancelled) return;

      /** @type {MediaStreamConstraints} */
      const constraints = deviceId
        ? { video: { deviceId: { exact: deviceId } }, audio: false }
        : { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false };
      /** @type {MediaStream} */
      let granted;
      try {
        granted = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        if (cancelled) return;
        setWanted(false);
        setPhase('error');
        setCameraError(cameraErrorMessage(err));
        return;
      }
      if (cancelled) {
        // The effect was cleaned up while the permission prompt was open: release at once.
        for (const track of granted.getTracks()) track.stop();
        return;
      }
      stream = granted;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = granted;
      try {
        await video.play();
      } catch {
        // Muted inline playback normally starts by itself; decoding works once frames arrive.
      }
      if (cancelled) return;
      setPhase('scanning');

      try {
        const track = granted.getVideoTracks()[0];
        const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : null;
        if (settings && settings.deviceId) setActiveDeviceId(settings.deviceId);
        const list = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) setDevices(list.filter((device) => device.kind === 'videoinput'));
      } catch {
        // The camera picker is optional.
      }
      scheduleNext();
    };

    run();
    return stopAll;
  }, [wanted, active, deviceId]);

  // Pause when the page is hidden (another app, a locked phone): the camera goes off.
  useEffect(() => {
    if (!wanted) return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setWanted(false);
        setPhase('paused');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [wanted]);

  const start = () => {
    if (onReset) onReset();
    setCameraError('');
    setPhase('loading');
    setWanted(true);
  };

  const uploadInstead = (
    <button type="button" className="btn btn-secondary" onClick={onSwitchToUpload}>
      <Image className="h-4 w-4" />
      Upload an image instead
    </button>
  );

  if (!secure || !hasCamera) {
    return (
      <div className="space-y-4 py-2 text-center">
        <p className="flex items-start justify-center gap-2 text-sm text-fg">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          <span>{!secure ? 'The camera needs a secure (HTTPS) connection.' : "This browser can't use the camera here."}</span>
        </p>
        {uploadInstead}
      </div>
    );
  }

  const showVideo = wanted && (phase === 'loading' || phase === 'scanning');
  const message = cameraError || error || '';
  const selectedDevice = deviceId || activeDeviceId;

  return (
    <div className="space-y-4">
      <div
        className={`relative mx-auto aspect-square w-full max-w-sm overflow-hidden rounded-2xl border border-line bg-black ${
          showVideo ? '' : 'hidden'
        }`}
      >
        <video ref={videoRef} autoPlay muted playsInline aria-hidden="true" className="h-full w-full object-cover" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-[14%] rounded-2xl border-2 border-white/85 shadow-[0_0_0_9999px_rgba(0,0,0,0.38)]"
        />
        {phase === 'loading' ? (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm font-medium text-white">
            <Spinner className="h-4 w-4" />
            Loading scanner…
          </div>
        ) : null}
      </div>

      {showVideo ? (
        <div className="space-y-3 text-center">
          <p className="text-sm text-muted" role="status">
            {phase === 'scanning' ? 'Point the camera at the QR code. It is read on this device only.' : 'Starting the camera…'}
          </p>
          {devices.length > 1 ? (
            <div className="mx-auto max-w-sm text-left">
              <label htmlFor={`${baseId}-camera`} className="label">
                Camera
              </label>
              <select
                id={`${baseId}-camera`}
                className="input mt-1.5"
                value={selectedDevice}
                onChange={(event) => setDeviceId(event.target.value)}
              >
                {devices.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setWanted(false);
              setPhase('idle');
            }}
          >
            Stop camera
          </button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-accent">
            <QrCode className="h-7 w-7" />
          </span>
          <p className="max-w-sm text-sm text-muted">
            {phase === 'paused'
              ? 'Camera paused while the page was hidden.'
              : 'Scan the QR code the service shows when you turn on two-step verification. The camera image never leaves this device.'}
          </p>
          {message ? (
            <p role="alert" className="flex max-w-sm items-start gap-2 text-left text-sm text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{message}</span>
            </p>
          ) : null}
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" className="btn btn-primary" onClick={start}>
              <Camera className="h-4 w-4" />
              {phase === 'paused' ? 'Resume' : cameraError || error ? 'Try again' : 'Start camera'}
            </button>
            {cameraError ? uploadInstead : null}
          </div>
        </div>
      )}
    </div>
  );
}
