import { useEffect, useId, useRef, useState } from 'react';
import Modal from '../Modal.jsx';
import AboutContent from '../AboutContent.jsx';
import { Clock, Download, Info, Shield, ShieldCheck, Sun } from '../Icons.jsx';
import { useApp } from '../AppContext.js';
import { selfTest } from '../../lib/totp.js';
import AppearanceSection from './AppearanceSection.jsx';
import SecuritySection from './SecuritySection.jsx';
import BackupSection from './BackupSection.jsx';
import ClockSection from './ClockSection.jsx';
import SelfTestSection from './SelfTestSection.jsx';

/**
 * Settings dialog (spec §7, CONTRACT §7): Appearance, Security, Backup, Clock, Self-test, About.
 *
 * Navigation follows the WAI-ARIA tabs pattern with automatic activation: one tab stop (the selected
 * tab), arrow keys move between tabs and show their panel, Home / End jump to the first / last.
 * From 640 px the tabs form a vertical sidebar (Up / Down arrows; Left / Right work too); below it
 * they form a horizontal strip that scrolls sideways (Left / Right only, so Up / Down still scroll the
 * sheet). Only the selected panel is mounted, so the clock ticks only while it is visible.
 *
 * Change master passphrase and Import backup open nested dialogs from their sections (Modal
 * supports nesting); the app itself only knows this component.
 *
 * Needs AppContext (unlocked or demo mode).
 *
 * @param {{
 *   onClose: () => void,
 *   section?: 'appearance'|'security'|'backup'|'clock'|'selftest'|'about',
 * }} props
 */

const SECTIONS = Object.freeze([
  { id: 'appearance', label: 'Appearance', Icon: Sun },
  { id: 'security', label: 'Security', Icon: Shield },
  { id: 'backup', label: 'Backup', Icon: Download },
  { id: 'clock', label: 'Clock', Icon: Clock },
  { id: 'selftest', label: 'Self-test', Icon: ShieldCheck },
  { id: 'about', label: 'About', Icon: Info },
]);
const SECTION_IDS = SECTIONS.map((entry) => entry.id);
/** Tolerated spellings of section ids. */
const ALIASES = Object.freeze({ 'self-test': 'selftest' });
/** Tailwind's `sm` breakpoint: where the tab strip becomes a vertical sidebar. */
const SIDEBAR_QUERY = '(min-width: 640px)';

/**
 * @param {unknown} value
 * @returns {string|null} a known section id, or null
 */
function toSection(value) {
  if (typeof value !== 'string') return null;
  const key = ALIASES[/** @type {keyof typeof ALIASES} */ (value)] || value;
  return SECTION_IDS.includes(key) ? key : null;
}

/**
 * Live result of a media query (false where matchMedia is unavailable).
 * @param {string} query
 */
function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => {
    try {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    /** @type {MediaQueryList} */
    let list;
    try {
      list = window.matchMedia(query);
    } catch {
      return undefined;
    }
    const update = () => setMatches(list.matches);
    update();
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', update);
      return () => list.removeEventListener('change', update);
    }
    if (typeof list.addListener === 'function') {
      list.addListener(update); // Safari < 14
      return () => list.removeListener(update);
    }
    return undefined;
  }, [query]);

  return matches;
}

/**
 * Scrolls the nearest scrolling ancestor of `el` (the dialog body) back to its top.
 * @param {HTMLElement|null} el
 */
function scrollAncestorToTop(el) {
  let node = el ? el.parentElement : null;
  while (node && node !== document.body && node !== document.documentElement) {
    const { overflowY } = window.getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      node.scrollTop = 0;
      return;
    }
    node = node.parentElement;
  }
}

