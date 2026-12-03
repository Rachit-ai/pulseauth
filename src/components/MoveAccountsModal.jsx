import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import PasswordInput from './PasswordInput.jsx';
import Spinner from './Spinner.jsx';
import { AlertTriangle, ArrowLeft, ChevronRight, Clock, EyeOff, Info, QrCode } from './Icons.jsx';
import { useApp } from './AppContext.js';
import { verifyPassphrase } from '../lib/vault.js';
import { buildMigrationExport } from '../lib/otpauth.js';
import { QrError, renderQrToCanvas, wipeCanvas } from '../lib/qr.js';
import { accountLabel } from '../lib/accounts.js';
import { subscribe } from '../lib/ticker.js';

/**
 * Move accounts to another device: shows every account as Google Authenticator-compatible export
 * QR codes (otpauth-migration://, built by buildMigrationExport). On the other device, Add account →
 * Scan QR imports them, one code after another ("Scan next code"); Google Authenticator can scan
 * them too. Nothing is sent over the network: the codes go from this screen to the other camera.
 *
 * Same safeguards as Show Transfer QR (TransferQrModal):
 * 1. Unlocked mode asks for the master passphrase again (vault.verifyPassphrase). Demo mode skips it.
 * 2. The codes hide after 60 s; "Keep showing" or moving to another code restarts the 60 s, with a
 *    polite screen-reader warning 20 s before the end (WCAG 2.2.1). "Show again" asks for the
 *    passphrase again.
 * 3. The export links exist only inside the drawing effect; the canvas is wiped when a code is
 *    hidden, replaced or closed. Accounts the format cannot carry (7 digits, a period other than 30 s)
 *    are listed with the reason, pointing to Show Transfer QR, which carries every setting.
 *
 * Needs AppContext (unlocked or demo mode): mode, accounts.
 *
 * @param {{ onClose: () => void }} props
 */

/** @typedef {'verify'|'shown'|'hidden'} Stage */
/** @typedef {'pass'|'title'|'showAgain'} FocusTarget */

const SHOW_SECONDS = 60;
const SHOW_MS = SHOW_SECONDS * 1000;
const WARNING_SECONDS = 20;
/** Preferred on-screen QR size in CSS px: a little larger than a single-account code. */
const QR_SIZE = 320;
const QR_MIN_SIZE = 240;
const QR_BOX_PADDING = 24;

/** @param {number} count @param {string} word */
function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** This app's address without the scheme, e.g. "pulseauth.embarko.app". */
function appAddress() {
  if (typeof window === 'undefined' || !window.location) return '';
  const { host, pathname } = window.location;
  return `${host}${pathname.replace(/index\.html$/, '')}`.replace(/\/+$/, '');
}

/**
 * Accounts the QR codes cannot carry, with the reason and what to do instead.
 * @param {{ rows: Array<{ id: string, issuer: string, name: string, reason: string }> }} props
 */
function SkippedList({ rows }) {
  if (rows.length === 0) return null;
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm text-fg">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
      <div className="min-w-0 space-y-2">
        <p className="font-medium">
          {rows.length === 1 ? 'One account is not in these QR codes:' : `${rows.length} accounts are not in these QR codes:`}
        </p>
        <ul className="space-y-1">
          {rows.map((row, i) => (
            <li key={`${row.id}-${i}`} className="min-w-0">
              <span className="block truncate font-medium" title={accountLabel(row)}>
                {accountLabel(row)}
              </span>
              <span className="block text-muted">{row.reason}</span>
            </li>
          ))}
        </ul>
        <p className="text-muted">
          Move {rows.length === 1 ? 'it' : 'each of them'} with <span className="font-medium text-fg">Show Transfer QR</span>{' '}
          in the account&apos;s menu instead.
        </p>
      </div>
    </div>
  );
}

