import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useApp } from './AppContext.js';
import CountdownRing from './CountdownRing.jsx';
import Menu from './Menu.jsx';
import Spinner from './Spinner.jsx';
import { AlertTriangle, Edit, Pin, QrCode, Refresh, Trash } from './Icons.jsx';
import { accountLabel } from '../lib/accounts.js';
import { copyText } from '../lib/clipboard.js';
import { codeAt } from '../lib/codes.js';
import { groupDigits, monogramHue, monogramLetter, spacedDigits } from '../lib/format.js';
import { subscribe } from '../lib/ticker.js';
import { msRemaining, secondsRemaining, timeStep } from '../lib/totp.js';

/**
 * One account on the authenticator grid (spec §6, CONTRACT §6–8).
 *
 * Header: monogram, issuer + account name (truncated, full text in `title`), the pin toggle and
 * the actions menu (Edit, Pin/Unpin, Show Transfer QR, Delete). Body: the code button and, for
 * TOTP, the countdown ring with a "Next" peek; for HOTP, the counter and Generate next.
 *
 * TOTP timing: every tick of the ONE shared ticker (lib/ticker.js) derives the step, the seconds
 * left and the ring fraction from Date.now(), so clock changes in either direction and tabs that
 * slept for hours are right on the next frame (the ticker re-fires on visibilitychange / focus).
 * - The ring is written imperatively through the CountdownRing handle: no React state per frame.
 * - A code is computed only when the time step changes; T+1 only once ≤ 5 s remain, and at
 *   rollover that precomputed code becomes the current one immediately (no flicker).
 * - Async results carry a sequence number, so a slow older result never replaces a newer one.
 * - A jump of more than one step (wake-up, clock change) blanks the code until the right one is
 *   ready: a code for the wrong time step is never displayed.
 * - React re-renders a card only when its code changes or the "Next" line appears / disappears
 *   (a boolean that flips at most twice per period).
 *
 * Privacy blur: `blurred` comes from AppContext. Mouse / pen hover, keyboard focus inside the
 * card, or the first touch tap on the code reveal just this card for 5 s (one timer per card,
 * cleared on unmount). That first tap is swallowed; the second tap copies. `.is-blurred` sits on
 * the digits inside the code button (and on the Next digits), never on the card: the account
 * menu pops out of the card, and a filter on the button would blur its focus ring as well.
 *
 * Accessibility: codes are never in a live region, so nothing is re-announced every period. The
 * code button is labelled "Copy code 1 2 3 4 5 6" (or "Hidden" / "Loading code"). The pin toggle
 * keeps one accessible name with aria-pressed (WAI-ARIA APG toggle button) and shows its state
 * by shape (filled pin) as well as colour. Codes never go into data-* attributes or `title`.
 */

/** @typedef {import('../lib/accounts.js').Account} Account */
/** @typedef {import('./CountdownRing.jsx').CountdownRingHandle} CountdownRingHandle */
/** @typedef {{ step: number, code: string|null, failed: boolean }} TotpState */
/** @typedef {{ counter: number, code: string|null, failed: boolean }} HotpState */

/** Per-card reveal while the privacy blur is on (spec §6). */
const REVEAL_MS = 5000;
/** While the mouse keeps moving over a revealed card, re-arm its timer at most this often. */
const REVEAL_REARM_MS = 250;
/** Show (and compute) the upcoming TOTP code once this many seconds or fewer remain. */
const PEEK_SECONDS = 5;
const WARN_SECONDS = 7;
const CRIT_SECONDS = 3;
/** HOTP Generate next ignores repeat presses inside this window (double clicks). */
const GENERATE_DEBOUNCE_MS = 600;
/** The HOTP screen-reader confirmation is cleared after this long. */
const STATUS_CLEAR_MS = 5000;
const COPY_FAILED = "Couldn't copy. Select the code and copy it manually.";
const PLACEHOLDER_DIGIT = '–';