export default function SettingsModal({ onClose, section }) {
  const { actions } = useApp();
  const reactId = useId();
  const baseId = `settings-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  /** @param {string} id */
  const tabId = (id) => `${baseId}-tab-${id}`;
  /** @param {string} id */
  const panelId = (id) => `${baseId}-panel-${id}`;

  const [active, setActive] = useState(() => toSection(section) || 'appearance');
  const [test, setTest] = useState(
    /** @type {{ running: boolean, results: Array<{ id: string, label: string, expected: string, actual: string, pass: boolean }>|null, failed: boolean }} */ ({
      running: false,
      results: null,
      failed: false,
    }),
  );
  const vertical = useMediaQuery(SIDEBAR_QUERY);

  const tabRefs = useRef(/** @type {Array<HTMLButtonElement|null>} */ ([]));
  /** The selected tab: the dialog's initial focus. */
  const selectedTabRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const panelRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const mountedRef = useRef(false);
  const runningRef = useRef(false);
  const sectionPropRef = useRef(section);
  const shownSectionRef = useRef(active);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Follow a new `section` prop (the app may re-open Settings on another section).
  useEffect(() => {
    if (sectionPropRef.current === section) return;
    sectionPropRef.current = section;
    const next = toSection(section);
    if (next) setActive(next);
  }, [section]);

  // A newly selected panel starts at its top, not at the previous panel's scroll position.
  useEffect(() => {
    if (shownSectionRef.current === active) return;
    shownSectionRef.current = active;
    scrollAncestorToTop(panelRef.current);
  }, [active]);

  /** @param {number} index */
  const selectAt = (index) => {
    const entry = SECTIONS[index];
    if (!entry) return;
    setActive(entry.id);
    const el = tabRefs.current[index];
    if (el) el.focus();
  };

  /**
   * @param {import('react').KeyboardEvent<HTMLButtonElement>} event
   * @param {number} index
   */
  const onTabKeyDown = (event, index) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const count = SECTIONS.length;
    const forward = vertical ? ['ArrowDown', 'ArrowRight'] : ['ArrowRight'];
    const backward = vertical ? ['ArrowUp', 'ArrowLeft'] : ['ArrowLeft'];
    let next = -1;
    if (forward.includes(event.key)) next = (index + 1) % count;
    else if (backward.includes(event.key)) next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else return;
    event.preventDefault();
    selectAt(next);
  };

  const runSelfTest = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setTest({ running: true, results: null, failed: false });
    /** @type {Array<{ id: string, label: string, expected: string, actual: string, pass: boolean }>|null} */
    let results = null;
    try {
      const value = await selfTest();
      results = Array.isArray(value) ? value : null;
    } catch {
      results = null;
    }
    runningRef.current = false;
    if (!mountedRef.current) return;
    setTest({ running: false, results, failed: results === null });
  };

  // Demo mode: leave Settings first, then switch to the Create screen.
  const onCreateVault = () => {
    onClose();
    actions.startCreateVault();
  };

  /** @type {import('react').ReactNode} */
  let panel;
  switch (active) {
    case 'security':
      panel = <SecuritySection onCreateVault={onCreateVault} />;
      break;
    case 'backup':
      panel = <BackupSection onCreateVault={onCreateVault} />;
      break;
    case 'clock':
      panel = <ClockSection />;
      break;
    case 'selftest':
      panel = (
        <SelfTestSection running={test.running} results={test.results} failed={test.failed} onRun={runSelfTest} />
      );
      break;
    case 'about':
      panel = <AboutContent headingLevel={3} />;
      break;
    default:
      panel = <AppearanceSection />;
  }

  return (
    <Modal title="Settings" size="lg" onClose={onClose} initialFocusRef={selectedTabRef}>
      <div className="sm:flex sm:items-start sm:gap-6">
        <div
          role="tablist"
          aria-label="Settings sections"
          aria-orientation={vertical ? 'vertical' : 'horizontal'}
          className="-mx-5 mb-5 flex gap-1 overflow-x-auto border-b border-line px-5 pb-3 sm:sticky sm:top-0 sm:mx-0 sm:mb-0 sm:w-40 sm:shrink-0 sm:flex-col sm:overflow-visible sm:border-b-0 sm:p-0"
        >
          {SECTIONS.map(({ id, label, Icon }, index) => {
            const selected = id === active;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                  if (selected) selectedTabRef.current = el;
                }}
                type="button"
                role="tab"
                id={tabId(id)}
                aria-selected={selected}
                // Only the selected tab's panel is mounted, so only it can be referenced.
                aria-controls={selected ? panelId(id) : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActive(id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className="group inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-transparent px-3 text-sm font-medium text-muted transition-colors hover:bg-elev hover:text-fg focus-visible:outline-offset-[-2px] aria-selected:border-line aria-selected:bg-elev aria-selected:font-semibold aria-selected:text-fg sm:w-full"
              >
                <Icon className="h-4 w-4 shrink-0 group-aria-selected:text-accent" />
                {label}
              </button>
            );
          })}
        </div>

        <div
          ref={panelRef}
          role="tabpanel"
          id={panelId(active)}
          aria-labelledby={tabId(active)}
          tabIndex={0}
          className="min-w-0 flex-1 rounded-xl focus-visible:outline-offset-4"
        >
          {panel}
        </div>
      </div>
    </Modal>
  );
}
