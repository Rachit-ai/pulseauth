/**
 * Small SVG busy indicator. Decorative unless `label` is given, which is rendered as visually
 * hidden text (e.g. inside a button next to "Deriving key…", or standalone in a live region).
 * Keeps turning slowly under prefers-reduced-motion (see .spinner in index.css).
 *
 * @param {{ className?: string, label?: string }} props
 */
export default function Spinner({ className = 'h-4 w-4', label }) {
  return (
    <span className="inline-flex shrink-0 items-center">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        focusable="false"
        className={`spinner animate-spin ${className}`}
      >
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}