export default function MoveAccountsModal({ onClose }) {
  const { mode, accounts } = useApp();
  const isDemo = mode === 'demo';

  const reactId = useId();
  const baseId = `move-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const formId = `${baseId}-form`;
  const countdownId = `${baseId}-countdown`;

  // One batch id for the dialog's lifetime: codes shown again (or after "Keep showing") still
  // belong to the same export, so a half-finished scan on the other device keeps working.
  const [batchId] = useState(() => {
    const value = new Uint32Array(1);
    crypto.getRandomValues(value);
    return value[0] & 0x7fffffff || 1;
  });

  // What the export contains, without keeping the links (they hold the secret keys).
  const plan = useMemo(() => {
    const result = buildMigrationExport(accounts, { batchId });
    return { codes: result.uris.length, count: result.count, skipped: result.skipped };
  }, [accounts, batchId]);

  const [stage, setStage] = useState(/** @type {Stage} */ (isDemo ? 'shown' : 'verify'));
  const [index, setIndex] = useState(0);
  const [passphrase, setPassphrase] = useState('');
  const [passError, setPassError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [deadline, setDeadline] = useState(() => (isDemo ? Date.now() + SHOW_MS : null));
  const [remaining, setRemaining] = useState(SHOW_SECONDS);
  const [qr, setQr] = useState(
    /** @type {{ status: 'loading'|'ready'|'error', message: string, size: number }} */ ({
      status: 'loading',
      message: '',
      size: QR_SIZE,
    }),
  );
  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState(/** @type {{ target: FocusTarget, n: number }|null} */ (null));

  const passRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const titleRef = useRef(/** @type {HTMLHeadingElement|null} */ (null));
  const showAgainRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const canvasRef = useRef(/** @type {HTMLCanvasElement|null} */ (null));
  const qrAreaRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const shownRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const mountedRef = useRef(false);
  const hiddenRef = useRef(false);
  const hideRef = useRef(() => {});

  const codes = plan.codes;
  const current = Math.min(index, Math.max(0, codes - 1));
  const empty = plan.count === 0;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** @param {FocusTarget} target */
  const requestFocus = (target) => setFocusRequest((prev) => ({ target, n: (prev ? prev.n : 0) + 1 }));

  useEffect(() => {
    if (!focusRequest || verifying) return;
    const targets = { pass: passRef, title: titleRef, showAgain: showAgainRef };
    const el = targets[focusRequest.target] ? targets[focusRequest.target].current : null;
    if (el && typeof el.focus === 'function') el.focus();
  }, [focusRequest, verifying]);

  const show = () => {
    hiddenRef.current = false;
    setQr((prev) => ({ status: 'loading', message: '', size: prev.size }));
    setRemaining(SHOW_SECONDS);
    setDeadline(Date.now() + SHOW_MS);
    setStage('shown');
    setAnnouncement(`QR code ${current + 1} of ${codes} shown. The codes hide in ${SHOW_SECONDS} seconds.`);
    requestFocus('title');
  };

  useLayoutEffect(() => {
    hideRef.current = () => {
      if (hiddenRef.current) return;
      hiddenRef.current = true;
      wipeCanvas(canvasRef.current);
      const active = document.activeElement;
      const shownArea = shownRef.current;
      const focusWasInside =
        !active || active === document.body || (shownArea !== null && shownArea.contains(active));
      setDeadline(null);
      setStage('hidden');
      setAnnouncement('The QR codes are now hidden.');
      if (focusWasInside) requestFocus('showAgain');
    };
  });

  // Draw the current code while shown; wipe the canvas whenever it is replaced or hidden.
  useEffect(() => {
    if (stage !== 'shown' || empty) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let cancelled = false;

    /** @type {string|undefined} contains secret keys, so it never leaves this effect */
    const text = buildMigrationExport(accounts, { batchId }).uris[current];
    if (!text) {
      setQr({ status: 'error', message: 'This QR code could not be made.', size: QR_SIZE });
      return undefined;
    }

    const areaWidth = qrAreaRef.current ? qrAreaRef.current.clientWidth : 0;
    const size =
      areaWidth > 0 ? Math.max(QR_MIN_SIZE, Math.min(QR_SIZE, Math.floor(areaWidth - QR_BOX_PADDING))) : QR_SIZE;
    setQr({ status: 'loading', message: '', size });

    renderQrToCanvas(canvas, text, { size }).then(
      () => {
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
  }, [stage, empty, accounts, batchId, current]);

  // Countdown from the wall clock (see TransferQrModal).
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
    const timer = setTimeout(() => check(Date.now()), Math.max(0, deadline - Date.now()) + 50);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [stage, deadline]);

  useEffect(() => {
    if (stage === 'shown' && remaining === WARNING_SECONDS) {
      setAnnouncement(`The QR codes hide in ${WARNING_SECONDS} seconds. Choose Keep showing to keep them on screen.`);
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
    setAnnouncement(`The QR codes now hide in ${SHOW_SECONDS} seconds.`);
  };

  /** @param {number} next */
  const goTo = (next) => {
    if (stage !== 'shown' || next < 0 || next >= codes) return;
    setIndex(next);
    // Moving to another code counts as activity: restart the 60 s.
    setDeadline(Date.now() + SHOW_MS);
    setAnnouncement(`QR code ${next + 1} of ${codes} shown.`);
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

  const address = appAddress();
  const summary = `${plural(plan.count, 'account')} in ${plural(codes, 'QR code')}`;

  /** @type {import('react').ReactNode} */
  let footer;
  if (empty) {
    footer = (
      <button type="button" className="btn btn-secondary" onClick={onClose}>
        Close
      </button>
    );
  } else if (stage === 'verify') {
    footer = (
      <>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={verifying}>
          Cancel
        </button>
        <button type="submit" form={formId} className="btn btn-primary" aria-disabled={verifying ? 'true' : undefined}>
          {verifying ? (
            <>
              <Spinner />
              Deriving key…
            </>
          ) : (
            <>
              <QrCode className="h-4 w-4" />
              Show QR codes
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

  /** @type {import('react').ReactNode} */
  let body;
  if (empty) {
    body = (
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {accounts.length === 0
            ? 'There are no accounts to move yet.'
            : 'None of your accounts can go in these QR codes.'}
        </p>
        <SkippedList rows={plan.skipped} />
      </div>
    );
  } else if (stage === 'verify') {
    body = (
      <form id={formId} noValidate onSubmit={onVerify} className="space-y-4">
        <p className="text-sm text-muted">
          Copy your accounts to PulseAuth on your phone or another computer by scanning QR codes:{' '}
          <span className="font-medium text-fg">{summary}</span>. Nothing is sent over the internet.
        </p>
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
          The QR codes contain your secret keys, so anyone who sees them can generate your codes. Show them only to
          your own device. They hide themselves after {SHOW_SECONDS} seconds.
        </p>
        <SkippedList rows={plan.skipped} />
      </form>
    );
  } else if (stage === 'shown') {
    body = (
      <div ref={shownRef} className="space-y-4">
        {isDemo ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Info className="h-4 w-4 shrink-0 text-accent2" />
            Demo mode: no passphrase needed.
          </p>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <h3 ref={titleRef} tabIndex={-1} className="rounded-md font-semibold text-fg">
            QR code {current + 1} of {codes}
          </h3>
          <p className="text-sm text-muted">{summary}</p>
        </div>

        <div ref={qrAreaRef} className="flex flex-col items-center gap-3">
          {qr.status === 'error' ? (
            <div
              role="alert"
              className="flex w-full items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-fg"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              <div className="min-w-0">
                <p className="font-semibold">The QR code could not be shown</p>
                <p className="mt-0.5 text-muted">
                  {qr.message} Use Download encrypted backup in Settings → Backup instead.
                </p>
              </div>
            </div>
          ) : null}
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
              aria-label={`QR code ${current + 1} of ${codes} with your accounts' secret keys`}
              className={qr.status === 'ready' ? 'block' : 'hidden'}
            />
          </div>

          {codes > 1 ? (
            <div className="flex w-full items-center justify-between gap-2">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => goTo(current - 1)}
                disabled={current === 0}
              >
                <ArrowLeft className="h-4 w-4" />
                Previous
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => goTo(current + 1)}
                disabled={current === codes - 1}
              >
                Next code
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <p id={countdownId} className="flex items-center gap-1.5 text-sm text-muted">
              <Clock className="h-4 w-4 shrink-0" />
              <span>
                Hides in <span className="font-mono tabular-nums text-fg">{remaining}</span> s
              </span>
            </p>
            <button type="button" className="btn btn-ghost px-3" onClick={onExtend} aria-describedby={countdownId}>
              Keep showing
            </button>
          </div>
        </div>

        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
          <li>
            On your other device, open{' '}
            {address ? <span className="break-all font-medium text-fg">{address}</span> : 'PulseAuth'} and unlock your
            vault, or create one.
          </li>
          <li>
            Tap <span className="font-medium text-fg">Add account</span>, then{' '}
            <span className="font-medium text-fg">Scan QR</span>, and scan this code.
          </li>
          {codes > 1 ? (
            <li>
              Tap <span className="font-medium text-fg">Scan next code</span> there and{' '}
              <span className="font-medium text-fg">Next code</span> here, until all {codes} codes are scanned.
            </li>
          ) : null}
          <li>
            Tap <span className="font-medium text-fg">Import</span>. Google Authenticator can scan these codes too.
          </li>
        </ol>

        <p className="text-sm font-medium text-fg">Anyone who sees these QR codes can generate your codes.</p>

        <SkippedList rows={plan.skipped} />
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line px-4 py-8 text-center">
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-elev text-muted">
          <EyeOff className="h-6 w-6" />
        </span>
        <div className="space-y-1">
          <p className="text-base font-semibold text-fg">QR codes hidden</p>
          <p className="text-sm text-muted">
            The QR codes were hidden automatically.
            {isDemo ? '' : ' Showing them again needs your master passphrase.'}
          </p>
        </div>
        <button ref={showAgainRef} type="button" className="btn btn-primary" onClick={onShowAgain}>
          <QrCode className="h-4 w-4" />
          Show again
        </button>
      </div>
    );
  }

  return (
    <Modal
      title="Move accounts to another device"
      onClose={onClose}
      busy={verifying}
      initialFocusRef={empty ? undefined : isDemo ? titleRef : passRef}
      footer={footer}
    >
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {body}
    </Modal>
  );
}
