import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/**
 * Production Content-Security-Policy (spec §1.2). It is injected only into the production
 * build: the dev server needs an inline React-refresh preamble and an HMR WebSocket.
 * `connect-src 'none'` is what turns "zero network" from a promise into a browser-enforced rule.
 */
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

/** Replaces the `<!-- CSP -->` placeholder in index.html with the CSP <meta> (build only). */
function cspMeta() {
  return {
    name: 'pulseauth-csp-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (!html.includes('<!-- CSP -->')) {
          throw new Error('index.html must contain the <!-- CSP --> placeholder');
        }
        return html.replace(
          '<!-- CSP -->',
          `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
        );
      },
    },
  };
}

/**
 * React's minified errors embed an error-decoder URL in their message text. It is never
 * fetched, but keeping dist/ free of external hosts makes the zero-network claim easy to audit
 * with a simple grep. (XML namespace URIs such as http://www.w3.org/2000/svg are identifiers,
 * not requests, and stay.)
 */
function stripExternalUrls() {
  const needle = 'https://reactjs.org/docs/error-decoder.html?invariant=';
  return {
    name: 'pulseauth-strip-external-urls',
    apply: 'build',
    renderChunk(code) {
      if (!code.includes(needle)) return null;
      return { code: code.split(needle).join('react-error-decoder#'), map: null };
    },
  };
}

export default defineConfig(({ command }) => ({
  base: './',
  plugins: [react(), cspMeta(), stripExternalUrls()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  // Strip console.* / debugger from production bundles (spec §1.2). Vite reuses these esbuild
  // options when it minifies every output chunk.
  esbuild: command === 'build' ? { drop: ['console', 'debugger'], legalComments: 'none' } : {},
  build: {
    target: 'es2020',
    sourcemap: false,
    // The polyfill would fetch() modules in old browsers; connect-src 'none' forbids that.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  test: {
    include: ['tests/**/*.test.js'],
    environment: 'node',
  },
}));
