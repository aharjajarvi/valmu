// The `?` help overlay (spec § 6.1): every binding of the shortcut table in the UI language,
// grouped by scope. It is help only: the bindings and the switch of single-key shortcuts are changed
// in Settings → Shortcuts (ShortcutSettings.tsx, T-047), which the overlay links to. The "go to"
// shortcut of a screen that is not built is not listed (T-043 C5).
import { Link } from '@tanstack/react-router';
import { Fragment, useId } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';
import { settingsPath } from '../settings/sections.ts';
import { INACTIVE_SHORTCUTS } from '../shell/screens.ts';
import { useBindings } from './engine.tsx';
import { strokeParts, strokes } from './keys.ts';
import { SCOPE_LABELS, SCOPES, SHORTCUTS, type ShortcutDef } from './table.ts';

function Stroke({ stroke }: { stroke: string }) {
  const parts = strokeParts(stroke);
  return (
    <span className="inline-flex items-center gap-0.5">
      {parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one stroke never reorder.
        <Fragment key={i}>
          {i > 0 ? <span className="text-muted">+</span> : null}
          <kbd>{part}</kbd>
        </Fragment>
      ))}
    </span>
  );
}

export function Keys({ sequences }: { sequences: readonly string[] }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {sequences.map((sequence, i) => (
        <Fragment key={sequence}>
          {i > 0 ? <span className="text-muted">{t('shortcuts.or')}</span> : null}
          {strokes(sequence).map((stroke, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a sequence can repeat a stroke.
            <Fragment key={j}>
              {j > 0 ? <span className="text-muted">{t('shortcuts.then')}</span> : null}
              <Stroke stroke={stroke} />
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

export function ShortcutHelp({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t } = useI18n();
  const bindings = useBindings();
  const headingId = useId();
  const label = (def: ShortcutDef): string => t(def.label, def.labelParams);

  return (
    <Dialog open={open} onClose={onClose} labelledBy={headingId} testId="shortcut-help">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h2 id={headingId} className="text-base font-bold">
          {t('shortcuts.title')}
        </h2>
        <Button size="sm" onClick={onClose}>
          {t('shortcuts.close')}
        </Button>
      </div>
      <div className="flex flex-col gap-4 px-4 py-3">
        <p className="text-[13px] text-muted">
          <Link to={settingsPath('shortcuts')} data-testid="shortcut-help-settings" className="text-accent hover:underline" onClick={onClose}>
            {t('settings.shortcuts.helpLink')}
          </Link>
        </p>
        {SCOPES.map((scope) => (
          <section key={scope} className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{t(SCOPE_LABELS[scope])}</h3>
            <table className="w-full border-collapse text-sm">
              <thead className="sr-only">
                <tr>
                  <th scope="col">{t('shortcuts.column.action')}</th>
                  <th scope="col">{t('shortcuts.column.keys')}</th>
                </tr>
              </thead>
              <tbody>
                {SHORTCUTS.filter((s) => s.scope === scope && !INACTIVE_SHORTCUTS.has(s.id)).map((def) => (
                  <tr key={def.id} data-testid={`shortcut-${def.id}`} className="border-b border-line last:border-b-0">
                    <td className="py-1 pr-3">{label(def)}</td>
                    <td className="py-1" data-testid="shortcut-keys">
                      <Keys sequences={bindings[def.id] ?? def.defaults} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
