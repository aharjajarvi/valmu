import { useMutation, useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import type { SettingsStore, ShellSettings } from './store.ts';

interface SettingsContextValue {
  settings: ShellSettings;
  /**
   * Applies the change at once (in the same render) and saves it through the store. Resolves with
   * whether the store saved it (Settings shows "Saved", T-047); never rejects.
   */
  update(patch: Partial<ShellSettings>): Promise<boolean>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

/**
 * Loads the settings once through `store` (TanStack Query) and renders `children` when they are
 * known. Changes are React state first, so a controlled input shows them in the same render.
 */
export function SettingsProvider({ store, children }: { store: SettingsStore; children: ReactNode }) {
  const loaded = useQuery({ queryKey: ['shell-settings'], queryFn: () => store.load(), staleTime: Number.POSITIVE_INFINITY });
  const [changed, setChanged] = useState<ShellSettings | null>(null);
  const { mutateAsync } = useMutation({ mutationFn: (next: ShellSettings) => store.save(next) });
  const settings = changed ?? loaded.data ?? null;

  const update = useCallback(
    async (patch: Partial<ShellSettings>) => {
      if (!settings) return false;
      const next = { ...settings, ...patch };
      setChanged(next);
      try {
        await mutateAsync(next);
        return true;
      } catch {
        return false;
      }
    },
    [settings, mutateAsync],
  );

  const value = useMemo(() => (settings ? { settings, update } : null), [settings, update]);
  if (!value) return null;
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings() outside <SettingsProvider>');
  return value;
}
