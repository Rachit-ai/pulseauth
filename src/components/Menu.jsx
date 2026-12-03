import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MoreVertical } from './Icons.jsx';

/**
 * Menu button (CONTRACT §4; WAI-ARIA APG "menu button" pattern).
 *
 * - Trigger: `.btn-icon` with aria-label, aria-haspopup="menu", aria-expanded and (while open)
 *   aria-controls. Enter / Space / click open the menu and focus the first item; ArrowDown opens
 *   on the first item, ArrowUp on the last.
 * - Popup: role="menu" labelled by the trigger, items are role="menuitem" buttons with
 *   tabIndex -1 and roving DOM focus: ArrowDown / ArrowUp (wrapping), Home / End. Disabled items
 *   stay visible (aria-disabled) but are skipped by the arrow keys and cannot be activated.
 * - Enter / Space (native button activation) or a click selects: the menu closes, focus returns
 *   to the trigger, then the item's onSelect() runs (so a dialog it opens returns focus to the
 *   trigger when it closes).
 * - Escape closes, returns focus to the trigger and stops propagation (an enclosing Modal or the
 *   app's Esc shortcut never sees it). Tab closes and focus moves on from the trigger as usual.
 *   A pointerdown outside the menu or focus moving elsewhere closes it too.
 * - Positioning: absolute, z-30, right-aligned to the trigger for align="end" (left for
 *   "start"), below the trigger, flipped above when there is no room below. Ancestors must not
 *   clip (no overflow-hidden) or create a stacking context: `.card` does neither.
 *
 * @typedef {Object} MenuItem
 * @property {string} id
 * @property {import('react').ReactNode} label
 * @property {import('react').ReactNode} [icon]
 * @property {() => void} onSelect
 * @property {boolean} [danger]
 * @property {boolean} [disabled]
 *
 * @param {{
 *   label: string,
 *   icon?: import('react').ReactNode,
 *   items: MenuItem[],
 *   align?: 'start'|'end',
 *   className?: string,
 * }} props
 */
export default function Menu({ label, icon, items, align = 'end', className = '' }) {
  const reactId = useId();
  const baseId = `menu-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const triggerId = `${baseId}-trigger`;
  const menuId = `${baseId}-list`;

  const rootRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const triggerRef = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const popupRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const itemRefs = useRef(/** @type {Array<HTMLButtonElement|null>} */ ([]));

  /** null = closed; otherwise which end of the list receives focus once the popup renders. */
  const [openWith, setOpenWith] = useState(/** @type {'first'|'last'|null} */ (null));
  const [placement, setPlacement] = useState(/** @type {'bottom'|'top'} */ ('bottom'));
  const open = openWith !== null;

  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  itemRefs.current.length = list.length;
  const enabledIndexes = list.reduce((acc, item, index) => {
    if (!item.disabled) acc.push(index);
    return acc;
  }, /** @type {number[]} */ ([]));

  /** @param {number} index */
  const focusItem = (index) => {
    const el = itemRefs.current[index];
    if (el) el.focus();
  };

  /** @param {'first'|'last'} end */
  const focusEnd = (end) => {
    if (enabledIndexes.length === 0) {
      popupRef.current?.focus();
      return;
    }
    focusItem(end === 'last' ? enabledIndexes[enabledIndexes.length - 1] : enabledIndexes[0]);
  };

  /** @param {1|-1} direction */
  const focusStep = (direction) => {
    const count = enabledIndexes.length;
    if (count === 0) return;
    const current = enabledIndexes.indexOf(itemRefs.current.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement)));
    const next =
      current === -1
        ? direction === 1
          ? 0
          : count - 1
        : (current + direction + count) % count;
    focusItem(enabledIndexes[next]);
  };

  /** @param {boolean} returnFocus */
  const close = (returnFocus) => {
    if (returnFocus) triggerRef.current?.focus();
    setOpenWith(null);
  };

  /** @param {number} index */
  const selectAt = (index) => {
    const item = list[index];
    if (!item || item.disabled) return;
    close(true);
    if (typeof item.onSelect === 'function') item.onSelect();
  };

  // Flip above the trigger when the popup does not fit below it (before paint: no flicker).
  useLayoutEffect(() => {
    if (!open) return;
    const popup = popupRef.current;
    const trigger = triggerRef.current;
    if (!popup || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    const needed = popup.offsetHeight + 8;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    setPlacement(spaceBelow < needed && spaceAbove > spaceBelow ? 'top' : 'bottom');
  }, [open]);

  // Focus the first (or last) item once the popup is on screen and placed.
  useEffect(() => {
    if (openWith) focusEnd(openWith);
    // Only when the menu opens; focusEnd reads the current render's items.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openWith]);

  // Close on any pointerdown outside the trigger + popup.
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (/** @type {PointerEvent} */ event) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && root.contains(event.target)) return;
      // Park keyboard focus on the trigger rather than losing it to <body> when the popup
      // unmounts; clicking a focusable element still moves focus there right after.
      const popup = popupRef.current;
      if (popup && popup.contains(document.activeElement)) {
        triggerRef.current?.focus({ preventScroll: true });
      }
      setOpenWith(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  const onKeyDown = (/** @type {import('react').KeyboardEvent} */ event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const onTrigger = event.target === triggerRef.current;

    if (!open) {
      if (onTrigger && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        setOpenWith(event.key === 'ArrowUp' ? 'last' : 'first');
      }
      return;
    }

    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case 'Tab':
        // No preventDefault: from the trigger, the browser moves focus to the next (or, with
        // Shift, the previous) element in the page's tab order.
        close(true);
        break;
      case 'ArrowDown':
        event.preventDefault();
        focusStep(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusStep(-1);
        break;
      case 'Home':
        event.preventDefault();
        focusEnd('first');
        break;
      case 'End':
        event.preventDefault();
        focusEnd('last');
        break;
      case 'Enter':
        // A held Enter key must not auto-repeat into the item that the opening press focused.
        if (event.repeat && !onTrigger) event.preventDefault();
        break;
      default:
        break;
    }
  };

  /** Focus moved to something outside the menu (not just to nowhere): close. */
  const onBlur = (/** @type {import('react').FocusEvent} */ event) => {
    if (!open) return;
    const next = event.relatedTarget;
    // relatedTarget is null when Safari / Firefox on macOS click a button (they do not focus
    // it): closing then would swallow the click on a menu item, so only a real move counts.
    if (next instanceof Node && rootRef.current && !rootRef.current.contains(next)) {
      setOpenWith(null);
    }
  };

  const alignClass = align === 'start' ? 'left-0' : 'right-0';
  const placementClass = placement === 'top' ? 'bottom-full mb-1' : 'top-full mt-1';

  return (
    <div ref={rootRef} className={`relative inline-flex ${className}`} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="btn-icon"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : setOpenWith('first'))}
      >
        {icon ?? <MoreVertical />}
      </button>

      {open ? (
        <div
          ref={popupRef}
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          tabIndex={-1}
          className={`menu-popup animate-fade-in ${alignClass} ${placementClass}`}
        >
          {list.map((item, index) => (
            <button
              key={item.id ?? index}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={item.disabled ? 'true' : undefined}
              className={`menu-item ${item.danger ? 'text-danger' : ''}`}
              onClick={() => selectAt(index)}
            >
              {item.icon ? (
                <span className={`inline-flex shrink-0 ${item.danger ? '' : 'text-muted'}`} aria-hidden="true">
                  {item.icon}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
