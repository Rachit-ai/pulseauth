import ScreenLayout from './ScreenLayout.jsx';
import { AlertTriangle } from '../Icons.jsx';

/**
 * Shown when the page is not a secure context or WebCrypto is missing (spec §2). The app refuses
 * to run rather than run insecurely; nothing has been read or changed.
 *
 * @param {{ reason?: string }} props
 */
export default function UnsupportedScreen({ reason }) {
  const insecure = typeof window !== 'undefined' && window.isSecureContext === false;
  return (
    <ScreenLayout>
      <div className="flex flex-col items-center text-center">
        <span className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-warn/15 text-warn">
          <AlertTriangle className="h-6 w-6" />
        </span>
        <h1 className="text-xl font-semibold text-fg">PulseAuth needs a secure connection</h1>
      </div>
      <div className="mt-4 space-y-3 text-sm text-muted">
        <p>
          PulseAuth encrypts your accounts with your browser&apos;s built-in Web Crypto API. Browsers only provide it on
          pages served over HTTPS or from this computer (localhost), so PulseAuth stops here instead of running
          insecurely.
        </p>
        <p>
          {insecure
            ? 'Open this page over HTTPS (its address should start with “https”), or run PulseAuth locally.'
            : 'This browser does not provide the Web Crypto API here. Use an up-to-date browser over HTTPS.'}
        </p>
        {reason ? <p className="text-fg">{reason}</p> : null}
        <p>Nothing was read or changed.</p>
      </div>
    </ScreenLayout>
  );
}
