import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Segmented from '../Segmented.jsx';
import LiveCodePreview from './LiveCodePreview.jsx';
import { useApp } from '../AppContext.js';
import { AlertTriangle, ArrowLeft, ChevronDown, Eye, EyeOff, Info } from '../Icons.jsx';
import { accountLabel, createAccount, findDuplicates, isNonDefault, validateDraft } from '../../lib/accounts.js';
import { isMigrationUri, isOtpauthUri, MAX_LABEL_LENGTH, OtpauthError, parseOtpauth } from '../../lib/otpauth.js';

/**
 * Review & Save (spec §5.4), and the manual-entry form (spec §5.3): the same form, pre-filled
 * from a scanned / uploaded / pasted otpauth:// link, or empty.
 *
 * - Field-level errors from validateDraft(), shown after a field was left or after a save
 *   attempt; warnings (weak key, shortened label) are hints that never block saving.
 * - The secret is masked by default (CSS text masking, so password managers never see a
 *   password field and offer to store it). Pasting an otpauth:// link into it fills every field.
 * - Live code preview of the current valid draft.
 * - Duplicates (same key, or same issuer + account name): Skip / Replace / Keep both.
 *
 * @param {{
 *   initialDraft?: object|null,
 *   source: 'manual'|'scan'|'upload'|'paste',
 *   onDone: () => void,
 *   onBack?: () => void,
 *   onText?: (text: string) => void,
 * }} props
 */

const EMPTY = Object.freeze({
  type: 'totp',
  issuer: '',
  name: '',
  secret: '',
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  counter: 0,
  warnings: [],
});

const TYPE_OPTIONS = [
  { value: 'totp', label: 'Time-based (TOTP)' },
  { value: 'hotp', label: 'Counter-based (HOTP)' },
];

/** Browsers that support CSS text masking (Chromium, Safari, recent Firefox). */
function canMaskText() {
  try {
    return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-text-security', 'disc');
  } catch {
    return false;
  }
}

/** @param {any} draft */
function fieldsFromDraft(draft) {
  const d = draft || EMPTY;
  return {
    type: d.type === 'hotp' ? 'hotp' : 'totp',
    issuer: typeof d.issuer === 'string' ? d.issuer : '',
    name: typeof d.name === 'string' ? d.name : '',
    secret: typeof d.secret === 'string' ? d.secret : '',
    algorithm: typeof d.algorithm === 'string' ? d.algorithm : 'SHA1',
    digits: Number.isInteger(d.digits) ? d.digits : 6,
    period: Number.isInteger(d.period) ? d.period : 30,
    counter: Number.isSafeInteger(d.counter) ? String(d.counter) : '0',
  };
}

