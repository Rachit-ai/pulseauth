import { useId } from 'react';
import {
  AlertTriangle,
  Check,
  Close,
  Download,
  Info,
  Key,
  Lock,
  Logo,
  Monitor,
  Shield,
  ShieldCheck,
  WifiOff,
} from './Icons.jsx';

/**
 * About PulseAuth: version, the "100% Local • Zero-Knowledge Vault" badge, and the Security Model
 * (spec §1.6 and §9). Pure content with no state and no context, so it renders the same in the
 * About dialog, in Settings → About and on screens shown before unlock.
 *
 * The Security Model comes first, straight after the version line, because the badge opens it.
 * The copy states plainly what the app does and does not protect against; no superlatives.
 * Nothing here links anywhere: the app makes no network requests.
 */

/** Injected by vite.config.js (`define`); 'dev' when the module runs without it. */
// eslint-disable-next-line no-undef
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? String(__APP_VERSION__) : 'dev';

const BADGE_TEXT = '100% Local • Zero-Knowledge Vault';

const PROTECTS = Object.freeze([
  {
    title: 'Casual inspection of device storage.',
    text: 'Browser storage holds only the encrypted vault and four display preferences. Secrets, issuers and account names exist only inside the ciphertext.',
  },
  {
    title: 'Stolen backup files.',
    text: 'A backup is the encrypted vault itself. Opening it needs the master passphrase that was in use when it was made, so a strong passphrase is what keeps it safe.',
  },
  {
    title: 'Network eavesdropping.',
    text: 'Your accounts and codes never travel over the network: once its files have loaded, PulseAuth sends no requests of its own, so there is nothing to intercept.',
  },
]);

const DOES_NOT_PROTECT = Object.freeze([
  {
    title: 'Malware or keyloggers.',
    text: 'Software running on this device can record your passphrase as you type it and read codes from the screen.',
  },
  {
    title: 'Malicious browser extensions.',
    text: 'An extension allowed to read this page can see everything the page shows.',
  },
  {
    title: 'A compromised host serving altered JavaScript.',
    text: 'Modified code could capture your passphrase. Installing the app, or hosting a build you trust yourself, narrows this risk.',
  },
  {
    title: 'Weak passphrases.',
    text: 'Anyone holding a copy of the vault or a backup can try passphrases offline, as fast as their hardware allows.',
  },
  {
    title: 'Losing this device without a backup.',
    text: 'There is no cloud copy and no account to recover. Without a backup, the accounts on a lost device are gone.',
  },
]);

const HOW_IT_WORKS = Object.freeze([
  {
    Icon: Key,
    text: 'Your master passphrase goes through PBKDF2-HMAC-SHA-256 with 600,000 iterations to derive an AES-256-GCM key. The key never leaves memory: it cannot be exported and is never stored.',
  },
  {
    Icon: Lock,
    text: 'Every new vault and every passphrase change uses a fresh random salt, and every save uses a fresh random IV.',
  },
  {
    Icon: ShieldCheck,
    text: "Codes are computed locally with the browser's WebCrypto HMAC, as specified in RFC 4226 (HOTP) and RFC 6238 (TOTP).",
  },
  {
    Icon: WifiOff,
    text: "A Content-Security-Policy with connect-src 'none' tells the browser to block any network request the page might attempt.",
  },
  {
    Icon: Info,
    text: 'Locking discards the key and the decrypted accounts. Browsers cannot guarantee that memory is wiped at once, so lock the vault when you step away.',
  },
]);

/**
 * @param {{ headingLevel?: number }} props  level of the section headings (default 3, i.e. inside a
 *   dialog whose title is an h2); the per-column headings use the next level down.
 */
