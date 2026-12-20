// § 12.5 Themes (unit part), T-009 C3: token contrast in both themes, and no colour value
// outside the token file. The rendered page is checked by e2e/theme.spec.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCENT_COLOUR } from '@valmu/schema';
import { ACCENT_SURFACES, accentVariant, accentVariants, checkAccent, fallbackAccentCssRules, minContrast } from '../../src/theme/accent.ts';
import { AA_TEXT, composite, contrastRatio, parseHex } from '../../src/theme/contrast.ts';
import { ACCENT_SUGGESTIONS, BASE_TOKENS, FALLBACK_ACCENT, THEMES, themeCssRules, TOKEN_NAMES } from '../../src/theme/tokens.ts';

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
  const textOn = (fg: string, bgs: string[]) => bgs.map((bg) => [fg, bg] as const);
  const pairs = [
    ...textOn('fg', ['canvas', 'surface', 'surface-2']),
    ...textOn('muted', ['canvas', 'surface', 'surface-2']),
    ...textOn('danger', ['canvas', 'surface', 'danger-bg']),
    ...textOn('warn', ['canvas', 'surface', 'warn-bg']),
    ...textOn('ok', ['canvas', 'surface']),
    // T-028: a matched range of a search result.
    ...textOn('fg', ['mark']),
    // T-027: the diff of the History panel.
    ...textOn('fg', ['diff-del-line', 'diff-del-word', 'diff-add-line', 'diff-add-word']),
    // T-015: code highlighting of the editor, on every surface a code block can sit on.
    ...['code-keyword', 'code-string', 'code-number', 'code-comment', 'code-title'].flatMap((token) => textOn(token, ['canvas', 'surface', 'surface-2'])),
  ];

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
