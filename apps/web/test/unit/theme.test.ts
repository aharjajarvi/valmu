// § 12.5 Themes (unit part), T-009 C3: token contrast in both themes, and no colour value
// outside the token file. The rendered page is checked by e2e/theme.spec.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CustomThemeColours, DEFAULT_ACCENT_COLOUR, DEFAULT_TAG_COLOUR, themeContrastProblems } from '@valmu/schema';
import { ACCENT_SURFACES, accentVariant, accentVariants, checkAccent, fallbackAccentCssRules, minContrast } from '../../src/theme/accent.ts';
import { AA_TEXT, composite, contrastRatio, mixHex, parseHex } from '../../src/theme/contrast.ts';
import { customPalette, paletteVariables, startColours } from '../../src/theme/custom.ts';
import { ACCENT_SUGGESTIONS, BASE_TOKENS, type BaseToken, FALLBACK_ACCENT, TEXT_PAIRS, THEMES, themeCssRules, TOKEN_NAMES } from '../../src/theme/tokens.ts';

const SRC = path.resolve(import.meta.dirname, '..', '..', 'src');
const TOKEN_FILE = path.join(SRC, 'theme', 'tokens.ts');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

describe('the contrast calculation', () => {
  it('gives the WCAG values for known pairs', () => {
    expect(contrastRatio(parseHex('#000000'), parseHex('#FFFFFF'))).toBeCloseTo(21, 5);
    expect(contrastRatio(parseHex('#777777'), parseHex('#FFFFFF'))).toBeCloseTo(4.48, 2);
    expect(contrastRatio(parseHex('#FFF'), parseHex('#FFFFFF'))).toBe(1);
  });

  it('composites a transparent colour over its background', () => {
    expect(composite(parseHex('#00000080'), parseHex('#FFFFFF')).r).toBeCloseTo(127, 0);
  });
});

describe('§ 6.2 text meets 4.5:1 in both themes', () => {
  const pairs = TEXT_PAIRS.flatMap(([fg, bgs]) => bgs.map((bg) => [fg, bg] as const));

  for (const theme of THEMES) {
    const tokens: Record<string, string> = BASE_TOKENS[theme];
    it.each(pairs)(`${theme}: %s on %s`, (fg, bg) => {
      expect(contrastRatio(parseHex(tokens[fg] as string), parseHex(tokens[bg] as string))).toBeGreaterThanOrEqual(AA_TEXT);
    });

    it(`${theme}: the variant of every suggested colour and of the default, as text on every surface, and text on it`, () => {
      for (const colour of [...ACCENT_SUGGESTIONS, FALLBACK_ACCENT]) {
        const v = accentVariant(colour, theme);
        for (const bg of ACCENT_SURFACES) {
          expect(contrastRatio(parseHex(v.accent), parseHex(tokens[bg] as string)), `${colour} on ${bg}`).toBeGreaterThanOrEqual(AA_TEXT);
        }
        expect(contrastRatio(parseHex(v.onAccent), parseHex(v.accent))).toBeGreaterThanOrEqual(AA_TEXT);
      }
    });
  }
});

describe('the tokens', () => {
  it('define every token in both themes', () => {
    expect(Object.keys(BASE_TOKENS.dark).sort()).toEqual(Object.keys(BASE_TOKENS.light).sort());
  });

  it('become CSS variables for light and dark, the fallback accent included', () => {
    const rules = themeCssRules(fallbackAccentCssRules());
    for (const name of TOKEN_NAMES) {
      expect(Object.values(rules).some((r) => r[`--color-${name}`] !== undefined)).toBe(true);
    }
    expect(rules[':root.dark']?.['color-scheme']).toBe('dark');
  });
});

