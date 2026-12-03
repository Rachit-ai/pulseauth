import { useId } from 'react';

/**
 * PulseAuth icon set: hand-drawn 24 × 24 stroke icons built from simple geometry (lines, arcs,
 * rounded rectangles). Decorative by default (aria-hidden); icon-only buttons must carry their
 * own aria-label. Extra props (style, aria-*, …) are spread onto the <svg> after the defaults.
 *
 * Note: `Image` and `Link` shadow globals inside importing modules; alias them when needed
 * (`import { Image as ImageIcon } from './Icons.jsx'`).
 *
 * @typedef {{ className?: string } & Record<string, unknown>} IconProps
 */

/**
 * @param {IconProps & { children?: import('react').ReactNode }} props
 */
function Svg({ className = 'h-5 w-5', children, ...rest }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      {children}
    </svg>
  );
}

/**
 * The PulseAuth mark: a countdown ring (three quarters remaining) over a faint full track, with a
 * pulse line through the centre. Gradient stops follow the theme's emerald → cyan pair via CSS
 * classes; the hex values are a fallback. The gradient id is unique per instance (useId) so
 * several logos on one page never collide.
 * @param {IconProps} props
 */
export function Logo({ className = 'h-5 w-5', ...rest }) {
  const gradientId = `pa-logo-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const paint = `url(#${gradientId})`;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      <defs>
        <linearGradient id={gradientId} x1="3" y1="21" x2="21" y2="3" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#10B981" className="logo-stop-a" />
          <stop offset="1" stopColor="#22D3EE" className="logo-stop-b" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2" />
      <path d="M12 3a9 9 0 1 1-9 9" stroke={paint} strokeWidth="2" />
      <path d="M6.5 12h2.75l1.5-3 2.5 6 1.5-3h2.75" stroke={paint} strokeWidth="1.75" />
    </svg>
  );
}

