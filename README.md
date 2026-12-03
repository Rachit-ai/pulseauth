# PulseAuth

A two-step verification code generator (TOTP / HOTP) that runs entirely in your browser.
Accounts are encrypted on the device with a key derived from a master passphrase. There is no
server, no account and no analytics. After the page loads, the app makes no network requests.
Its only fetches are the browser's own update checks for `sw.js`, which carry no user data.

- RFC 6238 TOTP and RFC 4226 HOTP with SHA-1, SHA-256 and SHA-512, and 6, 7 or 8 digits: the
  same standards Google Authenticator, Microsoft Authenticator and Authy use.
- Add accounts by camera scan, by uploading or pasting a screenshot of the QR code, by typing the
  setup key, or by pasting an `otpauth://` link. Google Authenticator exports
  (`otpauth-migration://`) are supported, including exports spread over several QR codes.
- AES-256-GCM vault with a PBKDF2-HMAC-SHA-256 key (600,000 iterations). Auto-lock, a privacy
  blur, encrypted backups and restore, a passphrase change, and an in-app RFC self-test.
- Move every account to your phone or another computer by scanning a few QR codes from the
  screen. Nothing goes over the network, and Google Authenticator can scan the same codes.
- An installable PWA that works offline, in light and dark themes, designed for WCAG 2.2 AA.

Built with Vite 6, React 18 and Tailwind CSS 3. The code is plain JavaScript with JSDoc. Crypto
uses only the browser's WebCrypto API.

## Run it

Requires Node.js 20 or later.

```bash
npm ci            # install the exact versions from package-lock.json
npm run dev       # dev server on http://localhost:5173 (no CSP, no service worker)
npm test          # Vitest: 412 tests (RFC vectors, Base32, otpauth, export, vault, shell logic)
npm run build     # production build into dist/ (vite build + scripts/postbuild.js)
npm run preview   # serve dist/ on http://localhost:4173
```

`npm run build` also runs `scripts/postbuild.js`, which:

- writes the precache list and a content hash into `dist/sw.js`;
- audits `dist/` and fails the build if it finds an external URL, a missing CSP or a CSP that
  drifted from `vite.config.js`.

WebCrypto only works in a secure context. Open the app over HTTPS or on `localhost`. Anywhere else
it shows an explanation and does nothing.

## Deploy to any static host

`dist/` is a plain static site with relative URLs (`base: './'`), so it works at a domain root or
under a sub-path (for example `https://example.com/tools/pulseauth/`) without changes.

1. Run `npm run build`.
2. Upload the contents of `dist/` and serve them over HTTPS.
3. Optional headers:
   - Netlify and Cloudflare Pages read `public/_headers` (copied into `dist/`). It adds
     `nosniff`, `no-referrer`, a camera-only Permissions-Policy and the CSP with
     `frame-ancestors 'none'`.
   - On other hosts, set the same headers in their own configuration.
   - For a sub-path deployment, prefix the two HTML paths in `_headers`.
4. Don't send a CSP header with `sw.js`. The comments in `_headers` explain why.

The zero-network guarantee does not depend on the host. `index.html` carries the full CSP in a
`<meta>` tag, including `connect-src 'none'`. Only `frame-ancestors` (anti-clickjacking) needs a
real HTTP header, because browsers ignore it in a meta tag.

### Embarko

This project is deployed at https://pulseauth.embarko.app. Embarko builds it from source
(`npm run build`) and serves `dist/`. `embarko.json` holds the app id, so later deploys update the
same app. Checked on 3 December 2026:

- **CSP.** Embarko adds its own, looser CSP header to every response. Browsers enforce both
  policies, so the app's `<meta>` CSP (`connect-src 'none'`) still blocks all network access.
- **Framing.** Embarko serves `_headers` as a plain file instead of applying it. It sends no
  `frame-ancestors` and no `X-Frame-Options`, so other sites can frame the app. Current browsers
  give a framed copy its own empty storage, so it can't reach your vault.
