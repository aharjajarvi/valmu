// The accent colour picker (spec § 6.2): "Workspace accent colours have a light and a dark
// variant. Text and controls meet WCAG AA contrast (4.5:1) in both themes; the colour picker
// refuses combinations that don't." The chosen colour is the light variant and must meet 4.5:1
// as it is; the dark variant is derived (src/theme/accent.ts). The preview shows the variant of
// the theme in use and both contrast ratios.
import { AccentColour } from '@valmu/schema';
import { useId } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { accentStyle, checkAccent, safeColour } from '../theme/accent.ts';
import { AA_TEXT } from '../theme/contrast.ts';
import { useTheme } from '../theme/theme.tsx';
import { ACCENT_SUGGESTIONS } from '../theme/tokens.ts';
import { INPUT_CLASS, LABEL_CLASS } from './labels.ts';

/** Whether the picker accepts `value`: a `#rrggbb` colour that meets 4.5:1 in the light theme. */
export function accentAccepted(value: string): boolean {
  return AccentColour.safeParse(value).success && checkAccent(value).ok;
}

/**
 * `inputId`: the ID of the text field, for a label outside the picker (a setting row of T-047); the
 * picker then shows no label of its own.
 */
export function AccentPicker({ value, onChange, testId, disabled, inputId }: { value: string; onChange(v: string): void; testId: string; disabled?: boolean; inputId?: string }) {
  const { t, formatNumber } = useI18n();
  const theme = useTheme();
  const ownId = useId();
  const textId = inputId ?? ownId;
  const valid = AccentColour.safeParse(value).success;
  const check = valid ? checkAccent(value) : undefined;
  const ratio = (n: number) => formatNumber(Math.floor(n * 10) / 10, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      {inputId ? null : (
        <label htmlFor={textId} className={LABEL_CLASS}>
          {t('settings.workspaces.accent.label')}
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="color"
          aria-label={t('settings.workspaces.accent.picker')}
          data-testid={`${testId}-colour`}
          className="h-[30px] w-10 rounded-md border border-line bg-surface text-fg"
          value={safeColour(valid ? value : undefined)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <input
          id={textId}
          data-testid={`${testId}-text`}
          className={`${INPUT_CLASS} w-28 font-mono`}
          value={value}
          maxLength={7}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.trim())}
        />
        {ACCENT_SUGGESTIONS.map((colour) => (
          <button
            key={colour}
            type="button"
            disabled={disabled}
            aria-label={t('settings.workspaces.accent.suggestion', { colour: colour.toLowerCase() })}
            className="h-6 w-6 rounded-full border border-line bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-fg"
            style={accentStyle(colour, theme)}
            onClick={() => onChange(colour.toLowerCase())}
          />
        ))}
      </div>
      {check ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted" style={accentStyle(value, theme)}>
          <span data-testid={`${testId}-preview`} className="font-semibold text-accent">
            {t('settings.workspaces.accent.preview')}
          </span>
          <span className="rounded-md bg-accent px-2 text-on-accent">{t('settings.workspaces.accent.preview')}</span>
          <span data-testid={`${testId}-ratios`}>{t('settings.workspaces.accent.ratios', { light: ratio(check.light), dark: ratio(check.dark) })}</span>
        </p>
      ) : null}
      {!valid ? (
        <p role="alert" className="text-xs text-danger">
          {t('settings.workspaces.accent.invalid')}
        </p>
      ) : check && !check.ok ? (
        <p role="alert" className="text-xs text-danger" data-testid={`${testId}-refused`}>
          {t('settings.workspaces.accent.refused', { ratio: ratio(check.light), min: ratio(AA_TEXT) })}
        </p>
      ) : null}
    </div>
  );
}