/** Monotonic milliseconds for the debounce (Date.now() jumps when the clock is changed). */
function monotonicNow() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * True when `element` has keyboard-style focus (:focus-visible). A mouse click or an Android tap
 * that focuses a button does not count. Engines without :focus-visible count as keyboard.
 * @param {EventTarget|Element|null} element
 */
function hasVisibleFocus(element) {
  if (!element || typeof (/** @type {Element} */ (element)).matches !== 'function') return false;
  try {
    return /** @type {Element} */ (element).matches(':focus-visible');
  } catch {
    return true;
  }
}

/** Runs `callback` once React has committed and the browser has painted (two frames). */
function afterPaint(callback) {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
  window.requestAnimationFrame(() => window.requestAnimationFrame(callback));
}

/** @param {number} digits */
function placeholderCode(digits) {
  const length = Number.isInteger(digits) && digits >= 6 && digits <= 8 ? digits : 6;
  return groupDigits(PLACEHOLDER_DIGIT.repeat(length));
}

/** @param {number} secs @returns {'ok'|'warn'|'crit'} */
function ringLevel(secs) {
  if (secs <= CRIT_SECONDS) return 'crit';
  if (secs <= WARN_SECONDS) return 'warn';
  return 'ok';
}

/**
 * Per-card reveal state for the privacy blur. `revealedRef` / `blurredRef` mirror the state for
 * event handlers that must know the state at the very moment of a pointerdown.
 * @param {boolean} blurred
 */
function usePrivacyReveal(blurred) {
  const [revealed, setRevealed] = useState(false);
  const revealedRef = useRef(false);
  const blurredRef = useRef(blurred);
  const timerRef = useRef(/** @type {ReturnType<typeof setTimeout>|null} */ (null));

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** Reveal this card (no-op unless the blur is on) and (re)start its single 5 s timer. */
  const reveal = useCallback(() => {
    if (!blurredRef.current) return;
    stopTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      revealedRef.current = false;
      setRevealed(false);
    }, REVEAL_MS);
    if (!revealedRef.current) {
      revealedRef.current = true;
      setRevealed(true);
    }
  }, [stopTimer]);

  // Switching the blur on (B, header toggle) hides every code at once, including this card's.
  useLayoutEffect(() => {
    blurredRef.current = blurred;
    stopTimer();
    if (revealedRef.current) {
      revealedRef.current = false;
      setRevealed(false);
    }
  }, [blurred, stopTimer]);

  useEffect(() => stopTimer, [stopTimer]);

  const isHiddenNow = useCallback(() => blurredRef.current && !revealedRef.current, []);
  return { hidden: blurred && !revealed, reveal, isHiddenNow };
}

/**
 * The big code. Click / Enter / Space copy the raw digits. A touch tap on a hidden code only
 * reveals it; the decision is taken at pointerdown, before an Android tap focuses the button
 * (focus would otherwise reveal the card before the click and turn the first tap into a copy).
 * @param {{
 *   code: string|null,
 *   digits: number,
 *   failed: boolean,
 *   hidden: boolean,
 *   copyable: boolean,
 *   isHiddenNow: () => boolean,
 *   onReveal: () => void,
 *   onCopy: (code: string) => void,
 * }} props
 */
function CodeButton({ code, digits, failed, hidden, copyable, isHiddenNow, onReveal, onCopy }) {
  const swallowClickRef = useRef(false);
  const ready = typeof code === 'string' && code !== '';

  let label;
  if (ready) label = hidden ? 'Hidden' : `Copy code ${spacedDigits(code)}`;
  else label = failed ? 'Code unavailable' : 'Loading code';

  let digitsClass = '';
  if (!ready) digitsClass = 'text-muted';
  else if (hidden) digitsClass = 'is-blurred';

  return (
    <button
      type="button"
      className="code-digits -ml-2 inline-flex min-h-[44px] min-w-0 items-center rounded-xl px-2 text-fg transition-colors hover:bg-elev aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
      aria-label={label}
      aria-busy={!ready && !failed ? 'true' : undefined}
      aria-disabled={copyable && ready ? undefined : 'true'}
      onPointerDown={(event) => {
        swallowClickRef.current = event.pointerType === 'touch' && isHiddenNow();
      }}
      onPointerCancel={() => {
        swallowClickRef.current = false;
      }}
      onClick={() => {
        const swallow = swallowClickRef.current;
        swallowClickRef.current = false;
        onReveal();
        if (!swallow && copyable && ready) onCopy(/** @type {string} */ (code));
      }}
    >
      <span className={`transition ${digitsClass}`}>{ready ? groupDigits(/** @type {string} */ (code)) : placeholderCode(digits)}</span>
    </button>
  );
}

