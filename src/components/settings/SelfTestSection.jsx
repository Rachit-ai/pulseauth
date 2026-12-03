import { useId } from 'react';
import Spinner from '../Spinner.jsx';
import { AlertTriangle, Check, ShieldCheck } from '../Icons.jsx';
import { TEST_VECTORS } from '../../lib/totp.js';
import { Callout, PanelHeader } from './SettingsParts.jsx';

/**
 * Settings → Self-test (spec §3.3, §7): runs the published RFC 4226 / RFC 6238 vectors through the
 * same code path as real accounts (totp.selfTest) and shows "n/n vectors passed" plus a table.
 * Everything shown here is public RFC data: the RFCs' own test keys and codes, never a user secret.
 * The run itself and its results live in SettingsModal, so they survive switching tabs.
 */

const VECTOR_COUNT = TEST_VECTORS.hotp.length + TEST_VECTORS.totp.length;

/**
 * @typedef {{ id: string, label: string, expected: string, actual: string, pass: boolean }} SelfTestResult
 * @param {{ running: boolean, results: SelfTestResult[]|null, failed: boolean, onRun: () => void }} props
 */
export default function SelfTestSection({ running, results, failed, onRun }) {
  const tableTitleId = `selftest-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}-table`;
  const list = Array.isArray(results) ? results : null;
  const total = list ? list.length : 0;
  const passed = list ? list.filter((result) => result.pass).length : 0;
  const allPassed = total > 0 && passed === total;

  return (
    <div className="space-y-6">
      <PanelHeader
        title="Self-test"
        description={`Checks that this browser computes codes correctly, using the ${VECTOR_COUNT} published test vectors of RFC 4226 (HOTP) and RFC 6238 (TOTP). They use the RFCs' public test keys, never your secrets.`}
      />

      <button
        type="button"
        className="btn btn-primary"
        onClick={onRun}
        aria-disabled={running ? 'true' : undefined}
      >
        {running ? (
          <>
            <Spinner />
            Running…
          </>
        ) : (
          <>
            <ShieldCheck className="h-4 w-4" />
            {list ? 'Run self-test again' : 'Run self-test'}
          </>
        )}
      </button>

      {/* Mounted before any result exists, so the summary is announced when it appears. */}
      <div aria-live="polite">
        {list && total > 0 ? (
          allPassed ? (
            <Callout tone="success" icon={ShieldCheck} title={`${passed}/${total} vectors passed`}>
              This browser computes HOTP and TOTP codes exactly as the RFCs specify, with SHA-1, SHA-256 and SHA-512.
            </Callout>
          ) : (
            <Callout tone="danger" title={`${passed}/${total} vectors passed`}>
              {total - passed} failed: this browser does not compute every code correctly, so services may reject
              codes shown here. Try an up-to-date browser.
            </Callout>
          )
        ) : null}
        {failed ? (
          <Callout tone="danger" title="The self-test could not run">
            This browser does not provide the Web Crypto functions PulseAuth needs here.
          </Callout>
        ) : null}
      </div>

      {list && total > 0 ? (
        <div
          role="region"
          aria-labelledby={tableTitleId}
          tabIndex={0}
          className="overflow-x-auto rounded-xl border border-line"
        >
          <table className="w-full min-w-[24rem] border-collapse text-left text-sm">
            <caption id={tableTitleId} className="sr-only">
              Self-test results for each test vector
            </caption>
            <thead className="bg-elev">
              <tr>
                <th scope="col" className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Vector
                </th>
                <th scope="col" className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Expected
                </th>
                <th scope="col" className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Actual
                </th>
                <th scope="col" className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Result
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.map((result) => (
                <tr key={result.id}>
                  <th scope="row" className="px-3 py-2 font-normal text-fg">
                    {result.label}
                  </th>
                  <td className="px-3 py-2 font-mono tabular-nums text-muted">{result.expected}</td>
                  <td className="px-3 py-2 font-mono tabular-nums text-fg">{result.actual}</td>
                  <td className="px-3 py-2">
                    {result.pass ? (
                      <span className="inline-flex items-center gap-1.5 font-medium text-accent">
                        <Check className="h-4 w-4 shrink-0" />
                        Pass
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-medium text-danger">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        Fail
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