/** @param {IconProps} props */
export function Lock(props) {
  return (
    <Svg {...props}>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
      <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3M12 14.5v2" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Unlock(props) {
  return (
    <Svg {...props}>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
      <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 6.8-1.2M12 14.5v2" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Plus(props) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Search(props) {
  return (
    <Svg {...props}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Settings(props) {
  return (
    <Svg {...props}>
      <path d="M18.66 13.11L20.96 14.32A9.25 9.25 0 0 1 19.97 16.69L17.5 15.92A6.75 6.75 0 0 1 15.92 17.5L16.69 19.97A9.25 9.25 0 0 1 14.32 20.96L13.11 18.66A6.75 6.75 0 0 1 10.89 18.66L9.68 20.96A9.25 9.25 0 0 1 7.31 19.97L8.08 17.5A6.75 6.75 0 0 1 6.5 15.92L4.03 16.69A9.25 9.25 0 0 1 3.04 14.32L5.34 13.11A6.75 6.75 0 0 1 5.34 10.89L3.04 9.68A9.25 9.25 0 0 1 4.03 7.31L6.5 8.08A6.75 6.75 0 0 1 8.08 6.5L7.31 4.03A9.25 9.25 0 0 1 9.68 3.04L10.89 5.34A6.75 6.75 0 0 1 13.11 5.34L14.32 3.04A9.25 9.25 0 0 1 16.69 4.03L15.92 6.5A6.75 6.75 0 0 1 17.5 8.08L19.97 7.31A9.25 9.25 0 0 1 20.96 9.68L18.66 10.89A6.75 6.75 0 0 1 18.66 13.11Z" />
      <circle cx="12" cy="12" r="2.75" />
    </Svg>
  );
}

const EYE_OUTLINE =
  'M2.75 12C4.9 7.9 8.2 5.75 12 5.75s7.1 2.15 9.25 6.25c-2.15 4.1-5.45 6.25-9.25 6.25S4.9 16.1 2.75 12Z';

/** @param {IconProps} props */
export function Eye(props) {
  return (
    <Svg {...props}>
      <path d={EYE_OUTLINE} />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function EyeOff(props) {
  return (
    <Svg {...props}>
      <path d={EYE_OUTLINE} />
      <circle cx="12" cy="12" r="3" />
      <path d="M4 4l16 16" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Copy(props) {
  return (
    <Svg {...props}>
      <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
      <path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Check(props) {
  return (
    <Svg {...props}>
      <path d="M5 12.5l4.25 4.25L19 7" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Close(props) {
  return (
    <Svg {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Pin(props) {
  return (
    <Svg {...props}>
      <path d="M9 3.75h6M10 3.75v5.5L7 13.5h10l-3-4.25v-5.5M12 13.5v6.75" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function MoreVertical(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="5.5" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18.5" r="1.25" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Edit(props) {
  return (
    <Svg {...props}>
      <path d="M4.5 19.5h3.75L19 8.75a2.65 2.65 0 0 0-3.75-3.75L4.5 15.75Z" />
      <path d="M13.75 6.5l3.75 3.75" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Trash(props) {
  return (
    <Svg {...props}>
      <path d="M4.5 7h15M9.5 7V4.75h5V7" />
      <path d="M6.5 7l.9 12.1a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7" />
      <path d="M10.25 11v5.5M13.75 11v5.5" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function QrCode(props) {
  return (
    <Svg {...props}>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M7 7h.01M17 7h.01M7 17h.01M14 14h2.5v2.5H14ZM20 14v.01M17.5 20H20v-3M14 20v.01" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Camera(props) {
  return (
    <Svg {...props}>
      <path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.25l1.5-2.25h5.5L16.25 7h2.25A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5Z" />
      <circle cx="12" cy="12.75" r="3.25" />
    </Svg>
  );
}

const TRAY = 'M4.5 15.5V18a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5';

/** @param {IconProps} props */
export function Upload(props) {
  return (
    <Svg {...props}>
      <path d={TRAY} />
      <path d="M12 15V4.5M7.75 8.75L12 4.5l4.25 4.25" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Download(props) {
  return (
    <Svg {...props}>
      <path d={TRAY} />
      <path d="M12 4.5V15M7.75 10.75L12 15l4.25-4.25" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Image(props) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="9.75" r="1.75" />
      <path d="M3.5 17l5-4.25 3.5 3 3-2.5 5.5 3.75" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Keyboard(props) {
  return (
    <Svg {...props}>
      <rect x="2.75" y="6" width="18.5" height="12" rx="2.5" />
      <path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8" />
    </Svg>
  );
}

const SHIELD =
  'M12 3.25l7.25 2.75v5.25c0 4.6-3.05 8.1-7.25 9.5-4.2-1.4-7.25-4.9-7.25-9.5V6Z';

/** @param {IconProps} props */
export function Shield(props) {
  return (
    <Svg {...props}>
      <path d={SHIELD} />
    </Svg>
  );
}

/** @param {IconProps} props */
export function ShieldCheck(props) {
  return (
    <Svg {...props}>
      <path d={SHIELD} />
      <path d="M9 12.25l2.1 2.1 4.15-4.35" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function AlertTriangle(props) {
  return (
    <Svg {...props}>
      <path d="M10.27 4.5a2 2 0 0 1 3.46 0l7.02 12.25a2 2 0 0 1-1.73 3H4.98a2 2 0 0 1-1.73-3Z" />
      <path d="M12 9.75v3.75M12 16.75h.01" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Info(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M12 11v5.25M12 7.75h.01" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Clock(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M12 7.25V12l3.25 2" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Refresh(props) {
  return (
    <Svg {...props}>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M17.3 2.9v3.8h-3.8" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function ChevronDown(props) {
  return (
    <Svg {...props}>
      <path d="M6.5 9.25L12 14.75l5.5-5.5" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function ChevronRight(props) {
  return (
    <Svg {...props}>
      <path d="M9.25 6.5l5.5 5.5-5.5 5.5" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function ArrowLeft(props) {
  return (
    <Svg {...props}>
      <path d="M19 12H5.5M11 6.5L5.5 12l5.5 5.5" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Sun(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3.75" />
      <path d="M18.5 12h2.25M16.6 16.6l1.59 1.59M12 18.5v2.25M7.4 16.6l-1.59 1.59M5.5 12H3.25M7.4 7.4L5.81 5.81M12 5.5V3.25M16.6 7.4l1.59-1.59" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Moon(props) {
  return (
    <Svg {...props}>
      <path d="M20 14.5A8 8 0 1 1 9.5 4a9 9 0 0 0 10.5 10.5Z" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Monitor(props) {
  return (
    <Svg {...props}>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M8.5 20h7M12 16.5V20" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Help(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M9.6 9.4a2.5 2.5 0 0 1 4.85.85c0 1.65-2.45 2.2-2.45 3.75M12 17h.01" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Key(props) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="15.5" r="3.75" />
      <path d="M10.75 12.75L19.5 4M16.5 7l2.25 2.25M14.25 9.25L16 11" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function FileJson(props) {
  return (
    <Svg {...props}>
      <path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5ZM14 3.5v5h5" />
      <path d="M10.5 11.5c-1 0-1.5.5-1.5 1.25s-.5 1.25-1 1.25c.5 0 1 .5 1 1.25s.5 1.25 1.5 1.25" />
      <path d="M13.5 11.5c1 0 1.5.5 1.5 1.25s.5 1.25 1 1.25c-.5 0-1 .5-1 1.25s-.5 1.25-1.5 1.25" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Link(props) {
  return (
    <Svg {...props}>
      <path d="M10 14a3.75 3.75 0 0 0 5.3 0l3.2-3.2a3.75 3.75 0 0 0-5.3-5.3l-1.1 1.1" />
      <path d="M14 10a3.75 3.75 0 0 0-5.3 0l-3.2 3.2a3.75 3.75 0 0 0 5.3 5.3l1.1-1.1" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function Sparkles(props) {
  return (
    <Svg {...props}>
      <path d="M11 4.5l1.8 4.7 4.7 1.8-4.7 1.8L11 17.5l-1.8-4.7L4.5 11l4.7-1.8Z" />
      <path d="M18.5 3v3.5M16.75 4.75h3.5M18.5 15.5v3M17 17h3" />
    </Svg>
  );
}

/** @param {IconProps} props */
export function WifiOff(props) {
  return (
    <Svg {...props}>
      <path d="M3.45 10.3A11.5 11.5 0 0 1 20.55 10.3M6.43 12.98A7.5 7.5 0 0 1 17.57 12.98M9.4 15.66A3.5 3.5 0 0 1 14.6 15.66M12 18h.01" />
      <path d="M3.5 3.5l17 17" />
    </Svg>
  );
}
