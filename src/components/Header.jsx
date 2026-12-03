import { useState } from 'react';
import { Eye, EyeOff, Help, Lock, Logo, Plus, Search, Settings, ShieldCheck } from './Icons.jsx';

/**
 * Sticky app header for the unlocked and demo screens (spec §6).
 *
 * Layout: brand + "100% Local" badge on the left, actions on the right. The search field sits
 * between them from 768 px up and on its own full-width row below that, so the header never
 * overflows a phone screen (the full badge text appears from 1280 px; narrower screens show
 * "100% Local" while the accessible name keeps the full text).
 *
 * @param {{
 *   mode: 'unlocked'|'demo',
 *   query: string,
 *   onQueryChange: (value: string) => void,
 *   searchRef: { current: HTMLInputElement|null },
 *   blurred: boolean,
 *   onToggleBlur: () => void,
 *   onAdd: () => void,
 *   onSettings: () => void,
 *   onLock: () => void,
 *   onHelp: () => void,
 *   onAbout: () => void,
 *   shortcutsEnabled: boolean,
 * }} props
 */
export default function Header({
  mode,
  query,
  onQueryChange,
  searchRef,
  blurred,
  onToggleBlur,
  onAdd,
  onSettings,
  onLock,
  onHelp,
  onAbout,
  shortcutsEnabled,
}) {
  const [searchFocused, setSearchFocused] = useState(false);
  const hint = (/** @type {string} */ key) => (shortcutsEnabled ? ` (${key})` : '');

  /** @param {import('react').KeyboardEvent<HTMLInputElement>} event */
  const onSearchKeyDown = (event) => {
    if (event.key !== 'Escape') return;
    // First Escape clears the field, a second one leaves it. preventDefault also stops the
    // browser's own clearing of type="search" fields, so the two steps stay predictable.
    event.preventDefault();
    event.stopPropagation();
    if (query) onQueryChange('');
    else event.currentTarget.blur();
  };

  return (
    <header className="pt-safe sticky top-0 z-20 border-b border-line bg-bg/80 backdrop-blur-md">
      <div className="px-safe">
        <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center gap-x-2 gap-y-2 px-4 py-2 sm:px-6 md:flex-nowrap md:gap-x-3">
          <div className="mr-auto flex min-w-0 items-center gap-2">
            <Logo className="h-7 w-7 shrink-0" />
            <span className="hidden text-base font-semibold tracking-tight text-fg sm:inline">PulseAuth</span>
            <button
              type="button"
              onClick={onAbout}
              aria-label="100% Local • Zero-Knowledge Vault (about the security model)"
              className="group inline-flex min-h-[44px] items-center rounded-full"
            >
              <span className="chip whitespace-nowrap transition-colors group-hover:border-accent/50 group-hover:text-fg">
                <ShieldCheck className="h-3.5 w-3.5 text-accent" />
                <span className="xl:hidden">100% Local</span>
                <span className="hidden xl:inline">100% Local • Zero-Knowledge Vault</span>
              </span>
            </button>
          </div>

          <div className="order-last w-full md:order-none md:w-auto md:max-w-md md:flex-1" role="search">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                ref={searchRef}
                type="search"
                className="input pl-9 pr-10"
                aria-label="Search accounts"
                placeholder="Search"
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={onSearchKeyDown}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="search"
              />
              {shortcutsEnabled && !query && !searchFocused ? (
                <span className="kbd pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 sm:inline-flex" aria-hidden="true">
                  /
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              className="btn-icon"
              aria-pressed={blurred}
              aria-label="Hide codes"
              title={`${blurred ? 'Show codes' : 'Hide codes'}${hint('B')}`}
              onClick={onToggleBlur}
            >
              {blurred ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
            <button
              type="button"
              className="btn btn-primary px-3 sm:px-4"
              aria-label="Add account"
              title={`Add account${hint('N')}`}
              onClick={onAdd}
            >
              <Plus className="h-5 w-5" />
              <span className="hidden sm:inline">Add</span>
            </button>
            <button type="button" className="btn-icon" aria-label="Settings" title="Settings" onClick={onSettings}>
              <Settings className="h-5 w-5" />
            </button>
            {mode === 'unlocked' ? (
              <button
                type="button"
                className="btn-icon"
                aria-label="Lock vault"
                title={`Lock vault${hint('L')}`}
                onClick={onLock}
              >
                <Lock className="h-5 w-5" />
              </button>
            ) : null}
            <button
              type="button"
              className="btn-icon hidden sm:inline-flex"
              aria-label="Keyboard shortcuts"
              title={`Keyboard shortcuts${hint('?')}`}
              onClick={onHelp}
            >
              <Help className="h-5 w-5" />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
