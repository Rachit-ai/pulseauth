import { AlertTriangle, Check, Info } from '../Icons.jsx';

/**
 * Small presentational pieces shared by the Settings panels. No state, no context.
 */

/**
 * Panel title (h3, under the dialog's h2 "Settings") and a one-line description.
 * @param {{ title: import('react').ReactNode, description?: import('react').ReactNode }} props
 */
export function PanelHeader({ title, description }) {
  return (
    <div className="space-y-1">
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      {description ? <p className="text-sm text-muted">{description}</p> : null}
    </div>
  );
}

/**
 * Sub-section heading inside a panel (h4).
 * @param {{ id?: string, children: import('react').ReactNode }} props
 */
export function GroupTitle({ id, children }) {
  return (
    <h4 id={id} className="section-title">
      {children}
    </h4>
  );
}

/**
 * Tone is carried by the icon shape and the text as well as the colour (never colour alone).
 * Icons only need 3:1 against the tinted background; text stays fg / muted.
 */
const TONES = Object.freeze({
  info: { box: 'border-line bg-elev', icon: 'text-accent2', Icon: Info },
  warn: { box: 'border-warn/40 bg-warn/10', icon: 'text-warn', Icon: AlertTriangle },
  danger: { box: 'border-danger/40 bg-danger/10', icon: 'text-danger', Icon: AlertTriangle },
  success: { box: 'border-accent/40 bg-accent/10', icon: 'text-accent', Icon: Check },
});

/**
 * Bordered note with an icon: explanations, cautions and results.
 * @param {{
 *   tone?: 'info'|'warn'|'danger'|'success',
 *   icon?: (props: { className?: string }) => import('react').ReactElement,
 *   title?: import('react').ReactNode,
 *   children?: import('react').ReactNode,
 *   className?: string,
 * }} props
 */
export function Callout({ tone = 'info', icon, title, children, className = '' }) {
  const style = TONES[tone] || TONES.info;
  const Icon = icon || style.Icon;
  return (
    <div className={`flex items-start gap-2.5 rounded-xl border p-3 text-sm ${style.box} ${className}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.icon}`} />
      <div className="min-w-0 flex-1 text-fg">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={title ? 'mt-0.5 text-muted' : ''}>{children}</div> : null}
      </div>
    </div>
  );
}
