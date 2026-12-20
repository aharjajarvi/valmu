// The top bar (spec § 6 "Top bar", § 6.2; T-043, `D-074`): always above the content, in this order:
// the workspace switcher with the workspace's name and accent colour, the capture line, the "New"
// button (T-045: task, project, area, note, meeting while the feature is on, folder; each opens a
// centred create dialog), then icon buttons for search, theme, language, shortcut help and Settings.
// Proposals and the reminder bell come with their features.
import { Link } from '@tanstack/react-router';
import { LANGUAGES, type MessageKey, msg } from '@valmu/i18n';
import { Keyboard, type LucideIcon, Monitor, Moon, Plus, Search, Settings, Sun } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { CaptureLine } from '../capture/CaptureLine.tsx';
import { CREATE_KIND_LABELS, CREATE_KINDS, useCreateDialog } from '../create/context.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useMeetingsEnabled } from '../meetings/data.ts';
import { useSettings } from '../settings/context.tsx';
import { THEME_SETTINGS, type ThemeSetting } from '../settings/store.ts';
import { WorkspaceHeader } from '../workspace/Header.tsx';

const THEME_LABELS: Readonly<Record<ThemeSetting, MessageKey>> = {
  system: msg('settings.theme.system'),
  light: msg('settings.theme.light'),
  dark: msg('settings.theme.dark'),
};

const THEME_ICONS: Readonly<Record<ThemeSetting, LucideIcon>> = { system: Monitor, light: Sun, dark: Moon };

const LANGUAGE_LABELS = { fi: msg('settings.language.fi'), en: msg('settings.language.en') } as const;

/** The next theme setting of the theme button: system → light → dark → system (spec § 6.2). */
export function nextThemeSetting(setting: ThemeSetting): ThemeSetting {
  return THEME_SETTINGS[(THEME_SETTINGS.indexOf(setting) + 1) % THEME_SETTINGS.length] ?? 'system';
}

export const iconButtonClass =
  'inline-flex h-9 min-w-9 flex-none items-center justify-center gap-1 rounded-md border border-line bg-surface px-2 text-[13px] font-semibold text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function ThemeButton() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const Icon = THEME_ICONS[settings.theme];
  const name = t('shell.theme', { setting: t(THEME_LABELS[settings.theme]) });
  return (
    <button
      type="button"
      data-testid="theme-button"
      data-setting={settings.theme}
      aria-label={name}
      title={name}
      className={iconButtonClass}
      onClick={() => update({ theme: nextThemeSetting(settings.theme) })}
    >
      <Icon aria-hidden="true" size={18} />
    </button>
  );
}

/** The language button: the code of the UI language; it opens the list of choices (spec § 6.2). */
function LanguageButton() {
  const { t, language } = useI18n();
  const { settings, update } = useSettings();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);
  const name = t('shell.language', { language: t(LANGUAGE_LABELS[language]) });

  // Esc and a click outside close the open list.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointer = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const choices: readonly { id: 'auto' | (typeof LANGUAGES)[number]; label: MessageKey }[] = [
    { id: 'auto', label: msg('settings.language.auto') },
    ...LANGUAGES.map((l) => ({ id: l, label: LANGUAGE_LABELS[l] })),
  ];
  const current = settings.language ?? 'auto';

  return (
    <div ref={box} className="relative flex-none">
      <button
        type="button"
        data-testid="language-button"
        data-setting={current}
        aria-label={name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        className={iconButtonClass}
        onClick={() => setOpen((v) => !v)}
      >
        {language.toUpperCase()}
      </button>
      {open ? (
        <div id={menuId} role="menu" aria-label={t('settings.language.label')} data-testid="language-menu" className="absolute right-0 top-full z-30 mt-1 flex w-48 flex-col rounded-md border border-line bg-surface p-1 shadow-lg">
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              role="menuitemradio"
              aria-checked={current === c.id}
              data-testid={`language-option-${c.id}`}
              className={cn(
                'flex min-h-8 items-center rounded-[5px] px-2.5 text-left text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                current === c.id && 'font-semibold text-accent',
              )}
              onClick={() => {
                update({ language: c.id === 'auto' ? null : c.id });
                setOpen(false);
              }}
            >
              {t(c.label)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * "New" (T-045 C1): a menu of the kinds that can be created. A choice opens the create dialog; when it
 * closes, the focus returns to this button. `Esc` closes the menu.
 */
function NewButton() {
  const { t } = useI18n();
  const { openCreate } = useCreateDialog();
  const meetingsOn = useMeetingsEnabled();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const kinds = CREATE_KINDS.filter((k) => k !== 'meeting' || meetingsOn);

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <div ref={box} className="relative flex-none">
      <button
        ref={button}
        type="button"
        data-testid="new-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        className={iconButtonClass}
        onClick={() => setOpen((v) => !v)}
      >
        <Plus aria-hidden="true" size={16} />
        {t('create.new')}
      </button>
      {open ? (
        <div id={menuId} role="menu" aria-label={t('create.menu')} data-testid="new-menu" className="absolute right-0 top-full z-30 mt-1 flex w-48 flex-col rounded-md border border-line bg-surface p-1 shadow-lg">
          {kinds.map((kind) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              data-testid={`new-${kind}`}
              className="flex min-h-8 items-center rounded-[5px] px-2.5 text-left text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => {
                setOpen(false);
                openCreate({ kind, opener: button.current });
              }}
            >
              {t(CREATE_KIND_LABELS[kind])}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function IconLink({ to, testId, label, icon: Icon }: { to: string; testId: string; label: string; icon: LucideIcon }) {
  return (
    <Link to={to} data-testid={testId} aria-label={label} title={label} className={iconButtonClass} activeProps={{ className: 'text-accent' }}>
      <Icon aria-hidden="true" size={18} />
    </Link>
  );
}

export function TopBar({ onOpenShortcuts }: { onOpenShortcuts(): void }) {
  const { t } = useI18n();
  return (
    <section data-testid="top-bar" aria-label={t('shell.topBar')} className="sticky top-0 z-20 flex items-start gap-2 border-b border-line bg-canvas px-[18px] py-2.5">
      <WorkspaceHeader />
      <div className="min-w-0 flex-1">
        {/* T-012: the capture line, with the command palette (Ctrl+K) and the multi-line paste dialog. */}
        <CaptureLine />
      </div>
      <NewButton />
      <IconLink to="/search" testId="nav-search" label={t('nav.search')} icon={Search} />
      <ThemeButton />
      <LanguageButton />
      <button type="button" data-testid="open-shortcuts" aria-label={t('shortcuts.title')} title={t('shortcuts.title')} className={iconButtonClass} onClick={onOpenShortcuts}>
        <Keyboard aria-hidden="true" size={18} />
      </button>
      <IconLink to="/settings" testId="nav-settings" label={t('nav.settings')} icon={Settings} />
    </section>
  );
}
