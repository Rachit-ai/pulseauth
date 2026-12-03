import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import PasswordInput from './PasswordInput.jsx';
import Spinner from './Spinner.jsx';
import { AlertTriangle, Clock, Copy, Eye, EyeOff, Info, QrCode } from './Icons.jsx';
import { useApp } from './AppContext.js';
import { verifyPassphrase } from '../lib/vault.js';
import { OtpauthError, buildOtpauth } from '../lib/otpauth.js';
import { QrError, renderQrToCanvas, wipeCanvas } from '../lib/qr.js';
import { isNonDefault } from '../lib/accounts.js';
import { copyText } from '../lib/clipboard.js';
import { monogramHue, monogramLetter } from '../lib/format.js';
import { subscribe } from '../lib/ticker.js';

/**
 * Show Transfer QR (spec §7, CONTRACT §7): moves one account to another authenticator app.
 *
 * 1. Unlocked mode: the master passphrase is asked for again and checked with
 *    vault.verifyPassphrase() (PBKDF2, so the form shows "Deriving key…" and is disabled).
 *    Demo mode skips this step: the samples use public keys.
 * 2. The otpauth:// link from buildOtpauth(account) is drawn by renderQrToCanvas() (black modules on
 *    white with a quiet zone, in both themes) inside a white box, next to the account label, the
 *    secret key masked (Reveal / Hide, Copy) and, for non-default settings, a compatibility warning.
 * 3. After 60 s the QR code hides itself: the canvas is wiped (wipeCanvas) and the secret is no
 *    longer rendered. "Keep showing" restarts the 60 s (WCAG 2.2.1 Timing Adjustable: the countdown
 *    is the warning, and a polite announcement repeats it 20 s before the end). "Show again" asks
 *    for the passphrase again (demo mode: shows it straight away).
 *
 * Closing, unmounting and locking (the app closes every modal when it locks) wipe the canvas and
 * drop the revealed secret. The link text exists only inside the drawing effect; no secret goes into
 * an attribute, a URL or any log output. Wiping is best-effort: JavaScript cannot erase strings, and the
 * browser may keep copies of canvas pixels that page script cannot reach.
 *
 * Needs AppContext (unlocked or demo mode): mode, toast.
 *
 * @param {{ account: import('../lib/accounts.js').Account, onClose: () => void }} props
 */

/** @typedef {'verify'|'shown'|'hidden'} Stage */
/** @typedef {'pass'|'title'|'showAgain'} FocusTarget */

