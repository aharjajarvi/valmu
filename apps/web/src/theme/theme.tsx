// Applies the theme to `<html>`: class `dark` (the tokens of `tokens.ts` switch on it) and
// `data-theme`. The `system` setting follows the operating system and changes live when the
// operating system changes (spec § 6.2). The active workspace's accent colour becomes the
// `accent` and `on-accent` tokens on `<html>` through `useAccentColour` (T-033, accent.ts).
import { createContext, type ReactNode, useContext, useEffect, useSyncExternalStore } from 'react';
import { useSettings } from '../settings/context.tsx';
import type { ThemeSetting } from '../settings/store.ts';
import { accentVariant, safeColour } from './accent.ts';
import type { Theme } from './tokens.ts';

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

const ThemeContext = createContext<Theme>('light');

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const system = useSyncExternalStore(subscribe, systemTheme);
  const theme = resolveTheme(settings.theme, system);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.dataset['theme'] = theme;
  }, [theme]);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

/** The theme in use: `light` or `dark`. */
export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/**
 * Makes `colour` (a workspace's `#rrggbb`) the accent of the whole page, as its variant for the
 * theme in use. Without a colour the fallback accent of the style sheet applies.
 */
export function useAccentColour(colour: string | undefined): void {
  const theme = useTheme();
  useEffect(() => {
    if (!colour) return;
    const root = document.documentElement;
    const v = accentVariant(safeColour(colour), theme);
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
