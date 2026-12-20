// Workspace accent colours (spec § 3.1, § 6.2; task T-033). A workspace stores one free colour
// `#rrggbb` (D-028). The client turns it into a light and a dark variant that meet WCAG AA
// (4.5:1) as text on every surface the accent is drawn on, and picks the text colour on an
// accent fill. Both variants become the `accent` and `on-accent` theme tokens (CSS variables):
// on `<html>` for the active workspace, and on one element (a colour dot, a preview) for another
// workspace. No colour value is written here: every colour is a token of tokens.ts or is
// computed from the stored colour.
//
// The colour picker refuses a colour that does not meet 4.5:1 in the light theme as it is
// (`checkAccent`); the dark variant is always derived. A stored colour that fails (made through
// the API, or copied in with a workspace folder) is still shown with derived variants that pass.
import type { CSSProperties } from 'react';
import { AA_TEXT, contrastRatio, parseHex, type Rgba } from './contrast.ts';
import { BASE_TOKENS, FALLBACK_ACCENT, type Theme, THEMES } from './tokens.ts';

/** The tokens the accent is drawn on as text. */
export const ACCENT_SURFACES = ['canvas', 'surface', 'surface-2'] as const;

export interface AccentPair {
  /** The accent as text and as a fill. */
  accent: string;
  /** Text on an accent fill. */
  onAccent: string;
}

export type AccentVariants = Readonly<Record<Theme, AccentPair>>;

const STEPS = 50;

function surfaces(theme: Theme): Rgba[] {
  return ACCENT_SURFACES.map((name) => parseHex(BASE_TOKENS[theme][name]));
}

/** The lowest contrast of `colour` against the accent surfaces of `theme`. */
export function minContrast(colour: string, theme: Theme): number {
  const c = parseHex(colour);
  return Math.min(...surfaces(theme).map((s) => contrastRatio(c, s)));
}

function toHex(c: Rgba): string {
  const part = (v: number): string => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${part(c.r)}${part(c.g)}${part(c.b)}`;
}

function mix(a: Rgba, b: Rgba, share: number): Rgba {
  return { r: a.r + (b.r - a.r) * share, g: a.g + (b.g - a.g) * share, b: a.b + (b.b - a.b) * share, a: 1 };
}

/**
 * The variant of `colour` for `theme`: the colour itself when it meets 4.5:1 on every accent
 * surface, otherwise the first mix toward the theme's `fg` token (in steps of 2 %) that does.
 * `fg` meets 4.5:1 on those surfaces (theme unit test), so a variant always exists.
 */
export function accentVariant(colour: string, theme: Theme): AccentPair {
  const base = parseHex(colour);
  const target = parseHex(BASE_TOKENS[theme].fg);
  let accent = toHex(base);
  for (let step = 0; step <= STEPS; step++) {
    accent = toHex(mix(base, target, step / STEPS));
    if (minContrast(accent, theme) >= AA_TEXT) break;
  }
  // Text on the accent: the lightest surface in light, the darkest in dark. The accent meets
  // 4.5:1 against every surface, so it meets it against this one too.
  const onAccent = theme === 'light' ? BASE_TOKENS.light.surface : BASE_TOKENS.dark.canvas;
  return { accent, onAccent: onAccent.toLowerCase() };
}

export function accentVariants(colour: string): AccentVariants {
  return { light: accentVariant(colour, 'light'), dark: accentVariant(colour, 'dark') };
}

/** A colour the stored value cannot be parsed as falls back to the default accent. */
export function safeColour(colour: string | null | undefined): string {
  return colour && /^#[0-9a-f]{6}$/i.test(colour) ? colour.toLowerCase() : FALLBACK_ACCENT.toLowerCase();
}

export interface AccentCheck {
  /** Lowest contrast of the colour as chosen, in the light theme. */
  light: number;
  /** Lowest contrast of the derived dark variant. */
  dark: number;
  /** The picker accepts the colour: it meets 4.5:1 in the light theme as it is. */
  ok: boolean;
  variants: AccentVariants;
}

/** What the colour picker shows and whether it accepts the colour (spec § 6.2). */
export function checkAccent(colour: string): AccentCheck {
  const variants = accentVariants(colour);
  const light = minContrast(colour, 'light');
  return { light, dark: minContrast(variants.dark.accent, 'dark'), ok: light >= AA_TEXT, variants };
}

/** CSS variables that make `accent` and `on-accent` the variant of `colour` inside one element. */
export function accentStyle(colour: string, theme: Theme): CSSProperties {
  const v = accentVariant(safeColour(colour), theme);
  return { '--color-accent': v.accent, '--color-on-accent': v.onAccent } as CSSProperties;
}

/** The accent CSS rules before a workspace is known (the first start): the fallback accent. */
export function fallbackAccentCssRules(): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const theme of THEMES) {
    const v = accentVariant(FALLBACK_ACCENT, theme);
    out[theme === 'light' ? ':root' : ':root.dark'] = { '--color-accent': v.accent, '--color-on-accent': v.onAccent };
  }
  return out;
}