export default function AboutContent({ headingLevel = 3 }) {
  const level = clampLevel(headingLevel);
  const Heading = /** @type {'h2'|'h3'|'h4'|'h5'|'h6'} */ (`h${level}`);
  const SubHeading = /** @type {'h3'|'h4'|'h5'|'h6'} */ (`h${Math.min(6, level + 1)}`);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const ids = {
    model: `about-${uid}-model`,
    how: `about-${uid}-how`,
    verify: `about-${uid}-verify`,
    install: `about-${uid}-install`,
  };

  return (
    <div className="space-y-7 text-sm leading-relaxed text-muted">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-line bg-elev text-fg">
            <Logo className="h-7 w-7" />
          </span>
          <div className="min-w-0">
            <p className="text-base font-semibold text-fg">PulseAuth</p>
            <p className="text-xs text-muted">
              Version <span className="font-mono text-fg">{APP_VERSION}</span>
            </p>
          </div>
        </div>
        <span className="chip border-accent/40 text-accent">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          {BADGE_TEXT}
        </span>
      </div>

      <p>
        PulseAuth generates two-step verification codes (TOTP and HOTP) entirely in this browser. Your
        accounts are kept in a vault encrypted with your master passphrase, and nothing is sent anywhere.
      </p>

      <section aria-labelledby={ids.model} className="space-y-3">
        <Heading id={ids.model} className="flex items-center gap-2 text-base font-semibold text-fg">
          <Shield className="h-5 w-5 shrink-0 text-accent2" />
          Security model
        </Heading>
        {/* Stacked rather than side by side: this content also renders in the narrower Settings panel. */}
        <div className="grid gap-3">
          <div className="rounded-xl border border-line bg-elev p-4">
            <SubHeading className="text-sm font-semibold text-fg">It protects against</SubHeading>
            <ul className="mt-3 space-y-3">
              {PROTECTS.map((item) => (
                <li key={item.title} className="flex gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <span>
                    <span className="font-medium text-fg">{item.title}</span> {item.text}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-xl border border-line bg-elev p-4">
            <SubHeading className="text-sm font-semibold text-fg">It does not protect against</SubHeading>
            <ul className="mt-3 space-y-3">
              {DOES_NOT_PROTECT.map((item) => (
                <li key={item.title} className="flex gap-2.5">
                  <Close className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                  <span>
                    <span className="font-medium text-fg">{item.title}</span> {item.text}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section aria-labelledby={ids.how} className="space-y-3">
        <Heading id={ids.how} className="flex items-center gap-2 text-base font-semibold text-fg">
          <Lock className="h-5 w-5 shrink-0 text-accent2" />
          How it works
        </Heading>
        <ul className="space-y-3">
          {HOW_IT_WORKS.map(({ Icon, text }) => (
            <li key={text} className="flex gap-2.5">
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby={ids.verify} className="space-y-3">
        <Heading id={ids.verify} className="flex items-center gap-2 text-base font-semibold text-fg">
          <WifiOff className="h-5 w-5 shrink-0 text-accent2" />
          Verify zero network
        </Heading>
        <ol className="list-decimal space-y-1.5 pl-5 marker:text-muted">
          <li>
            Open your browser&apos;s developer tools: <span className="font-medium text-fg">DevTools → Network</span>.
          </li>
          <li>Reload the page, then unlock the vault and use the app as usual.</li>
          <li>
            After the initial static files, no further requests appear, and the Content-Security-Policy
            would block any that were attempted. The only exception is the browser itself occasionally
            re-checking PulseAuth&apos;s own service-worker file (sw.js) for a new version; that check
            carries none of your data.
          </li>
        </ol>
      </section>

      <section aria-labelledby={ids.install} className="space-y-3">
        <Heading id={ids.install} className="flex items-center gap-2 text-base font-semibold text-fg">
          <Monitor className="h-5 w-5 shrink-0 text-accent2" />
          Install &amp; self-host
        </Heading>
        <ul className="space-y-3">
          <li className="flex gap-2.5">
            <Download className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              Install PulseAuth as an app (browser menu → <span className="font-medium text-fg">Install</span>, or on
              iPhone and iPad: <span className="font-medium text-fg">Share → Add to Home Screen</span>) and it keeps
              working offline.
            </span>
          </li>
          <li className="flex gap-2.5">
            <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              The build is a static folder of files you can host on any web server or static host, including
              under a sub-path of your own site.
            </span>
          </li>
        </ul>
        <div className="flex items-start gap-2.5 rounded-xl border border-warn/40 bg-warn/10 p-3 text-fg">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          <p>
            <span className="font-medium">Storage note:</span> browsers, Safari especially, may delete the
            data of sites you rarely visit unless the app is installed to the Home Screen. Keep a recent
            backup somewhere other than this device.
          </p>
        </div>
      </section>
    </div>
  );
}

/** @param {unknown} value → integer heading level 2–6 (default 3) */
function clampLevel(value) {
  const level = Math.round(Number(value));
  if (!Number.isFinite(level)) return 3;
  return Math.min(6, Math.max(2, level));
}