/** @param {{ id: string, message: string }} props */
function FieldError({ id, message }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error mt-1.5">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

/** @param {any} draft */
function needsAdvanced(draft) {
  if (!draft) return false;
  return isNonDefault({ type: draft.type, algorithm: draft.algorithm, digits: draft.digits, period: draft.period }) ||
    (draft.type === 'hotp' && Number(draft.counter) > 0);
}

export default function ReviewForm({ initialDraft, source, onDone, onBack, onText }) {
  const { accounts, actions, toast, mode } = useApp();
  const baseId = `review-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const start = initialDraft || EMPTY;

  const [fields, setFields] = useState(() => fieldsFromDraft(start));
  const [parsedWarnings, setParsedWarnings] = useState(() => (Array.isArray(start.warnings) ? start.warnings : []));
  const [extraPeriod, setExtraPeriod] = useState(() =>
    start.type === 'totp' && Number.isInteger(start.period) && start.period !== 30 && start.period !== 60 ? start.period : null,
  );
  const [allowSeven, setAllowSeven] = useState(() => start.digits === 7);
  const [advancedOpen, setAdvancedOpen] = useState(() => needsAdvanced(start));
  const maskSupported = useMemo(canMaskText, []);
  const [secretVisible, setSecretVisible] = useState(() => !maskSupported);
  const [touched, setTouched] = useState(/** @type {Record<string, boolean>} */ ({}));
  const [submitted, setSubmitted] = useState(false);
  const [secretPasteError, setSecretPasteError] = useState('');
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  const introRef = useRef(/** @type {HTMLParagraphElement|null} */ (null));
  useEffect(() => {
    mounted.current = true;
    // Arriving from a scan / upload / paste: the control that started it is gone, so put focus
    // at the top of the form (no keyboard pops up on phones).
    if (source !== 'manual') introRef.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refs = {
    issuer: useRef(/** @type {HTMLInputElement|null} */ (null)),
    name: useRef(/** @type {HTMLInputElement|null} */ (null)),
    secret: useRef(/** @type {HTMLInputElement|null} */ (null)),
    counter: useRef(/** @type {HTMLInputElement|null} */ (null)),
    period: useRef(/** @type {HTMLDivElement|null} */ (null)),
  };

  const validation = useMemo(() => validateDraft(fields), [fields]);
  const draft = validation.ok ? validation.draft : null;
  const duplicates = useMemo(
    () => (draft ? findDuplicates(accounts, draft) : { bySecret: null, byLabel: null }),
    [accounts, draft],
  );
  const existing = duplicates.bySecret || duplicates.byLabel;
  const matchKind = duplicates.bySecret ? 'the same secret key' : 'the same issuer and account name';

  const warnings = useMemo(() => {
    const all = [...parsedWarnings, ...validation.warnings];
    return all.filter((text, index) => all.indexOf(text) === index);
  }, [parsedWarnings, validation.warnings]);

  const set = (/** @type {string} */ key, /** @type {unknown} */ value) => {
    setFields((current) => ({ ...current, [key]: value }));
    if (key === 'secret') setSecretPasteError('');
  };
  const blur = (/** @type {string} */ key) => setTouched((current) => (current[key] ? current : { ...current, [key]: true }));
  const showError = (/** @type {string} */ key) => {
    if (key === 'secret' && secretPasteError) return secretPasteError;
    const message = validation.errors[key];
    return message && (submitted || touched[key]) ? message : '';
  };

  /** Fill every field from an otpauth:// link pasted into the secret field. */
  const fillFromUri = (/** @type {string} */ text) => {
    try {
      const parsed = parseOtpauth(text);
      setFields(fieldsFromDraft(parsed));
      setParsedWarnings(Array.isArray(parsed.warnings) ? parsed.warnings : []);
      setExtraPeriod(parsed.type === 'totp' && parsed.period !== 30 && parsed.period !== 60 ? parsed.period : null);
      setAllowSeven(parsed.digits === 7);
      if (needsAdvanced(parsed)) setAdvancedOpen(true);
      setSecretPasteError('');
      setTouched({});
    } catch (err) {
      setSecretPasteError(err instanceof OtpauthError ? err.message : 'This link could not be read.');
    }
  };

  /** @param {import('react').ClipboardEvent<HTMLInputElement>} event */
  const onSecretPaste = (event) => {
    const text = event.clipboardData ? event.clipboardData.getData('text') : '';
    if (!text) return;
    if (isOtpauthUri(text)) {
      event.preventDefault();
      fillFromUri(text.trim());
    } else if (isMigrationUri(text)) {
      event.preventDefault();
      if (onText) onText(text.trim());
    }
  };

  const focusFirstError = () => {
    const order = ['issuer', 'name', 'secret', 'counter', 'period'];
    for (const key of order) {
      if (validation.errors[key]) {
        if ((key === 'counter' || key === 'period') && !advancedOpen) setAdvancedOpen(true);
        window.setTimeout(() => {
          const el = refs[/** @type {'issuer'} */ (key)].current;
          if (el) {
            const target = el instanceof HTMLInputElement ? el : el.querySelector('[role="radio"][tabindex="0"]');
            if (target instanceof HTMLElement) target.focus();
          }
        }, 0);
        return;
      }
    }
  };

  const save = async (/** @type {'new'|'replace'} */ how) => {
    if (saving || !draft) return;
    setSaving(true);
    let ok = false;
    if (how === 'replace' && existing) {
      ok = await actions.replaceAccount(existing.id, draft);
      if (ok) toast('Account replaced', { tone: 'success', duration: 2000 });
    } else {
      ok = await actions.addAccounts([createAccount(draft)]);
    }
    if (!mounted.current) return;
    setSaving(false);
    if (ok) onDone();
  };

  /** @param {import('react').FormEvent} event */
  const onSubmit = (event) => {
    event.preventDefault();
    setSubmitted(true);
    if (!validation.ok) {
      focusFirstError();
      return;
    }
    if (existing) return; // the duplicate panel's buttons decide
    save('new');
  };

  const skip = () => {
    toast('Skipped: already in your vault', { tone: 'info' });
    onDone();
  };

  const digitOptions = [
    { value: 6, label: '6' },
    ...(allowSeven || fields.digits === 7 ? [{ value: 7, label: '7' }] : []),
    { value: 8, label: '8' },
  ];
  const periodOptions = [
    { value: 30, label: '30 s' },
    { value: 60, label: '60 s' },
    ...(extraPeriod ? [{ value: extraPeriod, label: `${extraPeriod} s (from link)` }] : []),
  ];

  const ids = {
    issuer: `${baseId}-issuer`,
    name: `${baseId}-name`,
    secret: `${baseId}-secret`,
    algorithm: `${baseId}-algorithm`,
    counter: `${baseId}-counter`,
    advanced: `${baseId}-advanced`,
  };
  const describe = (/** @type {string} */ key, /** @type {string} */ extra = '') => {
    const parts = [];
    if (showError(key)) parts.push(`${ids[/** @type {'issuer'} */ (key)]}-error`);
    if (extra) parts.push(extra);
    return parts.length ? parts.join(' ') : undefined;
  };

  const issuerError = showError('issuer');
  const nameError = showError('name');
  const secretError = showError('secret');
  const counterError = showError('counter');
  const periodError = showError('period');
  const digitsError = showError('digits');
  const algorithmError = showError('algorithm');

  return (
    <form onSubmit={onSubmit} noValidate aria-busy={saving} className="space-y-5">
      {source !== 'manual' ? (
        <p ref={introRef} tabIndex={-1} className="text-sm text-muted focus:outline-none">
          Check the details below, then save. Nothing is stored until you do.
        </p>
      ) : (
        <p className="text-sm text-muted">
          Type the setup key the service shows (often under &ldquo;Can&apos;t scan the code?&rdquo;), or paste its
          otpauth:// link into the key field.
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={ids.issuer} className="label">
            Issuer
          </label>
          <input
            ref={refs.issuer}
            id={ids.issuer}
            className="input mt-1.5"
            value={fields.issuer}
            onChange={(event) => set('issuer', event.target.value)}
            onBlur={() => blur('issuer')}
            maxLength={MAX_LABEL_LENGTH}
            placeholder="e.g. GitHub"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!issuerError}
            aria-describedby={describe('issuer')}
          />
          <FieldError id={`${ids.issuer}-error`} message={issuerError} />
        </div>
        <div>
          <label htmlFor={ids.name} className="label">
            Account name
          </label>
          <input
            ref={refs.name}
            id={ids.name}
            className="input mt-1.5"
            value={fields.name}
            onChange={(event) => set('name', event.target.value)}
            onBlur={() => blur('name')}
            maxLength={MAX_LABEL_LENGTH}
            placeholder="e.g. you@example.com"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!nameError}
            aria-describedby={describe('name')}
          />
          <FieldError id={`${ids.name}-error`} message={nameError} />
        </div>
      </div>

      <div>
        <label htmlFor={ids.secret} className="label">
          Secret key
        </label>
        <div className="relative mt-1.5">
          <input
            ref={refs.secret}
            id={ids.secret}
            type="text"
            className={`input pr-12 font-mono tracking-wide ${secretVisible ? '' : '[-webkit-text-security:disc]'}`}
            value={fields.secret}
            onChange={(event) => set('secret', event.target.value)}
            onBlur={() => blur('secret')}
            onPaste={onSecretPaste}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            inputMode="text"
            placeholder="Base32, e.g. JBSW Y3DP EHPK 3PXP"
            aria-invalid={!!secretError}
            aria-describedby={describe('secret', `${ids.secret}-hint`)}
          />
          {maskSupported ? (
            <button
              type="button"
              className="btn-icon absolute right-0 top-0"
              aria-pressed={secretVisible}
              aria-controls={ids.secret}
              aria-label="Show secret key"
              onClick={() => setSecretVisible((visible) => !visible)}
            >
              {secretVisible ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          ) : null}
        </div>
        <p id={`${ids.secret}-hint`} className="hint mt-1.5">
          Letters A–Z and digits 2–7. Spaces and dashes are ignored.
        </p>
        <FieldError id={`${ids.secret}-error`} message={secretError} />
      </div>

      <Segmented
        label="Type"
        name={`${baseId}-type`}
        value={fields.type}
        options={TYPE_OPTIONS}
        onChange={(value) => set('type', value)}
      />

      <div className="rounded-xl border border-line">
        <button
          type="button"
          className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-4 text-sm font-medium text-fg"
          aria-expanded={advancedOpen}
          aria-controls={ids.advanced}
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          <span>
            Advanced{' '}
            <span className="font-normal text-muted">
              ({fields.algorithm === 'SHA1' ? 'SHA-1' : fields.algorithm === 'SHA256' ? 'SHA-256' : 'SHA-512'}, {fields.digits}{' '}
              digits{fields.type === 'totp' ? `, ${fields.period} s` : `, counter ${fields.counter || 0}`})
            </span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${advancedOpen ? 'rotate-180' : ''}`} />
        </button>
        <div id={ids.advanced} hidden={!advancedOpen} className="space-y-4 border-t border-line px-4 pb-4 pt-3">
          <p className="hint">Change these only if the service says so; most use SHA-1, 6 digits and 30 seconds.</p>
          <div>
            <label htmlFor={ids.algorithm} className="label">
              Algorithm
            </label>
            <select
              id={ids.algorithm}
              className="input mt-1.5"
              value={fields.algorithm}
              onChange={(event) => set('algorithm', event.target.value)}
              aria-invalid={!!algorithmError}
            >
              <option value="SHA1">SHA-1</option>
              <option value="SHA256">SHA-256</option>
              <option value="SHA512">SHA-512</option>
            </select>
            <FieldError id={`${ids.algorithm}-error`} message={algorithmError} />
          </div>
          <div>
            <Segmented
              label="Digits"
              name={`${baseId}-digits`}
              value={fields.digits}
              options={digitOptions}
              onChange={(value) => set('digits', value)}
            />
            <FieldError id={`${baseId}-digits-error`} message={digitsError} />
          </div>
          {fields.type === 'totp' ? (
            <div ref={refs.period}>
              <Segmented
                label="Period"
                name={`${baseId}-period`}
                value={fields.period}
                options={periodOptions}
                onChange={(value) => set('period', value)}
              />
              <FieldError id={`${baseId}-period-error`} message={periodError} />
            </div>
          ) : (
            <div>
              <label htmlFor={ids.counter} className="label">
                Counter
              </label>
              <input
                ref={refs.counter}
                id={ids.counter}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                className="input mt-1.5"
                value={fields.counter}
                onChange={(event) => set('counter', event.target.value)}
                onBlur={() => blur('counter')}
                aria-invalid={!!counterError}
                aria-describedby={describe('counter', `${ids.counter}-hint`)}
              />
              <p id={`${ids.counter}-hint`} className="hint mt-1.5">
                The service&apos;s current counter. New HOTP accounts usually start at 0.
              </p>
              <FieldError id={`${ids.counter}-error`} message={counterError} />
            </div>
          )}
        </div>
      </div>

      {warnings.length ? (
        <ul className="space-y-1.5 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3">
          {warnings.map((text) => (
            <li key={text} className="flex items-start gap-2 text-sm text-fg">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <LiveCodePreview draft={draft} />

      {existing ? (
        <div role="region" aria-label="Possible duplicate" className="space-y-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3">
          <p className="flex items-start gap-2 text-sm text-fg">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
            <span>
              <span className="font-medium">{accountLabel(existing)}</span> is already in your{' '}
              {mode === 'demo' ? 'demo' : 'vault'} with {matchKind}.
            </span>
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            {onBack ? (
              <button type="button" className="btn btn-ghost sm:mr-auto" onClick={onBack} disabled={saving}>
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
            ) : null}
            <button type="button" className="btn btn-secondary" onClick={skip} disabled={saving}>
              Skip
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => save('replace')} disabled={saving || !draft}>
              Replace
            </button>
            <button type="button" className="btn btn-primary" onClick={() => save('new')} disabled={saving || !draft}>
              Keep both
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {onBack ? (
            <button type="button" className="btn btn-ghost sm:mr-auto" onClick={onBack} disabled={saving}>
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
          ) : null}
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save account'}
          </button>
        </div>
      )}
    </form>
  );
}