function CodeError() {
  return (
    <span className="flex items-center gap-1.5 text-danger">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      Couldn&apos;t generate a code
    </span>
  );
}

/**
 * @param {{
 *   account: Account,
 *   hidden: boolean,
 *   isHiddenNow: () => boolean,
 *   onReveal: () => void,
 *   onCopy: (code: string) => void,
 * }} props
 */
function TotpCode({ account, hidden, isHiddenNow, onReveal, onCopy }) {
  const { id, updatedAt, secret, algorithm, digits, period } = account;
  const ringRef = useRef(/** @type {CountdownRingHandle|null} */ (null));
  const [current, setCurrent] = useState(/** @type {TotpState|null} */ (null));
  const [upcoming, setUpcoming] = useState(/** @type {{ step: number, code: string }|null} */ (null));
  const [peekVisible, setPeekVisible] = useState(false);
  const paramsRef = useRef(/** @type {{ secret: string, algorithm: string, digits: number, period: number }|null} */ (null));

  // Layout effect: the first tick runs before paint, so the ring is never drawn stale.
  useLayoutEffect(() => {
    const previous = paramsRef.current;
    paramsRef.current = { secret, algorithm, digits, period };
    if (
      previous &&
      (previous.secret !== secret ||
        previous.algorithm !== algorithm ||
        previous.digits !== digits ||
        previous.period !== period)
    ) {
      // The codes themselves changed (account replaced): never keep showing the old ones. A rename
      // or a pin only bumps updatedAt, and the code on screen stays until its recomputation lands.
      setCurrent(null);
      setUpcoming(null);
    }
    if (!Number.isSafeInteger(period) || period < 1) {
      setCurrent({ step: -1, code: null, failed: true });
      return undefined;
    }

    /** The fields codes.js reads (id + updatedAt key its HMAC-key cache). */
    const source = { id, updatedAt, secret, algorithm, digits };
    const periodMs = period * 1000;
    let disposed = false;
    /** @type {number|null} */
    let lastStep = null;
    let currentSeq = 0;
    let nextSeq = 0;
    /** @type {number|null} step whose code was requested as the peek */
    let nextRequested = null;
    /** @type {{ step: number, code: string }|null} */
    let nextReady = null;
    /** @type {boolean|null} null forces the first tick to sync the React state */
    let peekShown = null;

    /** @param {number} step */
    const computeCurrent = (step) => {
      currentSeq += 1;
      const seq = currentSeq;
      codeAt(source, step).then(
        (code) => {
          if (disposed || seq !== currentSeq) return;
          setCurrent((prev) =>
            prev && !prev.failed && prev.step === step && prev.code === code ? prev : { step, code, failed: false },
          );
        },
        () => {
          if (disposed || seq !== currentSeq) return;
          setCurrent({ step, code: null, failed: true });
        },
      );
    };

    /** @param {number} step */
    const computeNext = (step) => {
      nextRequested = step;
      nextSeq += 1;
      const seq = nextSeq;
      codeAt(source, step).then(
        (code) => {
          if (disposed || seq !== nextSeq) return;
          nextReady = { step, code };
          setUpcoming((prev) => (prev && prev.step === step && prev.code === code ? prev : { step, code }));
        },
        () => {
          // No peek this period; the current code is unaffected and is computed on its own.
        },
      );
    };

    /** @param {number} nowMs */
    const onTick = (nowMs) => {
      const step = timeStep(nowMs, period);
      const secs = secondsRemaining(nowMs, period);
      const ring = ringRef.current;
      if (ring) ring.update(msRemaining(nowMs, period) / periodMs, secs, ringLevel(secs));

      if (step !== lastStep) {
        const previousStep = lastStep;
        lastStep = step;
        if (nextReady && nextReady.step === step) {
          // Rollover with the peek already computed: swap it in now, no flicker.
          const { code } = nextReady;
          currentSeq += 1; // an older request still in flight must not overwrite this
          setCurrent({ step, code, failed: false });
        } else {
          if (previousStep !== null && step !== previousStep + 1) setCurrent(null);
          computeCurrent(step);
        }
        nextReady = null;
        if (nextRequested !== step + 1) {
          nextSeq += 1; // drop a peek that was requested for another step
          nextRequested = null;
        }
      }

      const wantPeek = secs <= PEEK_SECONDS;
      if (wantPeek && nextRequested !== step + 1) computeNext(step + 1);
      if (wantPeek !== peekShown) {
        peekShown = wantPeek;
        setPeekVisible(wantPeek);
      }
    };

    const unsubscribe = subscribe(onTick);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [id, updatedAt, secret, algorithm, digits, period]);

  const failed = Boolean(current && current.failed);
  const code = current && !current.failed ? current.code : null;
  const peek =
    peekVisible && upcoming && current && !current.failed && upcoming.step === current.step + 1
      ? upcoming.code
      : null;

  return (
    <div className="mt-auto">
      <div className="flex items-center justify-between gap-3">
        <CodeButton
          code={code}
          digits={digits}
          failed={failed}
          hidden={hidden}
          copyable={code !== null}
          isHiddenNow={isHiddenNow}
          onReveal={onReveal}
          onCopy={onCopy}
        />
        <CountdownRing ref={ringRef} period={period} />
      </div>
      <p className="flex h-5 items-center gap-2 text-sm text-muted">
        {failed ? <CodeError /> : null}
        {!failed && peek ? (
          <>
            <span className="text-xs font-medium uppercase tracking-wider">Next</span>
            <span
              aria-hidden="true"
              className={`font-mono font-medium tabular-nums tracking-wide transition ${hidden ? 'is-blurred' : ''}`}
            >
              {groupDigits(peek)}
            </span>
            <span className="sr-only">{hidden ? 'Hidden' : spacedDigits(peek)}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}

/**
 * @param {{
 *   account: Account,
 *   label: string,
 *   hidden: boolean,
 *   isHiddenNow: () => boolean,
 *   onReveal: () => void,
 *   onCopy: (code: string) => void,
 * }} props
 */
function HotpCode({ account, label, hidden, isHiddenNow, onReveal, onCopy }) {
  const { actions, toast } = useApp();
  const { id, updatedAt, secret, algorithm, digits, counter } = account;
  const [current, setCurrent] = useState(/** @type {HotpState|null} */ (null));
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const pendingRef = useRef(false);
  const lastPressRef = useRef(Number.NEGATIVE_INFINITY);
  const paramsRef = useRef(/** @type {{ secret: string, algorithm: string, digits: number }|null} */ (null));
  const mountedRef = useRef(false);
  const statusTimerRef = useRef(/** @type {ReturnType<typeof setTimeout>|null} */ (null));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (statusTimerRef.current !== null) {
        clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    const previous = paramsRef.current;
    paramsRef.current = { secret, algorithm, digits };
    if (previous && (previous.secret !== secret || previous.algorithm !== algorithm || previous.digits !== digits)) {
      setCurrent(null);
    }
    let disposed = false;
    codeAt({ id, updatedAt, secret, algorithm, digits }, counter).then(
      (code) => {
        if (disposed) return;
        setCurrent((prev) =>
          prev && !prev.failed && prev.counter === counter && prev.code === code
            ? prev
            : { counter, code, failed: false },
        );
      },
      () => {
        if (!disposed) setCurrent({ counter, code: null, failed: true });
      },
    );
    return () => {
      disposed = true;
    };
  }, [id, updatedAt, secret, algorithm, digits, counter]);

  /** @param {string} message */
  const announce = (message) => {
    setStatus(message);
    if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      statusTimerRef.current = null;
      setStatus('');
    }, STATUS_CLEAR_MS);
  };

  const onGenerate = async () => {
    const pressedAt = monotonicNow();
    if (pendingRef.current || pressedAt - lastPressRef.current < GENERATE_DEBOUNCE_MS) return;
    lastPressRef.current = pressedAt;
    pendingRef.current = true;
    setPending(true);
    const nextCounter = counter + 1;
    let ok = false;
    try {
      // false = the app already showed the error and rolled the counter back.
      ok = (await actions.incrementCounter(id)) === true;
    } catch {
      ok = false;
      toast("Couldn't generate the next code. Try again.", { tone: 'error' });
    }
    pendingRef.current = false;
    if (!mountedRef.current) return;
    setPending(false);
    if (ok) announce(`New code generated. Counter ${nextCounter}.`);
  };

  const failed = Boolean(current && current.failed);
  const code = current && !current.failed ? current.code : null;
  // While the code for a new counter is being computed (a millisecond or two) the previous one
  // stays on screen instead of flickering, but it cannot be copied.
  const copyable = code !== null && current !== null && current.counter === counter;

  return (
    <div className="mt-auto">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <CodeButton
          code={code}
          digits={digits}
          failed={failed}
          hidden={hidden}
          copyable={copyable}
          isHiddenNow={isHiddenNow}
          onReveal={onReveal}
          onCopy={onCopy}
        />
        <button
          type="button"
          className="btn btn-secondary shrink-0 px-3"
          aria-label={`Generate next code for ${label}`}
          aria-disabled={pending ? 'true' : undefined}
          onClick={onGenerate}
        >
          {pending ? <Spinner /> : <Refresh className="h-4 w-4" />}
          Generate next
        </button>
      </div>
      <p className="flex h-5 items-center gap-2 text-sm text-muted">
        {failed ? (
          <CodeError />
        ) : (
          <>
            <span className="text-xs font-medium uppercase tracking-wider">Counter</span>
            <span className="font-mono tabular-nums">{counter}</span>
          </>
        )}
      </p>
      <p role="status" className="sr-only">
        {status}
      </p>
    </div>
  );
}

/**
 * @param {{ account: Account }} props
 */
function AccountCard({ account }) {
  const { actions, toast, blurred } = useApp();
  const reactId = useId();
  const baseId = `account-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const titleId = `${baseId}-title`;
  const subtitleId = `${baseId}-subtitle`;
  const cardRef = useRef(/** @type {HTMLElement|null} */ (null));
  const pinBusyRef = useRef(false);
  const lastRearmRef = useRef(Number.NEGATIVE_INFINITY);
  const { hidden, reveal, isHiddenNow } = usePrivacyReveal(Boolean(blurred));

  const issuer = String(account.issuer ?? '').trim();
  const name = String(account.name ?? '').trim();
  const label = accountLabel(account);
  const primary = issuer || name || 'Unnamed account';
  const secondary = issuer ? name : '';
  const pinned = account.pinned === true;
  const isHotp = account.type === 'hotp';

  const copyCode = useCallback(
    (/** @type {string} */ code) => {
      // copyText is called synchronously inside the click, so the user activation still counts.
      copyText(code).then(
        (ok) => {
          if (ok) toast('Copied!', { tone: 'success' });
          else toast(COPY_FAILED, { tone: 'error' });
        },
        () => toast(COPY_FAILED, { tone: 'error' }),
      );
    },
    [toast],
  );

  const togglePin = async () => {
    if (pinBusyRef.current) return;
    pinBusyRef.current = true;
    const wasPinned = pinned;
    let ok = false;
    try {
      ok = (await actions.togglePin(account.id)) === true;
    } catch {
      ok = false;
      toast("Couldn't change the pin. Try again.", { tone: 'error' });
    }
    pinBusyRef.current = false;
    if (!ok) return;
    toast(`${wasPinned ? 'Unpinned' : 'Pinned'} ${label}`, { tone: 'success' });
    // Pinned cards sort first, so this card may have moved. Keep a keyboard user's focus on screen.
    afterPaint(() => {
      const card = cardRef.current;
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (card && card.isConnected && active && card.contains(active) && hasVisibleFocus(active)) {
        card.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  /** @param {import('react').PointerEvent} event */
  const onPointerEnter = (event) => {
    if (event.pointerType === 'mouse' || event.pointerType === 'pen') reveal();
  };

  /** @param {import('react').PointerEvent} event */
  const onPointerMove = (event) => {
    if (!blurred || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return;
    if (event.timeStamp - lastRearmRef.current < REVEAL_REARM_MS) return;
    lastRearmRef.current = event.timeStamp;
    reveal();
  };

  /** Keyboard focus anywhere inside the card reveals it; pointer focus is handled above. */
  const onFocus = (/** @type {import('react').FocusEvent} */ event) => {
    if (hasVisibleFocus(event.target)) reveal();
  };

  const menuItems = [
    {
      id: 'edit',
      label: 'Edit',
      icon: <Edit className="h-4 w-4" />,
      onSelect: () => actions.openModal('edit', { accountId: account.id }),
    },
    {
      id: 'pin',
      label: pinned ? 'Unpin' : 'Pin',
      icon: <Pin className="h-4 w-4" />,
      onSelect: () => {
        togglePin();
      },
    },
    {
      id: 'transfer',
      label: 'Show Transfer QR',
      icon: <QrCode className="h-4 w-4" />,
      onSelect: () => actions.openModal('transfer', { accountId: account.id }),
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: <Trash className="h-4 w-4" />,
      danger: true,
      onSelect: () => actions.openModal('delete', { accountId: account.id }),
    },
  ];

  return (
    <article
      ref={cardRef}
      aria-labelledby={secondary ? `${titleId} ${subtitleId}` : titleId}
      className="card flex h-full flex-col gap-3 p-4 transition-colors hover:border-muted/40 focus-within:border-muted/40"
      onPointerEnter={onPointerEnter}
      onPointerMove={onPointerMove}
      onFocus={onFocus}
    >
      <div className="flex items-center gap-3">
        <span
          className="monogram"
          style={{ '--mono-h': monogramHue(account.issuer || account.name) }}
          aria-hidden="true"
        >
          {monogramLetter(account.issuer, account.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={titleId} className="truncate text-[15px] font-medium leading-5 text-fg" title={primary}>
            {primary}
            {pinned ? <span className="sr-only">, pinned</span> : null}
          </h3>
          {secondary ? (
            <p id={subtitleId} className="truncate text-sm leading-5 text-muted" title={secondary}>
              {secondary}
            </p>
          ) : null}
        </div>
        <div className="-mr-2 flex shrink-0 items-center">
          <button
            type="button"
            className="btn-icon"
            aria-pressed={pinned}
            aria-label={`Pin ${label}`}
            onClick={() => {
              togglePin();
            }}
          >
            <Pin className={`h-5 w-5 ${pinned ? 'text-accent' : ''}`} fill={pinned ? 'currentColor' : 'none'} />
          </button>
          <Menu label={`Actions for ${label}`} items={menuItems} />
        </div>
      </div>

      {isHotp ? (
        <HotpCode
          account={account}
          label={label}
          hidden={hidden}
          isHiddenNow={isHiddenNow}
          onReveal={reveal}
          onCopy={copyCode}
        />
      ) : (
        <TotpCode account={account} hidden={hidden} isHiddenNow={isHiddenNow} onReveal={reveal} onCopy={copyCode} />
      )}
    </article>
  );
}

export default memo(AccountCard);