- **Badge script.** Embarko injects an inline script for a "Hosted on Embarko" badge. The app's
  `script-src 'self'` blocks it, so no badge appears and the console shows one refused inline
  script.

## Security model

**What it protects against**

- Someone reading the browser's storage, a disk image or a stolen backup file. Everything is
  AES-256-GCM encrypted. The key comes from your passphrase through PBKDF2-SHA-256 with 600,000
  iterations and a random 16-byte salt, and every save uses a fresh 12-byte IV.
- Accidental leaks:
  - no network access at all (`connect-src 'none'`);
  - no third-party code at run time;
  - secrets never go into URLs, logs, `data-*` attributes or other storage areas.
- Shoulder surfing: privacy blur, auto-lock after 1, 5 or 15 minutes (or never), and a masked key
  field.
- Guessing through the UI: escalating delays after wrong passphrases (1 s, 2 s, 4 s … 30 s). The
  real protection is the PBKDF2 cost.

**What it cannot protect against**

- Malware, a malicious browser extension or anyone with access to the unlocked device. While the
  vault is unlocked, codes and secrets are in the page's memory.
- A weak or reused passphrase. The strength meter refuses obviously weak ones, but it can't judge
  how secret yours is.
- A forgotten passphrase. There is no recovery and no reset.
- Losing the browser's storage (clearing site data, a private window, a new device). Keep
  encrypted backups.
- Memory wiping is best-effort. Locking drops the key and every decrypted string from the app, but
  JavaScript can't zero memory on demand.

The derived key is a non-extractable `CryptoKey` held in a module-private variable in
`src/lib/vault.js`. It never enters React state and is never stored. Neither is the passphrase.

## Verify zero network yourself

1. Open DevTools → **Network**, tick "Preserve log", and reload. You should see only the app's own
   files: `index.html`, one JS and one CSS file, the manifest, the icons, `sw.js` and
   `theme-init.js`.
2. Use the app: scan, add, copy, back up. The only new requests are two lazily loaded chunks of
   the app itself (`jsQR-*.js` for scanning, `qrcode-*.js` for the transfer QR).
3. Look at the page source. The first `<meta>` in `<head>` is the Content-Security-Policy with
   `default-src 'none'` and `connect-src 'none'`, so the browser itself blocks any request to
   anywhere. On Embarko the console also shows one refused inline script. That is the host's
   badge, blocked by this same policy.
4. Search `dist/` for `http`. The only matches are XML namespace identifiers inside React, which
   are never fetched. `npm run build` fails if anything else appears.

## Storage and backups

`localStorage` holds exactly two keys:

| Key | Contents |
|---|---|
| `pulseauth:vault` | `{ app, version, kdf: { name, hash, iterations }, salt, iv, ciphertext }`. Issuers, names and secrets exist only inside the ciphertext. |
| `pulseauth:prefs` | `{ theme, autoLockMinutes, privacyBlur, shortcutsEnabled }` |

- **Backups.** Settings → Backup → Download encrypted backup saves the encrypted envelope plus `exportedAt`
  as `pulseauth-backup-YYYY-MM-DD-HHmm.json`. It is still protected by your passphrase. A banner
  reminds you when you have never backed up, when accounts changed since the last backup, or when
  the last backup is more than 14 days old.
- **Restore.** Use "Restore from backup" on the welcome, unlock or damaged screens, or Settings →
  Backup → Import while unlocked (merge or replace).
  - The file is validated before any passphrase is asked for.
  - Replacing an existing vault needs a typed `REPLACE` confirmation and first downloads a safety
    backup of the current vault.
