import { useEffect, useId, useMemo, useRef, useState } from 'react';
import AccountCard from './AccountCard.jsx';
import EmptyState from './EmptyState.jsx';
import { Search } from './Icons.jsx';
import { matchesQuery, sortAccounts } from '../lib/accounts.js';

/**
 * The authenticator grid (spec §6 "Grid" / "Organization", CONTRACT §7).
 *
 * - Filters with matchesQuery (case- and diacritic-insensitive, issuer or account name) and sorts
 *   with sortAccounts (pinned first, then issuer A–Z, then name A–Z), memoized on
 *   [accounts, query]. Cards are React.memo'd and keyed by account id, so a change to one account
 *   re-renders only that card's props.
 * - 1 column on mobile → 2 from 768 px → 3 from 1280 px. The list and its items carry no overflow
 *   clipping, transform, filter or z-index: each card's account menu pops out over its
 *   neighbours.
 * - No accounts at all → <EmptyState />. A query that matches nothing → "No accounts match …"
 *   with a hint that Esc clears the search.
 * - A visually hidden polite live region announces the number of results, only when the query
 *   changes (debounced, so fast typing announces once) and never on first render.
 *
 * Fixed ids (one grid per page): the list is `pa-account-list` and the no-match panel
 * `pa-no-match`; EditAccountModal and DeleteAccountDialog use them to keep keyboard focus on
 * screen after a card moves or disappears.
 */

const LIST_ID = 'pa-account-list';
const NO_MATCH_ID = 'pa-no-match';
const ANNOUNCE_DELAY_MS = 400;
/** Stable fallback, so the memo below does not recompute when accounts is missing. */
const NO_ACCOUNTS = Object.freeze([]);

/**
 * @param {string} query trimmed query ('' = search cleared)
 * @param {number} visible
 * @param {number} total
 */
function resultMessage(query, visible, total) {
  if (!query) return total === 1 ? 'Showing 1 account' : `Showing all ${total} accounts`;
  if (visible === 0) return 'No accounts found';
  return visible === 1 ? '1 account found' : `${visible} accounts found`;
}

/** @param {{ query: string }} props */
function NoMatches({ query }) {
  return (
    <div id={NO_MATCH_ID} tabIndex={-1} className="card flex flex-col items-center px-6 py-12 text-center">
      <Search className="h-6 w-6 text-muted" />
      <p className="mt-3 w-full break-words font-medium text-fg">No accounts match “{query}”</p>
      <p className="mt-1.5 text-sm text-muted">
        Check the spelling, or press <kbd className="kbd">Esc</kbd> in the search field to clear the search.
      </p>
    </div>
  );
}

/**
 * @param {{ accounts: import('../lib/accounts.js').Account[], query?: string }} props
 *   accounts: the latest account list, unsorted; query: the raw search text
 */
export default function AccountGrid({ accounts, query = '' }) {
  const all = Array.isArray(accounts) ? accounts : NO_ACCOUNTS;
  const trimmed = typeof query === 'string' ? query.trim() : '';
  const headingId = `accounts-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const visible = useMemo(
    () => sortAccounts(trimmed ? all.filter((account) => matchesQuery(account, trimmed)) : all),
    [all, trimmed],
  );

  const [announcement, setAnnouncement] = useState('');
  const countsRef = useRef({ visible: visible.length, total: all.length });
  const announcedQueryRef = useRef(trimmed);

  useEffect(() => {
    countsRef.current = { visible: visible.length, total: all.length };
  });

  useEffect(() => {
    // Only a changed query is announced: not the first render, not an account being edited.
    if (announcedQueryRef.current === trimmed) return undefined;
    announcedQueryRef.current = trimmed;
    const timer = setTimeout(() => {
      const counts = countsRef.current;
      setAnnouncement(resultMessage(trimmed, counts.visible, counts.total));
    }, ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [trimmed]);

  return (
    <div>
      {/* Always the first child, so it stays the same live-region node in every state. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {all.length === 0 ? (
        <EmptyState />
      ) : (
        <section aria-labelledby={headingId}>
          <h2 id={headingId} className="sr-only">
            Accounts
          </h2>
          {visible.length === 0 ? (
            <NoMatches query={trimmed} />
          ) : (
            <ul id={LIST_ID} role="list" className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
              {visible.map((account) => (
                <li key={account.id} className="min-w-0 scroll-mb-4 scroll-mt-24">
                  <AccountCard account={account} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
