import { useEffect, useState } from 'react';
import { Clock, Key } from '../Icons.jsx';
import { subscribe } from '../../lib/ticker.js';
import { utcOffsetLabel } from '../../lib/format.js';
import { Callout, PanelHeader } from './SettingsParts.jsx';

/**
 * Settings → Clock (spec §7): ticking UTC and local time (HH:MM:SS, tabular figures) and the UTC
 * offset, so the user can compare this device's clock with a trusted one.
 *
 * Driven by the shared ticker (ticker.subscribe) like every other clock in the app; React state
 * changes only when the displayed second changes, never per animation frame. The times are not in a
 * live region, so screen readers do not announce them every second.
 */

/** @param {number} n */
function pad2(n) {
  return String(n).padStart(2, '0');
}

/** IANA time-zone name ("Europe/Berlin"), or '' when the browser does not report one. */
function timeZoneName() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' ? zone : '';
  } catch {
    return '';
  }
}

/** @param {Date} date */
function localDateLabel(date) {
  try {
    return date.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return date.toDateString();
  }
}

export default function ClockSection() {
  const [second, setSecond] = useState(() => Math.floor(Date.now() / 1000));
  const [zone] = useState(timeZoneName);

  useEffect(() => {
    let last = -1;
    return subscribe((now) => {
      const current = Math.floor(now / 1000);
      if (current !== last) {
        last = current;
        setSecond(current);
      }
    });
  }, []);

  const date = new Date(second * 1000);
  const utcTime = `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`;
  const utcDate = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  const localTime = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  const offset = utcOffsetLabel(date);

  return (
    <div className="space-y-6">
      <PanelHeader
        title="Clock"
        description="Time-based codes are calculated from this device's clock. Compare it with a clock you trust."
      />

      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-line bg-elev p-4">
          <dt className="section-title">UTC</dt>
          <dd className="mt-2 font-mono text-3xl font-semibold tabular-nums text-fg">{utcTime}</dd>
          <dd className="hint mt-1 tabular-nums">{utcDate}</dd>
        </div>
        <div className="rounded-xl border border-line bg-elev p-4">
          <dt className="section-title">Local time</dt>
          <dd className="mt-2 font-mono text-3xl font-semibold tabular-nums text-fg">{localTime}</dd>
          <dd className="hint mt-1">
            <span className="tabular-nums">{offset}</span>
            {zone ? ` · ${zone}` : ''}
            {` · ${localDateLabel(date)}`}
          </dd>
        </div>
      </dl>

      <div className="space-y-2">
        <Callout tone="info" icon={Clock}>
          TOTP needs an accurate clock — turn on automatic time sync if codes are rejected.
        </Callout>
        <Callout tone="info" icon={Key}>
          Keep each service&apos;s recovery codes somewhere safe; they are your way back in if this device is lost.
        </Callout>
      </div>
    </div>
  );
}