- **Moving to another device.** Each browser keeps its own vault; nothing syncs. To copy your
  accounts, open Settings → Backup → Move accounts to another device and enter your passphrase.
  - The app shows the accounts as one or more QR codes, with up to 4 accounts per code.
  - On the other device, open PulseAuth, unlock or create a vault, and choose Add account → Scan QR.
    Tap Scan next code there and Next code here until every code is scanned, then Import.
  - The codes use Google Authenticator's `otpauth-migration://` export format, so Google
    Authenticator can import them too.
  - That format has no period field and only 6 or 8 digits. Accounts with 7 digits or a period
    other than 30 s are listed instead; move those with Show Transfer QR in the account's menu.
  - The codes hide after 60 s, the same safeguard as Show Transfer QR. Showing them again needs the
    passphrase.
- **Demo mode** keeps everything in memory and writes nothing.
- **Multiple tabs.** If another tab changes the vault, an unlocked tab locks itself instead of
  overwriting newer data.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `L` | Lock the vault |
| `B` | Hide or show all codes |
| `/` | Search accounts |
| `N` | Add an account |
| `?` | Show the shortcut list |
| `Esc` | Clear the search, or close the open dialog |

- Single-key shortcuts don't fire while you type in a field or while a dialog is open.
- They can be switched off in Settings → Security (WCAG 2.1.4).

## Tests

`npm test` runs 412 Vitest tests in Node:

| File | Tests | Covers |
|---|---|---|
| `tests/totp.test.js` | 147 | Every RFC 4226 and RFC 6238 vector (SHA-1/256/512), counter encoding, timing helpers, the self-test |
| `tests/base32.test.js` | 70 | RFC 4648 Base32, lenient input, exact error positions |
| `tests/otpauth.test.js` | 134 | `otpauth://` parsing and building, Google Authenticator migration protobuf decoding |
| `tests/export.test.js` | 8 | Move-accounts export codes: round trip through the importer, splitting over several codes, skipped accounts, Base64 format |
| `tests/vault.test.js` | 41 | Envelope format, wrong passphrase, tampering, iteration upgrade, passphrase change, backup round-trip, hostile backup files, multi-tab conflicts |
| `tests/shell.test.js` | 12 | Auto-lock timing, shortcut mapping, backup-reminder rules, unlock cooldown |

The app also has a built-in self-test (Settings → Self-test) that runs the 28 RFC vectors in your
browser.

## Project structure

```
index.html                 entry HTML; <!-- CSP --> placeholder replaced at build time
vite.config.js             CSP meta injection, console stripping, Vitest config
public/
  sw.js                    hand-written service worker (precache list injected by postbuild)
  manifest.json, icons/    PWA manifest and icons
  theme-init.js            sets the theme before first paint (no inline script needed)
  _headers                 security headers for Netlify / Cloudflare Pages
scripts/postbuild.js       precache list, build hash, dist/ audit
src/
  main.jsx, App.jsx        entry point; screens, vault lifecycle, AppContext
  lib/                     framework-free logic
    totp.js, codes.js        HOTP/TOTP via WebCrypto; per-account key cache
    base32.js, otpauth.js    RFC 4648 Base32; otpauth:// parsing; otpauth-migration:// import and export
    vault.js, strength.js    encrypted vault, backups; passphrase strength
    accounts.js              account model, validation, duplicates, sorting, demo data
    qr.js                    QR decode (jsQR) and render (qrcode-generator), lazily loaded
    ticker.js, idle.js       one shared clock for all countdowns; auto-lock
    shortcuts.js, prefs.js   keyboard shortcuts; preferences
    clipboard.js, download.js, format.js, sw-register.js
  components/
    screens/                 welcome, create vault, unlock, damaged, unsupported
    add/                     Add account: scan, upload, review form, live preview, GA import
    settings/                Settings sections (appearance, security, backup, clock, self-test)
    MoveAccountsModal        Move accounts to another device (export QR codes)
    AccountGrid, AccountCard, CountdownRing, Header, Banners, Modal, Toast, Menu, …
tests/                     Vitest suites
```

## Third-party software

| Package | Licence | Used for |
|---|---|---|
| React, React DOM 18.3.1 | MIT | UI |
| jsQR 1.4.0 | Apache-2.0 | Reading QR codes from the camera and from images |
| qrcode-generator 2.0.4 | MIT | Drawing the Transfer QR code |

