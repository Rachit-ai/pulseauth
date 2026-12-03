import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../AppContext.js';
import { AlertTriangle, ArrowLeft, Camera, Info } from '../Icons.jsx';
import { accountLabel, createAccount, findDuplicates } from '../../lib/accounts.js';

/**
 * Google Authenticator export import (spec §5.5, stretch): choose which decoded accounts to add.
 * Exports with many accounts span several QR codes; the user can scan them one after another and
 * the batches are merged by the parent (AddAccountModal).
 *
 * @typedef {{ uid: number, draft: any }} DraftEntry
 * @typedef {{ key: string, size: number, scanned: number[], entries: DraftEntry[],
 *   unsupported: Array<{ issuer: string, name: string, reason: string }> }} Batch
 *
 * @param {{
 *   batches: Batch[],
 *   onImported: () => void,
 *   onScanMore: () => void,
 *   onBack: () => void,
 * }} props
 */
export default function MigrationSelect({ batches, onImported, onScanMore, onBack }) {
  const { accounts, actions } = useApp();
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  const headingRef = useRef(/** @type {HTMLHeadingElement|null} */ (null));
  useEffect(() => {
    mounted.current = true;
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
    };
  }, []);

  const entries = useMemo(() => batches.flatMap((batch) => batch.entries), [batches]);
  const unsupported = useMemo(() => batches.flatMap((batch) => batch.unsupported), [batches]);
  const incomplete = batches.filter((batch) => batch.size > 1 && batch.scanned.length < batch.size);

  const existingFor = useMemo(() => {
    /** @type {Map<number, any>} */
    const map = new Map();
    for (const entry of entries) {
      const found = findDuplicates(accounts, entry.draft);
      const match = found.bySecret || found.byLabel;
      if (match) map.set(entry.uid, match);
    }
    return map;
  }, [entries, accounts]);

  const [selected, setSelected] = useState(
    () => new Set(entries.filter((entry) => !existingFor.has(entry.uid)).map((entry) => entry.uid)),
  );

  const toggle = (/** @type {number} */ uid) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const chosen = entries.filter((entry) => selected.has(entry.uid));

  const importSelected = async () => {
    if (saving || chosen.length === 0) return;
    setSaving(true);
    const ok = await actions.addAccounts(chosen.map((entry) => createAccount(entry.draft)));
    if (!mounted.current) return;
    setSaving(false);
    if (ok) onImported();
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg focus:outline-none">
          Import from Google Authenticator
        </h3>
        <p className="mt-1 text-sm text-muted">
          Choose the accounts to add. Accounts already in PulseAuth are not selected.
        </p>
      </div>

      {incomplete.map((batch) => (
        <div key={batch.key} className="flex flex-col gap-3 rounded-xl border border-accent2/40 bg-accent2/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2 text-sm text-fg">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent2" />
            <span>
              Scanned {batch.scanned.length} of {batch.size} QR codes from this export.
            </span>
          </p>
          <button type="button" className="btn btn-secondary shrink-0" onClick={onScanMore} disabled={saving}>
            <Camera className="h-4 w-4" />
            Scan next code
          </button>
        </div>
      ))}

      {entries.length ? (
        <fieldset className="space-y-2" disabled={saving}>
          <legend className="sr-only">Accounts to import</legend>
          <div className="flex items-center justify-between gap-2">
            <p className="section-title" aria-hidden="true">
              Accounts in this export ({entries.length})
            </p>
            <div className="flex gap-1">
              <button
                type="button"
                className="btn btn-ghost px-3"
                onClick={() => setSelected(new Set(entries.map((entry) => entry.uid)))}
              >
                Select all
              </button>
              <button type="button" className="btn btn-ghost px-3" onClick={() => setSelected(new Set())}>
                Select none
              </button>
            </div>
          </div>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {entries.map((entry) => {
              const { draft } = entry;
              const existing = existingFor.get(entry.uid);
              const inputId = `migration-entry-${entry.uid}`;
              return (
                <li key={entry.uid}>
                  <label htmlFor={inputId} className="flex min-h-[44px] cursor-pointer items-start gap-3 px-4 py-3">
                    <input
                      id={inputId}
                      type="checkbox"
                      className="mt-1 h-5 w-5 shrink-0 accent-accent"
                      checked={selected.has(entry.uid)}
                      onChange={() => toggle(entry.uid)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{accountLabel(draft)}</span>
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        <span className="chip">{draft.type === 'hotp' ? 'HOTP' : 'TOTP'}</span>
                        <span className="chip">
                          {draft.algorithm === 'SHA1' ? 'SHA-1' : draft.algorithm === 'SHA256' ? 'SHA-256' : 'SHA-512'}
                        </span>
                        <span className="chip">{draft.digits} digits</span>
                        {existing ? <span className="chip border-warn/50 text-warn">Already in PulseAuth</span> : null}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : (
        <p className="text-sm text-muted">This export contains no accounts PulseAuth can use.</p>
      )}

      {unsupported.length ? (
        <div className="space-y-2">
          <h4 className="section-title">Can&apos;t be imported ({unsupported.length})</h4>
          <ul className="space-y-1.5 rounded-xl border border-line px-4 py-3">
            {unsupported.map((item, index) => (
              <li key={index} className="flex items-start gap-2 text-sm">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                <span>
                  <span className="font-medium text-fg">{item.issuer || item.name || 'Unnamed account'}</span>
                  {item.issuer && item.name ? <span className="text-muted"> ({item.name})</span> : null}
                  <span className="text-muted"> — {item.reason}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn btn-ghost sm:mr-auto" onClick={onBack} disabled={saving}>
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <button type="button" className="btn btn-primary" onClick={importSelected} disabled={saving || chosen.length === 0}>
          {saving
            ? 'Importing…'
            : chosen.length === 1
              ? 'Import 1 account'
              : `Import ${chosen.length} accounts`}
        </button>
      </div>
    </div>
  );
}
