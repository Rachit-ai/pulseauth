/**
 * Tailwind configuration for PulseAuth (CONTRACT §5).
 *
 * Colours are CSS custom properties holding space-separated RGB channels (defined in
 * src/index.css), so every token supports Tailwind's alpha modifier (`bg-accent/15`) and flips
 * between the dark and light themes without any JavaScript.
 *
 * Prefer the tokens over the `dark:` variant: they already follow the effective theme. `dark:` is
 * wired to the same rule as the tokens (an explicit Dark choice, or the OS preference when the
 * Appearance setting is System) so it can never disagree with them.
 *
 * Fonts are system stacks only: the app never loads a web font (spec §1.1).
 */

/** @param {string} name custom property name without the leading dashes */
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

/**
 * Design-system classes defined in src/index.css (`@layer components` / `@layer utilities`).
 * Tailwind only emits layered classes it finds in the content files; safelisting them keeps the
 * design system complete even when a class name is composed at runtime.
 */
const DESIGN_SYSTEM_CLASSES = [
  'btn',
  'btn-primary',
  'btn-secondary',
  'btn-ghost',
  'btn-danger',
  'btn-icon',
  'input',
  'label',
  'hint',
  'field-error',
  'card',
  'chip',
  'code-digits',
  'is-blurred',
  'monogram',
  'ring-track',
  'ring-progress',
  'ring-text',
  'kbd',
  'link',
  'section-title',
  'modal-backdrop',
  'modal-panel',
  'toast-region',
  'menu-popup',
  'menu-item',
  'switch-track',
  'switch-thumb',
  'logo-stop-a',
  'logo-stop-b',
  'pt-safe',
  'pb-safe',
  'px-safe',
  'shadow-popover',
];

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  safelist: DESIGN_SYSTEM_CLASSES,
  darkMode: [
    'variant',
    [
      // Appearance = System (no data-theme) or Dark, while the OS asks for dark …
      '@media (prefers-color-scheme: dark) { &:not(:where([data-theme="light"], [data-theme="light"] *)) }',
      // … or Appearance = Dark, whatever the OS says.
      '&:where([data-theme="dark"], [data-theme="dark"] *)',
    ],
  ],
  theme: {
    extend: {
      colors: {
        bg: token('bg'),
        card: token('card'),
        elev: token('elev'),
        line: token('line'),
        fg: token('fg'),
        muted: token('muted'),
        accent: token('accent'),
        accent2: token('accent2'),
        warn: token('warn'),
        danger: token('danger'),
        'on-accent': token('on-accent'),
        'on-danger': token('on-danger'),
      },
      // Preflight gives every element this border colour, so a bare `border` / `divide-y`
      // follows the theme's 1 px line instead of Tailwind's light-grey default.
      borderColor: {
        DEFAULT: 'rgb(var(--line))',
      },
      fontFamily: {
        sans: [
          'system-ui',
          '-apple-system',
          '"Segoe UI"',
          'Roboto',
          '"Helvetica Neue"',
          'Arial',
          '"Noto Sans"',
          'sans-serif',
          '"Apple Color Emoji"',
          '"Segoe UI Emoji"',
          '"Segoe UI Symbol"',
          '"Noto Color Emoji"',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      // `transition` / `transition-colors` / … pick these up as their defaults.
      transitionDuration: {
        DEFAULT: '150ms',
      },
      transitionTimingFunction: {
        DEFAULT: 'ease-out',
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        // Mobile bottom sheet (< 640 px) slides up from the screen edge.
        'sheet-in': {
          from: { transform: 'translateY(100%)' },
          to: { transform: 'translateY(0)' },
        },
        // Centred dialog (>= 640 px): a short fade with a hint of lift.
        'dialog-in': {
          from: { opacity: '0', transform: 'translateY(6px) scale(0.98)' },
          to: { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'toast-in': {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      // All entrance animations are switched off under prefers-reduced-motion (src/index.css).
      animation: {
        'fade-in': 'fade-in 150ms ease-out',
        'sheet-in': 'sheet-in 200ms cubic-bezier(0.16, 1, 0.3, 1)',
        'dialog-in': 'dialog-in 150ms ease-out',
        'toast-in': 'toast-in 150ms ease-out',
      },
    },
  },
  plugins: [],
};
