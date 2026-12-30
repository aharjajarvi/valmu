// Settings → Appearance and language → own themes (task T-067, `D-102`; spec § 6.2): the user's themes
// with edit, duplicate and delete, and the editor: a name, a base and five colours, with a preview of
// the unsaved colours. A theme whose text or secondary text is below 4.5:1 on a background cannot be
// saved; the editor names each such pair and its ratio.
import { type MessageKey, msg } from '@valmu/i18n';
import { type CustomTheme, type CustomThemeColours, CustomThemeName, THEME_BASES, THEME_COLOUR_KEYS, THEME_NAME_MAX, type ThemeBase, ThemeColour, type ThemeColourKey, type ThemeContrastProblem, themeContrastProblems, themeNameKey } from '@valmu/schema';
import { Plus } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { accentStyle, safeColour } from '../theme/accent.ts';
import { AA_TEXT } from '../theme/contrast.ts';
import { customPalette, paletteStyle, startColours } from '../theme/custom.ts';
import { useActiveWorkspace } from '../workspace/active.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { INPUT_CLASS, LABEL_CLASS } from '../workspace/labels.ts';
import { useSettings } from './context.tsx';
import { DialogButtons, FormDialog, ListRow, ListRows, SettingsSubheading } from './parts.tsx';
import { ThemeWriteError } from './store.ts';

const BASE_LABELS: Readonly<Record<ThemeBase, MessageKey>> = { light: msg('settings.theme.light'), dark: msg('settings.theme.dark') };

const COLOUR_LABELS: Readonly<Record<ThemeColourKey, MessageKey>> = {
  background: msg('customTheme.colour.background'),
  panel: msg('customTheme.colour.panel'),
  line: msg('customTheme.colour.line'),
  text: msg('customTheme.colour.text'),
  secondaryText: msg('customTheme.colour.secondaryText'),
};

const ON_LABELS: Readonly<Record<ThemeContrastProblem['on'], MessageKey>> = {
  background: msg('customTheme.colour.background'),
  panel: msg('customTheme.colour.panel'),
  raisedPanel: msg('customTheme.colour.raisedPanel'),
};

/** What the open editor makes: a new theme (`id` null) or a change of one. */
interface Draft {
  id: string | null;
  name: string;
  base: ThemeBase;
  colours: CustomThemeColours;
}

function errorKey(err: unknown): MessageKey {
  return err instanceof ThemeWriteError && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('workspace.error.internal');
}

const sameColours = (a: CustomThemeColours, b: CustomThemeColours): boolean => THEME_COLOUR_KEYS.every((k) => a[k].toLowerCase() === b[k]);

/** The unsaved colours on a small page: text, secondary text, the workspace's accent and the derived colours. */
function Preview({ base, colours }: { base: ThemeBase; colours: CustomThemeColours }) {
  const { t } = useI18n();
  const { settings } = useActiveWorkspace();
  const palette = customPalette({ id: 'preview', base, colours });
  return (
    <div data-testid="custom-theme-preview" style={{ ...paletteStyle(palette), ...accentStyle(safeColour(settings.accentColour), palette) }}>
      <div className="flex flex-col gap-2 rounded-md border border-line bg-canvas p-3 text-[13px] text-fg">
        <span className="font-semibold">{t('customTheme.preview.title')}</span>
        <div className="flex flex-col rounded-md border border-line bg-surface">
          <span className="border-b border-line px-2.5 py-1.5">
            {t('customTheme.colour.text')} · <span className="text-muted">{t('customTheme.colour.secondaryText')}</span>
          </span>
          <span className="flex flex-wrap items-center gap-2 bg-surface-2 px-2.5 py-1.5">
            <span className="font-semibold text-accent">{t('customTheme.preview.accent')}</span>
            <span className="rounded-md bg-accent px-2 text-on-accent">{t('customTheme.preview.accent')}</span>
          </span>
        </div>
        <span className="flex flex-wrap gap-2">
          <span className="text-ok">{t('customTheme.preview.done')}</span>
          <span className="rounded bg-warn-bg px-1.5 text-warn">{t('customTheme.preview.warning')}</span>
          <span className="rounded bg-danger-bg px-1.5 text-danger">{t('customTheme.preview.late')}</span>
        </span>
      </div>
    </div>
  );
}

