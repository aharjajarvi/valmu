// WCAG 2.x contrast ratio (own implementation; `axe-core` is MPL-2.0, outside the approved
// licences of D-022). Used by the theme unit test and, later, by the accent colour picker,
// which refuses combinations below AA (spec § 6.2).

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** WCAG AA minimum for normal text (spec § 6.2). */
export const AA_TEXT = 4.5;

/** Parses `#RGB`, `#RRGGBB` or `#RRGGBBAA`. */
export function parseHex(hex: string): Rgba {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex);
  if (!m?.[1]) throw new Error(`not a hex colour: ${hex}`);
  let digits = m[1];
  if (digits.length === 3) digits = [...digits].map((d) => d + d).join('');
  const part = (i: number): number => Number.parseInt(digits.slice(i, i + 2), 16);
  return { r: part(0), g: part(2), b: part(4), a: digits.length === 8 ? part(6) / 255 : 1 };
}

/** `top` drawn over an opaque `bottom`. */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const mix = (t: number, b: number): number => t * top.a + b * (1 - top.a);
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(c: Rgba): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** Contrast ratio of two opaque colours, from 1 to 21. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
