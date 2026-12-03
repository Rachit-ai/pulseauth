/**
 * PostCSS pipeline used by Vite: Tailwind only (compiled at build time, never a CDN script).
 * Autoprefixer is deliberately not a dependency (spec §2); the few prefixes that still matter
 * (-webkit-user-select, -webkit-tap-highlight-color) are written by hand in src/index.css.
 */
export default {
  plugins: {
    tailwindcss: {},
  },
};
