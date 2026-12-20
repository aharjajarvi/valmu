// Settings → Shortcuts (task T-047, `D-076`; spec § 6.1 "bindings are changed in Settings"): the
// switch of single-key shortcuts, then every binding of the shortcut table, grouped by scope, with
// "Change" (then press the new key) and "Restore the defaults". Each change is saved at once and shows
// "Saved". The `?` overlay (ShortcutHelp.tsx) lists the same bindings and links here.
import { useEffect, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useSettings } from '../settings/context.tsx';
import { SavedNote, SettingRow, SettingRows, SettingsPage, SettingsSubheading, Switch } from '../settings/parts.tsx';
import { INACTIVE_SHORTCUTS } from '../shell/screens.ts';
import { useBindings } from './engine.tsx';
import { strokeFromEvent, strokeParts } from './keys.ts';
import { Keys } from './ShortcutHelp.tsx';
import { checkRebind, SCOPE_LABELS, SCOPES, SHORTCUTS, SHORTCUTS_BY_ID, type ShortcutDef } from './table.ts';

export function ShortcutSettings() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const bindings = useBindings();
  const singleKeyId = useId();
  const [capturing, setCapturing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<'single-key' | 'bindings' | null>(null);

  const label = (def: ShortcutDef): string => t(def.label, def.labelParams);
  const save = (which: 'single-key' | 'bindings', patch: Parameters<typeof update>[0]) => {
    setSaved(null);
    void update(patch).then((ok) => ok && setSaved(which));
  };

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent): void => {
      const stroke = strokeFromEvent(e);
      if (!stroke) return;
      e.preventDefault();
      e.stopPropagation();
      setCapturing(null);
      if (stroke === 'Escape') return;
      const result = checkRebind(capturing, stroke, bindings);
      const keyText = strokeParts(stroke).join('+');
      if (result.ok) {
        setError(null);
        save('bindings', { bindings: { ...settings.bindings, [capturing]: [stroke] } });
      } else if (result.reason === 'reserved') {
        setError(t('shortcuts.error.reserved', { key: keyText }));
      } else {
        const other = SHORTCUTS_BY_ID.get(result.with);
        setError(t('shortcuts.error.conflict', { key: keyText, action: other ? label(other) : result.with }));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  return (
    <SettingsPage id="shortcuts" testId="settings-shortcuts" intro={t('settings.shortcuts.intro')}>
      <SettingRows>
        <SettingRow label={t('shortcuts.singleKey')} help={t('settings.shortcuts.help.singleKey')} htmlFor={singleKeyId}>
          <Switch
            id={singleKeyId}
            testId="shortcut-single-key"
            checked={settings.singleKeyShortcuts}
            onChange={(on) => save('single-key', { singleKeyShortcuts: on })}
          />
          <SavedNote shown={saved === 'single-key'} testId="shortcut-single-key-saved" />
        </SettingRow>
      </SettingRows>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" data-testid="shortcut-reset-all" onClick={() => save('bindings', { bindings: {} })}>
          {t('shortcuts.resetAll')}
        </Button>
        <SavedNote shown={saved === 'bindings'} testId="shortcut-bindings-saved" />
      </div>
      {error ? (
        <p role="alert" data-testid="shortcut-error" className="rounded-md bg-danger-bg px-3 py-2 text-danger">
          {error}
        </p>
      ) : null}
      {SCOPES.map((scope) => (
        <section key={scope} className="flex flex-col gap-1">
          <SettingsSubheading>{t(SCOPE_LABELS[scope])}</SettingsSubheading>
          <table className="w-full border-collapse rounded-md border border-line bg-surface text-sm">
            <thead className="sr-only">
              <tr>
                <th scope="col">{t('shortcuts.column.action')}</th>
                <th scope="col">{t('shortcuts.column.keys')}</th>
                <th scope="col">{t('shortcuts.change')}</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUTS.filter((s) => s.scope === scope && !INACTIVE_SHORTCUTS.has(s.id)).map((def) => (
                <tr key={def.id} data-testid={`shortcut-${def.id}`} className="border-b border-line last:border-b-0">
                  <td className="px-3 py-1">{label(def)}</td>
                  <td className="py-1 pr-3" data-testid="shortcut-keys">
                    {capturing === def.id ? <span className="font-semibold text-accent">{t('shortcuts.pressKey')}</span> : <Keys sequences={bindings[def.id] ?? def.defaults} />}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('shortcuts.changeLabel', { action: label(def) })}
                      onClick={() => {
                        setError(null);
                        setCapturing(def.id);
                      }}
                    >
                      {t('shortcuts.change')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </SettingsPage>
  );
}
