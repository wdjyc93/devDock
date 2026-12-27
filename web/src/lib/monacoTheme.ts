export type DevDockThemePreset = 'telemetry' | 'obsidian' | 'daylight' | 'graphite' | 'aurora';

type MonacoThemeApplier = (theme: 'dark' | 'light', preset?: DevDockThemePreset) => void;

let monacoThemeApplier: MonacoThemeApplier | null = null;

export function registerMonacoThemeSync(applier: MonacoThemeApplier) {
  monacoThemeApplier = applier;
}

export function getDevDockMonacoTheme(
  theme: 'dark' | 'light',
  preset?: DevDockThemePreset
): string {
  const activePreset =
    preset ||
    (typeof document !== 'undefined'
      ? (document.documentElement.dataset.themePreset as DevDockThemePreset | undefined)
      : undefined);
  if (activePreset === 'daylight' || theme === 'light') return 'devdock-daylight';
  if (activePreset === 'telemetry') return 'devdock-telemetry';
  if (activePreset === 'graphite') return 'devdock-graphite';
  if (activePreset === 'aurora') return 'devdock-aurora';
  return 'devdock-obsidian';
}

export function syncDevDockMonacoTheme(theme: 'dark' | 'light', preset?: DevDockThemePreset) {
  monacoThemeApplier?.(theme, preset);
}
