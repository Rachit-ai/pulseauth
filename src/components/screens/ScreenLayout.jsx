import { Logo, ShieldCheck } from '../Icons.jsx';

/**
 * Centred single-column layout shared by the pre-unlock screens (welcome, create, unlock,
 * damaged, unsupported): wordmark, one card, optional content under the card.
 *
 * @param {{
 *   children: import('react').ReactNode,
 *   below?: import('react').ReactNode,
 *   top?: import('react').ReactNode,
 *   onAbout?: () => void,
 *   wide?: boolean,
 * }} props
 */
export default function ScreenLayout({ children, below, top, onAbout, wide = false }) {
  return (
    <div className="pt-safe pb-safe px-safe flex min-h-dvh flex-col">
      {top ? <div className="mx-auto mt-4 w-full max-w-[1280px] px-4 sm:px-6">{top}</div> : null}
      <main id="main" tabIndex={-1} className="flex flex-1 flex-col items-center justify-center px-4 py-10 focus:outline-none">
        <div className={`w-full ${wide ? 'max-w-lg' : 'max-w-md'}`}>
          <div className="mb-6 flex flex-col items-center gap-3">
            <div className="flex items-center gap-2.5">
              <Logo className="h-9 w-9" />
              <span className="text-xl font-semibold tracking-tight text-fg">PulseAuth</span>
            </div>
            {onAbout ? (
              <button
                type="button"
                onClick={onAbout}
                aria-label="100% Local • Zero-Knowledge Vault (about the security model)"
                className="group inline-flex min-h-[44px] items-center rounded-full"
              >
                <span className="chip transition-colors group-hover:border-accent/50 group-hover:text-fg">
                  <ShieldCheck className="h-3.5 w-3.5 text-accent" />
                  100% Local • Zero-Knowledge Vault
                </span>
              </button>
            ) : null}
          </div>
          <div className="card p-6 sm:p-8">{children}</div>
          {below ? <div className="mt-6">{below}</div> : null}
        </div>
      </main>
    </div>
  );
}