function Editor({ draft, onClose }: { draft: Draft; onClose(): void }) {
  const { t, formatNumber } = useI18n();
  const { settings, createTheme, updateTheme } = useSettings();
  const ids = { name: useId(), base: useId(), colour: useId() };
  const [name, setName] = useState(draft.name);
  const [base, setBase] = useState(draft.base);
  const [colours, setColours] = useState(draft.colours);
  // The preview keeps the last valid value of a colour while its text is being typed.
  const [shown, setShown] = useState(draft.colours);
  const [error, setError] = useState<MessageKey | null>(null);
  const [saving, setSaving] = useState(false);

  const setAll = (next: CustomThemeColours) => {
    setColours(next);
    setShown(next);
  };
  const setColour = (key: ThemeColourKey, value: string) => {
    setColours((c) => ({ ...c, [key]: value }));
    const valid = ThemeColour.safeParse(value);
    if (valid.success) setShown((c) => ({ ...c, [key]: valid.data }));
  };
  const invalid = THEME_COLOUR_KEYS.filter((k) => !ThemeColour.safeParse(colours[k]).success);
  const problems = invalid.length === 0 ? themeContrastProblems(base, shown) : [];
  const nameTaken = settings.customThemes.some((c) => c.id !== draft.id && themeNameKey(c.name) === themeNameKey(name));
  const ready = CustomThemeName.safeParse(name).success && !nameTaken && invalid.length === 0 && problems.length === 0;
  const ratio = (n: number) => formatNumber(Math.floor(n * 100) / 100, { minimumFractionDigits: 1, maximumFractionDigits: 2 });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || saving) return;
    setError(null);
    setSaving(true);
    const request = { name: name.trim(), base, colours: shown };
    (draft.id ? updateTheme(draft.id, request) : createTheme(request)).then(onClose, (err: unknown) => {
      setSaving(false);
      setError(errorKey(err));
    });
  };

  return (
    <form className="flex flex-col gap-3" data-testid="custom-theme-form" onSubmit={submit}>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className={LABEL_CLASS}>
          {t('customTheme.name')}
        </label>
        <input id={ids.name} data-testid="custom-theme-name" className={INPUT_CLASS} maxLength={THEME_NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} />
        {nameTaken ? (
          <p role="alert" data-testid="custom-theme-name-taken" className="text-xs text-danger">
            {t('customTheme.error.nameTaken')}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.base} className={LABEL_CLASS}>
          {t('customTheme.base')}
        </label>
        <select
          id={ids.base}
          data-testid="custom-theme-base"
          className={INPUT_CLASS}
          value={base}
          onChange={(e) => {
            const next = THEME_BASES.find((b) => b === e.target.value) ?? 'light';
            // Colours the user has not changed follow the base.
            if (sameColours(colours, startColours(base))) setAll(startColours(next));
            setBase(next);
          }}
        >
          {THEME_BASES.map((b) => (
            <option key={b} value={b}>
              {t(BASE_LABELS[b])}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted">{t('customTheme.baseHelp')}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {THEME_COLOUR_KEYS.map((key) => (
          <div key={key} className="flex flex-col gap-1">
            <label htmlFor={`${ids.colour}-${key}`} className={LABEL_CLASS}>
              {t(COLOUR_LABELS[key])}
            </label>
            <span className="flex items-center gap-2">
              <input
                type="color"
                aria-label={t('customTheme.picker', { colour: t(COLOUR_LABELS[key]) })}
                data-testid={`custom-theme-${key}-picker`}
                className="h-[30px] w-10 rounded-md border border-line bg-surface text-fg"
                value={shown[key]}
                onChange={(e) => setColour(key, e.target.value)}
              />
              <input
                id={`${ids.colour}-${key}`}
                data-testid={`custom-theme-${key}`}
                className={`${INPUT_CLASS} w-28 font-mono`}
                maxLength={7}
                value={colours[key]}
                aria-invalid={invalid.includes(key)}
                onChange={(e) => setColour(key, e.target.value.trim())}
              />
            </span>
          </div>
        ))}
      </div>
      {invalid.length > 0 ? (
        <p role="alert" data-testid="custom-theme-invalid" className="text-xs text-danger">
          {t('settings.workspaces.accent.invalid')}
        </p>
      ) : null}
      {problems.length > 0 ? (
        <div role="alert" data-testid="custom-theme-refused" className="flex flex-col gap-0.5 text-xs text-danger">
          <p>{t('customTheme.refused', { min: ratio(AA_TEXT) })}</p>
          <ul className="list-disc pl-5">
            {problems.map((p) => (
              <li key={`${p.text}-${p.on}`} data-testid={`custom-theme-problem-${p.text}-${p.on}`}>
                {t('customTheme.pair', { text: t(COLOUR_LABELS[p.text]), background: t(ON_LABELS[p.on]), ratio: ratio(p.ratio) })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Preview base={base} colours={shown} />
      {error ? (
        <p role="alert" data-testid="custom-theme-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      <DialogButtons onCancel={onClose} submitLabel={draft.id ? t('settings.save') : t('customTheme.create')} submitTestId="custom-theme-save" disabled={!ready || saving} />
    </form>
  );
}

export function CustomThemes() {
  const { t } = useI18n();
  const { settings, deleteTheme } = useSettings();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<CustomTheme | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const themes = [...settings.customThemes].sort((a, b) => a.name.localeCompare(b.name, 'fi'));

  const copyName = (name: string): string => {
    const taken = new Set(settings.customThemes.map((c) => themeNameKey(c.name)));
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? ` (${t('customTheme.copy')})` : ` (${t('customTheme.copy')} ${n})`;
      // Cut whole characters (an emoji is two units) until the name fits.
      const kept = [...name];
      while (kept.join('').length + suffix.length > THEME_NAME_MAX) kept.pop();
      const candidate = `${kept.join('').trim()}${suffix}`;
      if (!taken.has(themeNameKey(candidate))) return candidate;
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="custom-themes">
      <SettingsSubheading>{t('customTheme.heading')}</SettingsSubheading>
      <p className="text-[13px] text-muted">{t('customTheme.intro')}</p>
      <div>
        <Button size="sm" variant="primary" data-testid="custom-theme-new" onClick={() => setDraft({ id: null, name: '', base: 'light', colours: startColours('light') })}>
          <Plus aria-hidden="true" size={14} />
          {t('customTheme.new')}
        </Button>
      </div>
      <ListRows testId="custom-theme-list" label={t('customTheme.heading')}>
        {themes.map((theme) => (
          <ListRow
            key={theme.id}
            testId="custom-theme-row"
            data={{ 'theme-id': theme.id }}
            name={<span className="min-w-0 truncate font-semibold">{theme.name}</span>}
            marks={settings.customThemeId === theme.id ? <span className="text-xs text-muted">{t('customTheme.inUse')}</span> : null}
            count={t(BASE_LABELS[theme.base])}
            editLabel={t('customTheme.edit', { name: theme.name })}
            editTestId="custom-theme-edit"
            onEdit={() => setDraft({ ...theme })}
            moreLabel={t('customTheme.more', { name: theme.name })}
            moreTestId="custom-theme-more"
            entries={[
              { id: 'duplicate', label: t('customTheme.duplicate'), testId: 'custom-theme-duplicate', onSelect: () => setDraft({ ...theme, id: null, name: copyName(theme.name) }) },
              {
                id: 'delete',
                label: t('customTheme.delete'),
                testId: 'custom-theme-delete',
                onSelect: () => {
                  setError(null);
                  setDeleting(theme);
                },
              },
            ]}
          />
        ))}
      </ListRows>
      <FormDialog open={draft !== null} onClose={() => setDraft(null)} title={draft?.id ? t('customTheme.editTitle') : t('customTheme.new')} testId="custom-theme-dialog">
        {draft ? <Editor draft={draft} onClose={() => setDraft(null)} /> : null}
      </FormDialog>
      <FormDialog open={deleting !== null} onClose={() => setDeleting(null)} title={t('customTheme.deleteTitle', { name: deleting?.name ?? '' })} testId="custom-theme-delete-dialog">
        {deleting ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              setError(null);
              deleteTheme(deleting.id).then(
                () => setDeleting(null),
                (err: unknown) => setError(errorKey(err)),
              );
            }}
          >
            <p className="text-[13px]">{t('customTheme.deleteText', { base: t(BASE_LABELS[deleting.base]) })}</p>
            {error ? (
              <p role="alert" className="text-[13px] text-danger">
                {t(error)}
              </p>
            ) : null}
            <DialogButtons onCancel={() => setDeleting(null)} submitLabel={t('customTheme.delete')} submitTestId="custom-theme-delete-confirm" />
          </form>
        ) : null}
      </FormDialog>
    </div>
  );
}