const SHOW_SECONDS = 60;
const SHOW_MS = SHOW_SECONDS * 1000;
/** Seconds left when screen-reader users are told the code is about to hide. */
const WARNING_SECONDS = 20;
/** Preferred on-screen QR size in CSS px; never below 240 (spec §7), smaller only on narrow phones. */
const QR_SIZE = 280;
const QR_MIN_SIZE = 240;
/** Horizontal padding of the white box around the canvas (p-3 on both sides). */
const QR_BOX_PADDING = 24;
/** Fixed-length mask, so the masked view does not even reveal the key's length. */
const SECRET_MASK = '•••• •••• •••• ••••';
const ALGORITHM_NAMES = Object.freeze({ SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' });

/** @param {string} secret canonical Base32 → groups of four ("JBSW Y3DP EHPK 3PXP") */
function groupSecret(secret) {
  return String(secret || '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** @param {string[]} items → "a", "a and b", "a, b and c" */
function joinList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * Warning for settings that some authenticator apps ignore (non-SHA-1, not 6 digits, not 30 s).
 * @param {import('../lib/accounts.js').Account} account
 */
function nonDefaultWarning(account) {
  /** @type {string[]} */
  const parts = [];
  if (account.algorithm !== 'SHA1') {
    parts.push(ALGORITHM_NAMES[/** @type {keyof typeof ALGORITHM_NAMES} */ (account.algorithm)] || String(account.algorithm));
  }
  if (account.digits !== 6) parts.push(`${account.digits} digits`);
  if (account.type === 'totp' && account.period !== 30) parts.push(`${account.period}-second codes`);
  if (parts.length === 0) return '';
  const these = parts.length === 1 ? 'this setting' : 'these settings';
  return `This account uses ${joinList(parts)}. Some authenticator apps ignore ${these} and will show different codes.`;
}

/**
 * Monogram + issuer + account name. Text renders as React children only (full text in `title`).
 * @param {{ account: import('../lib/accounts.js').Account,
 *           headingRef: import('react').RefObject<HTMLHeadingElement> }} props
 */
function AccountHeading({ account, headingRef }) {
  const issuer = String(account.issuer || '').trim();
  const name = String(account.name || '').trim();
  const primary = issuer || name || 'Unnamed account';
  const secondary = issuer && name ? name : '';
  return (
    <div className="flex items-center gap-3">
      <span
        className="monogram"
        style={{ '--mono-h': monogramHue(issuer || name) }}
        aria-hidden="true"
      >
        {monogramLetter(issuer, name)}
      </span>
      <h3 ref={headingRef} tabIndex={-1} className="min-w-0 flex-1 rounded-md">
        <span className="block truncate font-semibold text-fg" title={primary}>
          {primary}
        </span>
        {/* Keeps a space between the two lines in the heading's accessible name. */}{' '}
        {secondary ? (
          <span className="block truncate text-sm font-normal text-muted" title={secondary}>
            {secondary}
          </span>
        ) : null}
      </h3>
    </div>
  );
}

export default function TransferQrModal({ account, onClose }) {
  const { mode, toast } = useApp();
  const isDemo = mode === 'demo';

  const reactId = useId();
  const baseId = `transfer-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const formId = `${baseId}-form`;
  const secretId = `${baseId}-secret`;
  const countdownId = `${baseId}-countdown`;

  const [stage, setStage] = useState(/** @type {Stage} */ (isDemo ? 'shown' : 'verify'));
  const [passphrase, setPassphrase] = useState('');
  const [passError, setPassError] = useState('');
  const [verifying, setVerifying] = useState(false);
  /** Wall-clock ms at which the QR code hides; null while nothing is shown. */
  const [deadline, setDeadline] = useState(() => (isDemo ? Date.now() + SHOW_MS : null));
  const [remaining, setRemaining] = useState(SHOW_SECONDS);
  const [qr, setQr] = useState(
    /** @type {{ status: 'loading'|'ready'|'error', message: string, size: number }} */ ({
      status: 'loading',
      message: '',
      size: QR_SIZE,
    }),
  );
  const [revealed, setRevealed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState(/** @type {{ target: FocusTarget, n: number }|null} */ (null));

  const passRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const titleRef = useRef(/** @type {HTMLHeadingElement|null} */ (null));
  const showAgainRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const canvasRef = useRef(/** @type {HTMLCanvasElement|null} */ (null));
  const qrAreaRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const shownRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const mountedRef = useRef(false);
  /** True once the current showing has been hidden (the countdown may fire more than once). */
  const hiddenRef = useRef(false);
  /** Latest hide() for the ticker callback, which is registered once per showing. */
  const hideRef = useRef(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** @param {FocusTarget} target */
  const requestFocus = (target) => setFocusRequest((prev) => ({ target, n: (prev ? prev.n : 0) + 1 }));

  // Focus moves after the render that shows the target (and re-enables the form).
  useEffect(() => {
    if (!focusRequest || verifying) return;
    const targets = { pass: passRef, title: titleRef, showAgain: showAgainRef };
    const el = targets[focusRequest.target] ? targets[focusRequest.target].current : null;
    if (el && typeof el.focus === 'function') el.focus();
  }, [focusRequest, verifying]);

  const show = () => {
    hiddenRef.current = false;
    setRevealed(false);
    setQr((prev) => ({ status: 'loading', message: '', size: prev.size }));
    setRemaining(SHOW_SECONDS);
    setDeadline(Date.now() + SHOW_MS);
    setStage('shown');
    setAnnouncement(`QR code shown. It hides in ${SHOW_SECONDS} seconds.`);
    requestFocus('title');
  };

  useLayoutEffect(() => {
    hideRef.current = () => {
      if (hiddenRef.current) return;
      hiddenRef.current = true;
      // Wipe now, before React removes the canvas; the drawing effect's clean-up wipes it again.
      wipeCanvas(canvasRef.current);
      const active = document.activeElement;
      const shownArea = shownRef.current;
      const focusWasInside =
        !active || active === document.body || (shownArea !== null && shownArea.contains(active));
      setRevealed(false);
      setDeadline(null);
      setStage('hidden');
      setAnnouncement('The QR code and secret key are now hidden.');
      if (focusWasInside) requestFocus('showAgain');
    };
  });

  // Draw the QR code while it is shown; wipe the canvas whenever it stops being shown.
  useEffect(() => {
    if (stage !== 'shown' || !account) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let cancelled = false;

    /** @type {string} the otpauth:// link: it contains the secret, so it never leaves this effect */
    let text;
    try {
      text = buildOtpauth(account);
    } catch (err) {
      setQr({
        status: 'error',
        message: err instanceof OtpauthError ? err.message : 'This account could not be turned into a QR code.',
        size: QR_SIZE,
      });
      return undefined;
    }

    // 280 CSS px, or less on very narrow phones so the code never overflows (never below 240).
    const areaWidth = qrAreaRef.current ? qrAreaRef.current.clientWidth : 0;
    const size =
      areaWidth > 0 ? Math.max(QR_MIN_SIZE, Math.min(QR_SIZE, Math.floor(areaWidth - QR_BOX_PADDING))) : QR_SIZE;
    setQr({ status: 'loading', message: '', size });

    renderQrToCanvas(canvas, text, { size }).then(
      () => {
        // Finished after the code was hidden or the dialog closed: wipe what was just drawn.
        if (cancelled) wipeCanvas(canvas);
        else setQr((prev) => ({ ...prev, status: 'ready' }));
      },
      (err) => {
        wipeCanvas(canvas);
        if (cancelled) return;
        setQr({
          status: 'error',
          message: err instanceof QrError ? err.message : 'The QR code could not be drawn.',
          size,
        });
      },
    );

    return () => {
      cancelled = true;
      wipeCanvas(canvas);
    };
    // Redraw only when something that goes into the link changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    stage,
    account?.type,
    account?.issuer,
    account?.name,
    account?.secret,
    account?.algorithm,
    account?.digits,
    account?.period,
    account?.counter,
  ]);

  // Countdown from the wall clock: state changes once per displayed second, never per frame.
  useEffect(() => {
    if (stage !== 'shown' || deadline === null) return undefined;
    let lastShown = -1;
    /** @param {number} now */
    const check = (now) => {
      const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
      if (seconds !== lastShown) {
        lastShown = seconds;
        setRemaining(seconds);
      }
      if (seconds === 0) hideRef.current();
    };
    const unsubscribe = subscribe(check);
    // The shared ticker pauses in background tabs (requestAnimationFrame stops there). This timer
    // still hides the code on time in the background, and the ticker re-checks immediately when
    // the tab becomes visible again.
    const timer = setTimeout(() => check(Date.now()), Math.max(0, deadline - Date.now()) + 50);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [stage, deadline]);

  // One polite warning before the code hides (the visible countdown is the warning for sighted users).
  useEffect(() => {
    if (stage === 'shown' && remaining === WARNING_SECONDS) {
      setAnnouncement(
        `The QR code hides in ${WARNING_SECONDS} seconds. Choose Keep showing to keep it on screen.`,
      );
    }
  }, [stage, remaining]);

  /** @param {import('react').FormEvent} event */
  const onVerify = async (event) => {
    event.preventDefault();
    if (verifying || stage !== 'verify') return;
    if (!passphrase) {
      setPassError('Enter your master passphrase.');
      requestFocus('pass');
      return;
    }
    const attempt = passphrase;
    setPassError('');
    setVerifying(true);
    setAnnouncement('Deriving key…');
    let ok = false;
    try {
      ok = (await verifyPassphrase(attempt)) === true;
    } catch {
      ok = false;
    }
    if (!mountedRef.current) return;
    setVerifying(false);
    // The passphrase is not needed any more, whatever the outcome.
    setPassphrase('');
    if (!ok) {
      setPassError('Incorrect passphrase');
      setAnnouncement('');
      requestFocus('pass');
      return;
    }
    show();
  };

  const onExtend = () => {
    if (stage !== 'shown') return;
    setDeadline(Date.now() + SHOW_MS);
    setAnnouncement(`The QR code now hides in ${SHOW_SECONDS} seconds.`);
  };

  const onShowAgain = () => {
    if (isDemo) {
      show();
      return;
    }
    setPassphrase('');
    setPassError('');
    setAnnouncement('');
    setStage('verify');
    requestFocus('pass');
  };

  const onCopy = async () => {
    if (!account) return;
    let ok = false;
    try {
      // Called straight from the click, so the clipboard still sees the user's gesture.
      ok = await copyText(account.secret);
    } catch {
      ok = false;
    }
    if (ok) toast('Copied!', { tone: 'success' });
    else toast("Couldn't copy. Reveal the key and copy it manually.", { tone: 'error' });
  };

  if (!account) return null;

  const warning = isNonDefault(account) ? nonDefaultWarning(account) : '';

  /** @type {import('react').ReactNode} */
  let footer;
  if (stage === 'verify') {
    footer = (
      <>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={verifying}>
          Cancel
        </button>
        <button
          type="submit"
          form={formId}
          className="btn btn-primary"
          aria-disabled={verifying ? 'true' : undefined}
        >
          {verifying ? (
            <>
              <Spinner />
              Deriving key…
            </>
          ) : (
            <>
              <QrCode className="h-4 w-4" />
              Show QR code
            </>
          )}
        </button>
      </>
    );
  } else {
    footer = (
      <button type="button" className="btn btn-secondary" onClick={onClose}>
        {stage === 'shown' ? 'Done' : 'Close'}
      </button>
    );
  }

  return (
    <Modal
      title="Transfer QR code"
      onClose={onClose}
      busy={verifying}
      initialFocusRef={isDemo ? titleRef : passRef}
      footer={footer}
    >
      <p role="status" className="sr-only">
        {announcement}
      </p>

      <div className="space-y-4">
        <AccountHeading account={account} headingRef={titleRef} />

        {stage === 'verify' ? (
          <form id={formId} noValidate onSubmit={onVerify} className="space-y-4">
            <p className="text-sm text-muted">Enter your master passphrase to show this account&apos;s secret.</p>
            <fieldset disabled={verifying} className="min-w-0">
              <PasswordInput
                ref={passRef}
                id={`${baseId}-passphrase`}
                label="Master passphrase"
                autoComplete="current-password"
                value={passphrase}
                onChange={(value) => {
                  setPassphrase(value);
                  if (passError) setPassError('');
                }}
                error={passError}
                required
              />
            </fieldset>
            <p className="hint">
              The QR code contains the secret key, so anyone who sees it can generate this account&apos;s codes. It
              hides itself after {SHOW_SECONDS} seconds.
            </p>
          </form>
        ) : null}

        {stage === 'shown' ? (
          <div ref={shownRef} className="space-y-4">
            {isDemo ? (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Info className="h-4 w-4 shrink-0 text-accent2" />
                Demo mode: no passphrase needed.
              </p>
            ) : null}

            <div ref={qrAreaRef} className="flex flex-col items-center gap-3">
              {qr.status === 'error' ? (
                <div
                  role="alert"
                  className="flex w-full items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-fg"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                  <div className="min-w-0">
                    <p className="font-semibold">The QR code could not be shown</p>
                    <p className="mt-0.5 text-muted">{qr.message} You can still copy the secret key below.</p>
                  </div>
                </div>
              ) : null}
              {/* Always white with dark modules, in both themes: scanners need the contrast. The
                  canvas sizes itself (renderQrToCanvas sets its CSS size), so it gets no w-/h- classes. */}
              <div className={`rounded-2xl bg-white p-3 ring-1 ring-black/10 ${qr.status === 'error' ? 'hidden' : ''}`}>
                {qr.status === 'loading' ? (
                  <div
                    className="flex items-center justify-center text-zinc-600"
                    style={{ width: `${qr.size}px`, height: `${qr.size}px` }}
                  >
                    <Spinner className="h-6 w-6" label="Drawing the QR code…" />
                  </div>
                ) : null}
                <canvas
                  ref={canvasRef}
                  role="img"
                  aria-label="QR code with this account's secret key"
                  className={qr.status === 'ready' ? 'block' : 'hidden'}
                />
              </div>
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
                <p id={countdownId} className="flex items-center gap-1.5 text-sm text-muted">
                  <Clock className="h-4 w-4 shrink-0" />
                  <span>
                    Hides in <span className="font-mono tabular-nums text-fg">{remaining}</span> s
                  </span>
                </p>
                <button
                  type="button"
                  className="btn btn-ghost px-3"
                  onClick={onExtend}
                  aria-describedby={countdownId}
                >
                  Keep showing
                </button>
              </div>
            </div>

            <p className="text-sm text-muted">
              Scan this with another authenticator app to copy the account.{' '}
              <span className="font-medium text-fg">Anyone who sees this QR code can generate your codes.</span>
            </p>

            {warning ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm text-fg">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                <p>{warning}</p>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <p className="label">Secret key</p>
              <div className="flex flex-wrap items-center gap-x-2 rounded-xl border border-line bg-elev py-1 pl-3 pr-1">
                <p id={secretId} className="min-w-0 flex-1 break-all py-2 font-mono text-sm tracking-wider text-fg">
                  {revealed ? (
                    groupSecret(account.secret)
                  ) : (
                    <>
                      <span aria-hidden="true">{SECRET_MASK}</span>
                      <span className="sr-only">Hidden</span>
                    </>
                  )}
                </p>
                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    className="btn btn-ghost px-3"
                    aria-controls={secretId}
                    onClick={() => setRevealed((value) => !value)}
                  >
                    {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    {revealed ? 'Hide' : 'Reveal'}
                    <span className="sr-only"> secret key</span>
                  </button>
                  <button type="button" className="btn btn-ghost px-3" onClick={onCopy}>
                    <Copy className="h-4 w-4" />
                    Copy
                    <span className="sr-only"> secret key</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {stage === 'hidden' ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line px-4 py-8 text-center">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-elev text-muted">
              <EyeOff className="h-6 w-6" />
            </span>
            <div className="space-y-1">
              <p className="text-base font-semibold text-fg">QR hidden</p>
              <p className="text-sm text-muted">
                The QR code and secret key were hidden automatically.
                {isDemo ? '' : ' Showing them again needs your master passphrase.'}
              </p>
            </div>
            <button ref={showAgainRef} type="button" className="btn btn-primary" onClick={onShowAgain}>
              <QrCode className="h-4 w-4" />
              Show again
            </button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
