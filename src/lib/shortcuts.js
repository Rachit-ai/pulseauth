import { useEffect, useRef } from 'react';

/**
 * Keyboard shortcuts for the main screen (spec §6).
 *
 * L lock · B blur/unblur codes · / focus search · N add account · ? help · Esc clear search.
 *
 * The listener sits on window in the bubble phase, so dialogs, menus and fields that handle a key
 * themselves (and call preventDefault) always win. Shortcuts are ignored while typing (input,
 * textarea, select, contenteditable), during IME composition, with Ctrl/Cmd/Alt held, inside an
 * open menu and whenever a modal dialog is open. Single-character shortcuts can be switched off
 * in Settings (WCAG 2.1.4 Character Key Shortcuts); Escape is not a character key and stays on.
 */

/** @typedef {'lock'|'blur'|'search'|'add'|'help'|'escape'} ShortcutAction */

/**
 * @param {EventTarget|null} target
 * @returns {boolean} true when the key press belongs to a text field or other editable control
 */
export function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const el = /** @type {HTMLElement} */ (target);
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Maps a keydown event to a shortcut, ignoring modifier combinations.
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean }} event
 * @returns {ShortcutAction|null}
 */
export function shortcutForEvent(event) {
  if (!event || typeof event.key !== 'string') return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const { key } = event;
  if (key === 'Escape' || key === 'Esc') return 'escape';
  if (key === '?') return 'help';
  if (key === '/') return 'search';
  if (key.length !== 1) return null;
  switch (key.toLowerCase()) {
    case 'l':
      return 'lock';
    case 'b':
      return 'blur';
    case 'n':
      return 'add';
    default:
      return null;
  }
}

/** @returns {boolean} */
function modalIsOpen() {
  return typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]') !== null;
}

/**
 * @param {Partial<Record<ShortcutAction, (event: KeyboardEvent) => void>>} handlers
 * @param {{ enabled?: boolean, characterKeys?: boolean }} [options]
 *   enabled: listen at all (the app enables it on the unlocked and demo screens);
 *   characterKeys: the user's "keyboard shortcuts" preference (Escape works regardless).
 */
export function useShortcuts(handlers, { enabled = true, characterKeys = true } = {}) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;

    /** @param {KeyboardEvent} event */
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const action = shortcutForEvent(event);
      if (!action) return;
      if (action !== 'escape' && (!characterKeys || event.repeat)) return;
      if (isEditableTarget(event.target)) return;
      const target = /** @type {Element|null} */ (event.target instanceof Element ? event.target : null);
      if (target && target.closest('[role="menu"]')) return;
      if (modalIsOpen()) return;

      const handler = handlersRef.current[action];
      if (typeof handler !== 'function') return;
      handler(event);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, characterKeys]);
}