describe('§ 6.2 workspace accent colours (T-033)', () => {
  // Every colour of a 16-step grid of the RGB cube (4 913 colours), in both themes.
  const grid: string[] = [];
  for (let r = 0; r <= 255; r += 16) for (let g = 0; g <= 255; g += 16) for (let b = 0; b <= 255; b += 16) {
    grid.push(`#${[r, g, b].map((v) => Math.min(255, v).toString(16).padStart(2, '0')).join('')}`);
  }

  it('derives a light and a dark variant of any colour that meet 4.5:1 on every surface, with text on it that meets 4.5:1', () => {
    expect(grid.length).toBeGreaterThan(4000);
    for (const colour of grid) {
      const variants = accentVariants(colour);
      for (const theme of THEMES) {
        const v = variants[theme];
        expect(minContrast(v.accent, theme), `${colour} ${theme}`).toBeGreaterThanOrEqual(AA_TEXT);
        expect(contrastRatio(parseHex(v.onAccent), parseHex(v.accent)), `${colour} ${theme} text`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
  });

  it('keeps a colour that meets 4.5:1 in the light theme as its light variant', () => {
    expect(accentVariant('#3b6ea5', 'light').accent).toBe('#3b6ea5');
    expect(accentVariant('#1d5fd6', 'light').accent).toBe('#1d5fd6');
  });

  it('the picker accepts a colour that meets 4.5:1 in light as it is, and refuses one that does not', () => {
    // Seeded colours of the test kit: two of them are too light for text on a light surface.
    for (const colour of ['#3b6ea5', '#c0392b', '#8e44ad']) expect(checkAccent(colour).ok, colour).toBe(true);
    for (const colour of ['#f1c40f', '#27ae60', '#777777', '#ffffff']) {
      const check = checkAccent(colour);
      expect(check.ok, colour).toBe(false);
      expect(check.light).toBeLessThan(AA_TEXT);
      expect(check.dark).toBeGreaterThanOrEqual(AA_TEXT);
    }
    for (const colour of ACCENT_SUGGESTIONS) expect(checkAccent(colour).ok, colour).toBe(true);
  });

  it('the fallback accent is the default accent colour of a new workspace', () => {
    expect(FALLBACK_ACCENT.toLowerCase()).toBe(DEFAULT_ACCENT_COLOUR);
  });
});

describe('§ 6.2 custom themes (T-067)', () => {
  // A grid of base colours, most of them far from the built-in themes (trap T1).
  const COLOURS = ['#000000', '#ffffff', '#808080', '#101418', '#f5f0e0', '#002b36', '#fdf6e3', '#7a1f1f', '#ffd0d0', '#1f7a3a', '#c8ffd8', '#1f2f7a', '#d0d8ff', '#ffee00', '#5b2a86'];
  const accepted: { base: 'light' | 'dark'; colours: CustomThemeColours }[] = [];
  let refused = 0;
  for (const base of THEMES) for (const background of COLOURS) for (const panel of COLOURS) for (const text of COLOURS) for (const share of [0, 0.25]) {
    const colours = { background, panel, line: '#888888', text, secondaryText: mixHex(text, panel, share) };
    if (themeContrastProblems(base, colours).length > 0) refused++;
    else accepted.push({ base, colours });
  }

  it('C3: refuses a theme whose text or secondary text is below 4.5:1 on a background, and names the pair and its ratio', () => {
    expect(refused).toBeGreaterThan(1000);
    for (const base of THEMES) expect(themeContrastProblems(base, startColours(base))).toEqual([]);
    const light = startColours('light');
    expect(themeContrastProblems('light', { ...light, secondaryText: '#777777' }).map((p) => [p.text, p.on, Number(p.ratio.toFixed(2))])).toEqual([
      ['secondaryText', 'background', 4.14],
      ['secondaryText', 'panel', 4.48],
      ['secondaryText', 'raisedPanel', 3.89],
    ]);
    const dark = themeContrastProblems('light', { ...light, background: '#14181f' });
    expect(dark.map((p) => [p.text, p.on])).toEqual([['text', 'background'], ['secondaryText', 'background']]);
  });

  it('C4, T1: every accepted theme meets 4.5:1 on every text pair and for accent and tag variants, also where a derived colour had to change', () => {
    expect(accepted.length).toBeGreaterThan(1000);
    const low: string[] = [];
    let changed = 0;
    for (const theme of accepted) {
      const palette = customPalette({ id: 'x', ...theme });
      const ratio = (a: string, b: string) => contrastRatio(parseHex(a), parseHex(b));
      for (const [text, on] of TEXT_PAIRS) {
        for (const bg of on) if (ratio(palette.tokens[text], palette.tokens[bg]) < AA_TEXT) low.push(`${JSON.stringify(theme)}: ${text} on ${bg}`);
      }
      for (const colour of [...ACCENT_SUGGESTIONS, DEFAULT_TAG_COLOUR, '#f1c40f', '#ffffff', '#000000']) {
        const v = accentVariant(colour, palette);
        if (minContrast(v.accent, palette) < AA_TEXT || ratio(v.onAccent, v.accent) < AA_TEXT) low.push(`${JSON.stringify(theme)}: accent ${colour}`);
      }
      const derived = TEXT_PAIRS.flatMap(([text, on]) => [text, ...on]).filter((t) => !['canvas', 'surface', 'surface-2', 'fg', 'muted'].includes(t));
      if (derived.some((t: BaseToken) => palette.tokens[t] !== BASE_TOKENS[theme.base][t])) changed++;
    }
    expect(low.slice(0, 10)).toEqual([]);
    expect(changed).toBeGreaterThan(1000);
  });

  it('a new theme starts as its base: every derived text and background keeps the built-in value', () => {
    for (const base of THEMES) {
      const { tokens } = customPalette({ id: 'x', base, colours: startColours(base) });
      for (const name of Object.keys(tokens) as BaseToken[]) {
        // The raised panel is mixed from the chosen colours; the built-in one is a colour of its own.
        if (name !== 'surface-2') expect(tokens[name].toLowerCase(), `${base} ${name}`).toBe(BASE_TOKENS[base][name].toLowerCase());
      }
    }
  });

  it('gives a CSS variable to every token except the accent', () => {
    const names = Object.keys(paletteVariables(customPalette({ id: 'x', base: 'dark', colours: startColours('dark') })));
    expect(names.sort()).toEqual(TOKEN_NAMES.filter((n) => n !== 'accent' && n !== 'on-accent').map((n) => `--color-${n}`).sort());
  });
});

describe('§ 12.5 Themes: no element has a hard-coded colour', () => {
  // A colour value anywhere in the client source except the token file fails, as does a
  // Tailwind arbitrary colour (`bg-[#fff]`). Tailwind's own palette is switched off in
  // tailwind.config.ts, so `text-red-500` produces no CSS at all.
  const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(|-\[(?:#|rgb|hsl|color)/;

  it('the client source writes colours only in src/theme/tokens.ts', () => {
    const offenders: string[] = [];
    for (const file of [...files(SRC), path.resolve(SRC, '..', 'index.html')]) {
      if (file === TOKEN_FILE) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (COLOUR.test(line)) offenders.push(`${path.relative(SRC, file)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
