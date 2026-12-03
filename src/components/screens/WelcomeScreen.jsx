import ScreenLayout from './ScreenLayout.jsx';
import { Notice, StorageBanner } from '../Banners.jsx';
import { Lock, Shield, Sparkles, WifiOff } from '../Icons.jsx';

const POINTS = [
  {
    Icon: Lock,
    title: 'Encrypted on this device',
    text: 'AES-256-GCM with a key derived from a passphrase only you know. It is never stored or sent anywhere.',
  },
  {
    Icon: Shield,
    title: 'No account, no server',
    text: 'Codes are computed in your browser and match Google Authenticator, Microsoft Authenticator and Authy.',
  },
  {
    Icon: WifiOff,
    title: 'Works offline',
    text: 'Once installed, PulseAuth keeps working without a connection.',
  },
];

/**
 * First-run screen (no vault stored).
 *
 * @param {{
 *   storageOk: boolean,
 *   notice?: string,
 *   onCreate: () => void,
 *   onDemo: () => void,
 *   onRestore: () => void,
 *   onAbout: () => void,
 *   banner?: import('react').ReactNode,
 * }} props
 */
export default function WelcomeScreen({ storageOk, notice, onCreate, onDemo, onRestore, onAbout, banner }) {
  return (
    <ScreenLayout onAbout={onAbout} top={banner}>
      <h1 className="text-center text-2xl font-semibold tracking-tight text-fg sm:text-[28px] sm:leading-tight">
        Two-step codes that never leave this device
      </h1>
      <ul className="mt-6 space-y-4">
        {POINTS.map(({ Icon, title, text }) => (
          <li key={title} className="flex items-start gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
              <Icon className="h-5 w-5" />
            </span>
            <span>
              <span className="block text-sm font-medium text-fg">{title}</span>
              <span className="block text-sm text-muted">{text}</span>
            </span>
          </li>
        ))}
      </ul>

      {notice ? (
        <div className="mt-6">
          <Notice>{notice}</Notice>
        </div>
      ) : null}
      {!storageOk ? (
        <div className="mt-6">
          <StorageBanner />
        </div>
      ) : null}

      <div className="mt-6 flex flex-col gap-2">
        <button type="button" className="btn btn-primary w-full" onClick={onCreate} disabled={!storageOk}>
          <Lock className="h-4 w-4" />
          Create Encrypted Vault
        </button>
        <button type="button" className="btn btn-secondary w-full" onClick={onDemo}>
          <Sparkles className="h-4 w-4" />
          Try Demo Mode
        </button>
      </div>
      <p className="mt-4 text-center text-sm text-muted">
        Have a backup file?{' '}
        <button type="button" className="link" onClick={onRestore} disabled={!storageOk}>
          Restore from backup
        </button>
      </p>
    </ScreenLayout>
  );
}
