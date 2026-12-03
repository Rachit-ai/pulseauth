import { createContext, useContext } from 'react';

/**
 * App-wide state for the unlocked and demo screens (CONTRACT §6). The provider is mounted by
 * App.jsx only while mode is 'unlocked' or 'demo'; screens shown before unlock (welcome, create,
 * locked, damaged) have no context.
 *
 * The derived vault key never lives here (spec §4.2): it stays module-private in lib/vault.js.
 *
 * @typedef {Object} AppActions
 * @property {(accounts: object[]) => Promise<boolean>} addAccounts
 * @property {(id: string, patch: object) => Promise<boolean>} updateAccount
 * @property {(id: string, draft: object) => Promise<boolean>} replaceAccount
 * @property {(id: string) => Promise<boolean>} deleteAccount
 * @property {(id: string) => Promise<boolean>} togglePin
 * @property {(id: string) => Promise<boolean>} incrementCounter
 * @property {() => Promise<boolean>} exportBackup
 * @property {(payload: object) => void} replaceVault
 * @property {(reason?: 'manual'|'idle'|'other-tab'|'update') => void} lock
 * @property {(type: 'add'|'edit'|'delete'|'transfer'|'settings'|'about'|'help', props?: object) => void} openModal
 * @property {() => void} closeModal
 * @property {() => void} startCreateVault
 *
 * @typedef {Object} AppContextValue
 * @property {'unlocked'|'demo'} mode
 * @property {object[]} accounts latest accounts, unsorted
 * @property {{ createdAt: number, lastBackupAt: number|null, updatedAt: number }} meta
 * @property {{ theme: 'system'|'light'|'dark', autoLockMinutes: 0|1|5|15, privacyBlur: boolean, shortcutsEnabled: boolean }} prefs
 * @property {(patch: object) => void} updatePrefs
 * @property {boolean} blurred
 * @property {(next: boolean) => void} setBlurred
 * @property {(message: string, options?: { tone?: 'info'|'success'|'error', duration?: number }) => number} toast
 * @property {(updater: (accounts: object[]) => object[], metaPatch?: object) => Promise<boolean>} commit
 * @property {() => { schema: 1, accounts: object[], meta: object }} getPayload
 * @property {AppActions} actions
 */

/** @type {import('react').Context<AppContextValue|null>} */
export const AppContext = createContext(/** @type {AppContextValue|null} */ (null));

/**
 * @returns {AppContextValue}
 * @throws {Error} when called outside the provider (pre-unlock screens)
 */
export function useApp() {
  const value = useContext(AppContext);
  if (value === null || value === undefined) {
    throw new Error('useApp must be used inside AppContext');
  }
  return value;
}
