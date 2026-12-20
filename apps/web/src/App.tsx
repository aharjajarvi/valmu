// The client root: data (TanStack Query), settings, language, theme, shortcuts, the active
// workspace and the router.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { I18nProvider } from './i18n/context.tsx';
import { SettingsProvider } from './settings/context.tsx';
import { createServerSettingsStore, type SettingsStore } from './settings/store.ts';
import { isScreenPath, router } from './shell/router.tsx';
import { ShortcutProvider } from './shortcuts/engine.tsx';
import { ThemeProvider } from './theme/theme.tsx';
import { WorkspaceGate } from './workspace/WorkspaceGate.tsx';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

/** Language, theme and key bindings are stored in `UserSetting` on the server (T-033 O6). */
const settingsStore: SettingsStore = createServerSettingsStore();

/** After a switch an item page (not a screen) belongs to the other workspace: go to Overview. */
function leaveItemPage(): void {
  if (!isScreenPath(router.state.location.pathname)) void router.navigate({ to: '/' });
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <SettingsProvider store={settingsStore}>
        <I18nProvider>
          <ThemeProvider>
            <ShortcutProvider>
              <WorkspaceGate onSwitched={leaveItemPage}>
                <RouterProvider router={router} />
              </WorkspaceGate>
            </ShortcutProvider>
          </ThemeProvider>
        </I18nProvider>
      </SettingsProvider>
    </QueryClientProvider>
  );
}