Build tools (Vite, Tailwind CSS, PostCSS, Vitest, @vitejs/plugin-react) are MIT-licensed and are
not shipped. No fonts, images or scripts are loaded from anywhere else.

## Verification status (spec acceptance checklist)

Verified during development, in the production build served by `vite preview` in Chromium:

1. **RFC vectors.** All pass in Vitest and in the in-app self-test (28/28). `JBSWY3DPEHPK3PXP`
   produced the same codes as the built-in demo account. It was not compared against a phone
   authenticator.
2. **Network.** After load, the only requests were the app's own JS, CSS and lazy chunks. The CSP
   meta is present in `dist/index.html`, and the postbuild audit found no external host.
3. **Storage.** `localStorage` held only `pulseauth:vault` (envelope fields only) and
   `pulseauth:prefs`. Searching it for the issuer, account name, secret and passphrase found
   nothing.
4. **Locking.**
   - A reload shows the lock screen.
   - A wrong passphrase gives the generic error and clears the field.
   - The `L` shortcut locks.
   - The auto-lock timing is unit-tested but was not timed live.
5. **Timing.** The ring and seconds update from the shared clock. The next code appears at 5 s or
   less, and the ring turns amber and then red. Copy to clipboard was not exercised in automation.
6. **Camera.** The track and StrictMode clean-up is implemented, but the camera was not started
   in automation (no camera in the test browser).
7. **Backup round-trip** (export → parse → import) and hostile backup files are covered by unit
   tests. The UI flow was not clicked through.
8. **Transfer QR.** A Transfer QR pasted into the Add dialog recreated the same issuer, name and
   key, confirmed by duplicate detection matching the same secret.
9. **Offline and updates.** The service worker served the cached build after a rebuild, showed
   "Update ready", and the reload switched to the new build. Lighthouse and the install prompt
   were not run.
10. **Keyboard.** Shortcuts (`N`, `L`, `Esc`), the arrow keys in the Add tabs, Enter to submit
    and the focus moves between screens were checked. This was not a full keyboard-only pass in
    both themes.

## Assumptions and Deviations

**Assumptions**

- Target browsers: current Chrome, Edge, Firefox and Safari (iOS 15.4+), all of which provide
  WebCrypto, `crypto.randomUUID` and ES2020.
- `localStorage` is the only persistence. Clearing site data deletes the vault, and the backup
  reminders exist for that reason.
- The app is served from its own origin over HTTPS. Another app on the same origin could read its
  `localStorage`, though only the encrypted envelope.

**Deviations from the specification**

*Hosting and CSP*

1. Hosts that replace security headers can drop `frame-ancestors 'none'`. Embarko does: its own
   CSP header has no `frame-ancestors` and it sends no `X-Frame-Options`, so the copy hosted there
   can be framed. The zero-network CSP still applies through the `<meta>` tag.
2. The CSP header in `_headers` is attached to the HTML documents only, not `/*`. As a
   service-worker policy, `connect-src 'none'` would block offline installation.

*Layout and accessibility*

3. The header search moves to its own row below 768 px, not 640 px. The full "100% Local •
   Zero-Knowledge Vault" badge text shows from 1280 px; narrower screens show "100% Local" and the
   accessible name keeps the full text. The Help button is hidden below 640 px (`?` still works).
   All of this keeps the header from overflowing.
4. Toggle buttons (privacy blur, passphrase and secret visibility) keep a constant accessible name
   with `aria-pressed` ("Hide codes, pressed"). Swapping the name to "Show codes" as well would
   announce the opposite state.
5. The secret-key field is masked with CSS `-webkit-text-security` rather than
   `type="password"`, so password managers never offer to save a TOTP secret. Browsers without
   that CSS feature show the key unmasked and offer no toggle.
