// Custom themes (task T-067, `D-102`; spec § 5 `CustomTheme`, § 6.2): the HTTP contract, and the rule
// that refuses a theme whose text is hard to read. The server and the editor in Settings use the same
// rule. The client derives every other colour (apps/web/src/theme/custom.ts).
import { z } from 'zod';
import { AA_TEXT, contrastRatio, mixHex, parseHex } from './core/contrast.ts';
import { isUlid } from './core/ulid.ts';

export const THEME_BASES = ['light', 'dark'] as const;
export type ThemeBase = (typeof THEME_BASES)[number];

export const THEME_NAME_MAX = 80;

/** The five colours a user chooses. */
export const THEME_COLOUR_KEYS = ['background', 'panel', 'line', 'text', 'secondaryText'] as const;
export type ThemeColourKey = (typeof THEME_COLOUR_KEYS)[number];

export const CustomThemeId = z.string().refine(isUlid, 'expected a theme ID (ULID)');

/** 1–80 characters after trimming, on one line. */
export const CustomThemeName = z
  .string()
  .trim()
  .min(1)
  .max(THEME_NAME_MAX)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a theme name has no control characters');

/** Two themes of one user never have the same key: lower case in every script. */
export function themeNameKey(name: string): string {
  return name.trim().toLocaleLowerCase('fi');
}

/** `#rrggbb`; upper case is accepted and stored in lower case. */
export const ThemeColour = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'expected a colour #rrggbb')
  .transform((s) => s.toLowerCase());

export const CustomThemeColours = z.strictObject({
  background: ThemeColour,
  panel: ThemeColour,
  line: ThemeColour,
  text: ThemeColour,
  secondaryText: ThemeColour,
});
export type CustomThemeColours = z.infer<typeof CustomThemeColours>;

export const CustomTheme = z.object({
  id: CustomThemeId,
  name: z.string(),
  base: z.enum(THEME_BASES),
  colours: CustomThemeColours,
});
export type CustomTheme = z.infer<typeof CustomTheme>;

/** `POST /api/me/themes`, and `PUT /api/me/themes/:themeId`: the whole theme. */
export const CustomThemeRequest = z.strictObject({
  name: CustomThemeName,
  base: z.enum(THEME_BASES),
  colours: CustomThemeColours,
});
export type CustomThemeRequest = z.infer<typeof CustomThemeRequest>;

export const CustomThemeResponse = z.object({ theme: CustomTheme });
export type CustomThemeResponse = z.infer<typeof CustomThemeResponse>;

/** How far the raised panel (hovered rows, headers) is mixed from the panel toward the text. */
const RAISED_SHARE: Readonly<Record<ThemeBase, number>> = { light: 0.07, dark: 0.05 };

/** The colour of a raised panel: the panel mixed a little toward the text. */
export function raisedPanelColour(base: ThemeBase, colours: Pick<CustomThemeColours, 'panel' | 'text'>): string {
  return mixHex(colours.panel, colours.text, RAISED_SHARE[base]);
}

export interface ThemeContrastProblem {
  text: 'text' | 'secondaryText';
  on: 'background' | 'panel' | 'raisedPanel';
  ratio: number;
}

/** Every pair of a text colour and a background below 4.5:1. A theme with one is refused (spec § 6.2). */
export function themeContrastProblems(base: ThemeBase, colours: CustomThemeColours): ThemeContrastProblem[] {
  const backgrounds = { background: colours.background, panel: colours.panel, raisedPanel: raisedPanelColour(base, colours) } as const;
  const problems: ThemeContrastProblem[] = [];
  for (const text of ['text', 'secondaryText'] as const) {
    for (const on of ['background', 'panel', 'raisedPanel'] as const) {
      const ratio = contrastRatio(parseHex(colours[text]), parseHex(backgrounds[on]));
      if (ratio < AA_TEXT) problems.push({ text, on, ratio });
    }
  }
  return problems;
}
