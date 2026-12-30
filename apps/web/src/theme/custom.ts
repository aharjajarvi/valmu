// The colours of a custom theme (task T-067, `D-102`; spec § 6.2). The user chooses five base colours
// and a base, light or dark; this file derives every other token from them, so a new token needs no
// migration. A derived token starts from the built-in value of the base and is changed only when a
// text on it, or it as a text, would be below 4.5:1:
// 1. a background moves toward the panel colour until the text colour is readable on it;
// 2. a text colour moves toward the text colour until it is readable on its backgrounds.
// The text colour is readable on the panel in every accepted theme (`themeContrastProblems`), so both
// steps always end with readable colours.
import type { CSSProperties } from 'react';
import { type CustomTheme, raisedPanelColour } from '@valmu/schema';
import { AA_TEXT, contrastRatio, mixHex, parseHex } from './contrast.ts';
import { BASE_TOKENS, type BaseToken, TEXT_PAIRS, type Theme } from './tokens.ts';

/** The colours of a theme that is not a built-in one: every base token has a value. */
export interface Palette {
  id: string;
  base: Theme;
  tokens: Readonly<Record<BaseToken, string>>;
}

/** The theme in use: a built-in one by name, or the palette of a custom one. */
export type ThemeColours = Theme | Palette;

export function baseOf(theme: ThemeColours): Theme {
  return typeof theme === 'string' ? theme : theme.base;
}

export function tokensOf(theme: ThemeColours): Readonly<Record<BaseToken, string>> {
  return typeof theme === 'string' ? BASE_TOKENS[theme] : theme.tokens;
}

const STEPS = 50;

/** `colour`, or its first mix toward `target` (in steps of 2 %) that meets 4.5:1 against every one of `others`. */
export function towardReadable(colour: string, target: string, others: readonly string[]): string {
  const against = others.map(parseHex);
  let out = colour;
  for (let step = 0; step <= STEPS; step++) {
    if (step > 0) out = mixHex(colour, target, step / STEPS);
    const c = parseHex(out);
    if (against.every((o) => contrastRatio(c, o) >= AA_TEXT)) break;
  }
  return out;
}

const CHOSEN: ReadonlySet<BaseToken> = new Set<BaseToken>(['canvas', 'surface', 'surface-2', 'line', 'fg', 'muted']);

export function customPalette(theme: Pick<CustomTheme, 'id' | 'base' | 'colours'>): Palette {
  const { background, panel, line, text, secondaryText } = theme.colours;
  const tokens: Record<BaseToken, string> = {
    ...BASE_TOKENS[theme.base],
    canvas: background,
    surface: panel,
    'surface-2': raisedPanelColour(theme.base, theme.colours),
    line,
    fg: text,
    muted: secondaryText,
  };
  const backgrounds = new Set(TEXT_PAIRS.flatMap(([, on]) => on));
  for (const token of backgrounds) {
    if (!CHOSEN.has(token)) tokens[token] = towardReadable(tokens[token], panel, [text]);
  }
  for (const [token, on] of TEXT_PAIRS) {
    if (!CHOSEN.has(token)) tokens[token] = towardReadable(tokens[token], text, on.map((b) => tokens[b]));
  }
  return { id: theme.id, base: theme.base, tokens };
}

/** The tokens of a palette as CSS variables (`--color-<token>`). */
export function paletteVariables(palette: Palette): Record<string, string> {
  return Object.fromEntries(Object.entries(palette.tokens).map(([name, value]) => [`--color-${name}`, value]));
}

/** A palette inside one element: the preview of the theme editor. */
export function paletteStyle(palette: Palette): CSSProperties {
  return { ...paletteVariables(palette), colorScheme: palette.base } as CSSProperties;
}

/** The five base colours a new theme starts with: those of its built-in base. */
export function startColours(base: Theme): CustomTheme['colours'] {
  const t = BASE_TOKENS[base];
  return {
    background: t.canvas.toLowerCase(),
    panel: t.surface.toLowerCase(),
    line: t.line.toLowerCase(),
    text: t.fg.toLowerCase(),
    secondaryText: t.muted.toLowerCase(),
  };
}