6. Success toasts ignore pointer events, so they never block a click. `.input` uses a stronger
   border colour so empty fields meet 3:1 contrast.
7. Transfer QR:
   - "Keep showing" restarts the 60-second timer, with one screen-reader warning 20 s before it
     hides (WCAG 2.2.1).
   - The QR shrinks to fit narrow phones, never below 240 px.
   - The masked key always shows 4 × 4 dots, so its length isn't revealed.
8. Settings:
   - The sections are a vertical sidebar from 640 px and a scrolling strip below that.
   - In demo mode, Security hides auto-lock and passphrase change, since both need a vault.
   - Backup adds hints such as "Accounts changed since then".
   - About stacks its two lists in one column.
   - "Verify zero network" mentions the browser's own `sw.js` update checks.
9. The Add dialog does not autofocus the manual-entry form, so the arrow keys keep working in the
   tab list. Reaching the review step from a scan or upload puts focus at the top of the form.

*Behaviour*

10. The backup reminder is hidden while the vault has no accounts.
11. "Download backup" records `lastBackupAt` only after the download has started. The spec's
    order was record, then download, so a failed download could have hidden the reminder.
12. Demo mode keeps preference changes in memory only ("Nothing is saved") and restores the saved
    preferences on exit. Creating a vault from the demo keeps them and saves them.
13. Creating a vault from the demo keeps each carried-over account's pinned state.
14. After a wrong passphrase, the countdown ("Try again in N s") is on the button. The error text
    stays the same, so it isn't re-announced every second.
15. Extra notices:
    - "A vault was created in another tab" (on the create and welcome screens).
    - "The vault was erased in another tab".
    - "PulseAuth was updated in another tab — reload", shown when another tab applies an update.
16. The erase confirmation offers "Download an encrypted copy first". Backup export also works
    on damaged vaults.
17. An error boundary locks the vault and shows a Reload card if rendering ever fails, so the
    page is never blank.
18. Pasting an image while reviewing a draft is ignored, so the draft isn't lost. Image paste is
    handled on the other steps.
19. Restoring a backup from the welcome screen uses `createVault(..., { overwrite: false })`. If a
    vault appeared meanwhile, the flow falls back to the REPLACE confirmation.

*Libraries and build*

20. `downloadText` revokes its object URL after 40 s, not immediately, because iOS Safari needs
    the URL alive while it shows its download sheet.
21. Vault:
    - Unlock treats a version that is ≤ 0 or not a number as damaged.
    - A passphrase change derives at the higher of the default and the stored iteration count.
    - `meta.updatedAt`, used by the backup reminder, lives inside the encrypted payload.
22. Google Authenticator export entries that PulseAuth can't use are listed with a reason rather
    than failing the whole import. These are MD5, unknown types and HOTP counters above 2^53 − 1.
23. Labels:
    - Over-long issuer or account labels are truncated at 256 characters without splitting
      surrogate pairs, with a warning.
    - Invisible characters in Base32 errors are shown as `U+XXXX`.
24. If `createImageBitmap` fails, image decoding falls back to an `<img>` element.
25. Service worker:
    - It serves the app shell offline for `./` and `./index.html` only.
    - The build hash includes the `sw.js` template, so changing the worker forces an update.
    - Applying an update has no timer fallback, so the page never reloads behind the user's back.
26. There are a few helper modules beyond the spec's file list: `idle.js`, `shortcuts.js`,
    `ErrorBoundary.jsx`, `screens/ScreenLayout.jsx`, `screens/EraseVaultPanel.jsx` and
    `settings/*Section.jsx`. The PWA icons were generated once by a script that is not shipped.

*Added after the first release*

27. **Move accounts to another device** goes beyond the spec, which only asked for a per-account
    Transfer QR.
    - It lives in Settings → Backup. The empty vault screen points to it.
    - The export dialog was renamed from "Import from Google Authenticator" to "Import accounts",
      because PulseAuth's own codes now arrive there too.
    - After **Scan next code**, the camera starts without another tap.
