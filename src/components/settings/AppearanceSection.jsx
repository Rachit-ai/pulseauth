import { useId } from 'react';
import Segmented from '../Segmented.jsx';
import { Monitor, Moon, Sun } from '../Icons.jsx';
import { useApp } from '../AppContext.js';
import { DEFAULT_PREFS } from '../../lib/prefs.js';
import { PanelHeader } from './SettingsParts.jsx';

/**
 * Settings → Appearance: System / Light / Dark, bound to prefs.theme through updatePrefs (which
 * saves the preference and applies it to <html data-theme> at once).
 */

const THEME_OPTIONS = [
  { value: 'system', label: 'System', icon: <Monitor className="h-4 w-4" /> },
  { value: 'light', label: 'Light', icon: <Sun className="h-4 w-4" /> },
  { value: 'dark', label: 'Dark', icon: <Moon className="h-4 w-4" /> },
];

export default function AppearanceSection() {
  const { prefs, updatePrefs } = useApp();
  const theme = (prefs || DEFAULT_PREFS).theme;
  const hintId = `appearance-hint-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <div className="space-y-5">
      <PanelHeader title="Appearance" description="Choose how PulseAuth looks on this device." />
      <div className="space-y-2">
        <Segmented
          label="Theme"
          name="theme"
          value={theme}
          options={THEME_OPTIONS}
          onChange={(next) => updatePrefs({ theme: next })}
          aria-describedby={hintId}
        />
        <p id={hintId} className="hint">
          System follows your device&apos;s light or dark setting. The choice is stored on this device only.
        </p>
      </div>
    </div>
  );
}
