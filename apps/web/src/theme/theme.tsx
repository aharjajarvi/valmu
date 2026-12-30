// T-067: a custom theme sets its own token values on `<html>`; class `dark` and `data-theme` follow
// its base. The settings are loaded before the app is drawn, and the colours are set before the
// browser paints, so the built-in theme does not show first.
// Applies the theme to `<html>`: class `dark` (the tokens of `tokens.ts` switch on it) and
// `data-theme`. The `system` setting follows the operating system and changes live when the
// operating system changes (spec § 6.2). The active workspace's accent colour becomes the
// `accent` and `on-accent` tokens on `<html>` through `useAccentColour` (T-033, accent.ts).
import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { useSettings } from '../settings/context.tsx';
import type { ThemeSetting } from '../settings/store.ts';
import { accentVariant, safeColour } from './accent.ts';
import { baseOf, customPalette, paletteVariables, type ThemeColours } from './custom.ts';
import { FALLBACK_ACCENT, type Theme } from './tokens.ts';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function systemTheme(): Theme {
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
}

export function resolveTheme(setting: ThemeSetting, system: Theme): Theme {
  return setting === 'system' ? system : setting;
}

const ThemeContext = createContext<ThemeColours>('light');

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const system = useSyncExternalStore(subscribe, systemTheme);
  const { customThemeId, customThemes } = settings;
  const palette = useMemo(() => {
    const custom = customThemes.find((c) => c.id === customThemeId);
    return custom ? customPalette(custom) : null;
  }, [customThemeId, customThemes]);
  const theme: ThemeColours = palette ?? resolveTheme(settings.theme, system);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const base = baseOf(theme);
    root.classList.toggle('dark', base === 'dark');
    root.dataset['theme'] = base;
    if (typeof theme === 'string') return;
    const variables = paletteVariables(theme);
    for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
    root.dataset['customTheme'] = theme.id;
    return () => {
      for (const name of Object.keys(variables)) root.style.removeProperty(name);
      delete root.dataset['customTheme'];
    };
  }, [theme]);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

/** The theme in use: `light`, `dark`, or the palette of a custom theme. */
export function useTheme(): ThemeColours {
  return useContext(ThemeContext);
}

/**
 * Makes `colour` (a workspace's `#rrggbb`) the accent of the whole page, as its variant for the
 * theme in use. Without a colour the fallback accent of the style sheet applies; it is made for the
 * built-in themes, so a custom theme gets its own variant of it.
 */
export function useAccentColour(colour: string | undefined): void {
  const theme = useTheme();
  useLayoutEffect(() => {
    if (!colour && typeof theme === 'string') return;
    const root = document.documentElement;
    const v = accentVariant(safeColour(colour ?? FALLBACK_ACCENT), theme);
    root.style.setProperty('--color-accent', v.accent);
    root.style.setProperty('--color-on-accent', v.onAccent);
    root.dataset['accent'] = safeColour(colour);
    return () => {
      root.style.removeProperty('--color-accent');
      root.style.removeProperty('--color-on-accent');
      delete root.dataset['accent'];
    };
  }, [colour, theme]);
}
