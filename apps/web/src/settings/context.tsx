import { useQuery } from '@tanstack/react-query';
import type { CustomTheme, CustomThemeRequest } from '@valmu/schema';
import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { SettingsStore, ShellSettings } from './store.ts';

interface SettingsContextValue {
  settings: ShellSettings;
  /**
   * Applies the change at once (in the same render) and saves it through the store. Resolves with
   * whether the store saved it (Settings shows "Saved", T-047); never rejects.
   */
  update(patch: Partial<Omit<ShellSettings, 'customThemes'>>): Promise<boolean>;
  /** T-067: the writes of custom themes, applied when the server has accepted them. A refusal rejects with `ThemeWriteError`. */
  createTheme(theme: CustomThemeRequest): Promise<CustomTheme>;
  updateTheme(id: string, theme: CustomThemeRequest): Promise<CustomTheme>;
  deleteTheme(id: string): Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

/**
 * Loads the settings once through `store` (TanStack Query) and renders `children` when they are
 * known. Changes are React state first, so a controlled input shows them in the same render.
 */
export function SettingsProvider({ store, children }: { store: SettingsStore; children: ReactNode }) {
  const loaded = useQuery({ queryKey: ['shell-settings'], queryFn: () => store.load(), staleTime: Number.POSITIVE_INFINITY });
  const [changed, setChanged] = useState<ShellSettings | null>(null);
  const settings = changed ?? loaded.data ?? null;
  // The newest settings, also for a write whose answer comes after another change.
  const newest = useRef(settings);
  newest.current = settings;

  const apply = useCallback((change: (s: ShellSettings) => ShellSettings): ShellSettings | null => {
    if (!newest.current) return null;
    newest.current = change(newest.current);
    setChanged(newest.current);
    return newest.current;
  }, []);

  const update = useCallback<SettingsContextValue['update']>(
    async (patch) => {
      const next = apply((s) => ({ ...s, ...patch }));
      if (!next) return false;
      try {
        await store.save(next, Object.keys(patch) as (keyof ShellSettings)[]);
        return true;
      } catch {
        return false;
      }
    },
    [apply, store],
  );

  const createTheme = useCallback<SettingsContextValue['createTheme']>(
    async (request) => {
      const theme = await store.createTheme(request);
      apply((s) => ({ ...s, customThemes: [...s.customThemes, theme] }));
      return theme;
    },
    [apply, store],
  );

  const updateTheme = useCallback<SettingsContextValue['updateTheme']>(
    async (id, request) => {
      const theme = await store.updateTheme(id, request);
      // The stored theme setting is the base of the custom theme in use, as on the server.
      apply((s) => ({ ...s, customThemes: s.customThemes.map((c) => (c.id === id ? theme : c)), theme: s.customThemeId === id ? theme.base : s.theme }));
      return theme;
    },
    [apply, store],
  );

  const deleteTheme = useCallback<SettingsContextValue['deleteTheme']>(
    async (id) => {
      await store.deleteTheme(id);
      apply((s) => ({ ...s, customThemes: s.customThemes.filter((c) => c.id !== id), customThemeId: s.customThemeId === id ? null : s.customThemeId }));
    },
    [apply, store],
  );

  const value = useMemo(() => (settings ? { settings, update, createTheme, updateTheme, deleteTheme } : null), [settings, update, createTheme, updateTheme, deleteTheme]);
  if (!value) return null;
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings() outside <SettingsProvider>');
  return value;
}
