// The page rules of the print layouts (task T-031; spec UC29, § 6.2): the header and page-number
// texts as CSS strings, A4, and the light theme in print media. The rendered layouts and a real PDF
// are checked by e2e/print.spec.ts.
import { describe, expect, it } from 'vitest';
import { FALLBACK_ACCENT, BASE_TOKENS } from '../../src/theme/tokens.ts';
import { accentVariant } from '../../src/theme/accent.ts';
import { cssString, lightVariables, pageNumberContent, printPageCss } from '../../src/print/page-css.ts';

describe('cssString', () => {
  it('quotes a text and escapes what would end or break the string', () => {
    expect(cssString('Työ · Covec-linja')).toBe('"Työ · Covec-linja"');
    expect(cssString('Energiamittaus "Ö" 🔌')).toBe('"Energiamittaus \\"Ö\\" 🔌"');
    expect(cssString('a\\b')).toBe('"a\\\\b"');
    expect(cssString('rivi\nrivi\tx')).toBe('"rivi rivi x"');
    expect(cssString(`x${String.fromCharCode(0)}y${String.fromCharCode(0x7f)}`)).toBe('"xy"');
  });

  it('cannot close the rule it is in', () => {
    const hostile = '"; } body { display: none } @page { @top-left { content: "';
    const css = printPageCss({ header: hostile, date: '1.1.2026', pageNumbers: '""', accentColour: FALLBACK_ACCENT });
    // The text stays inside one string: no unescaped quote between its first and last character.
    const quoted = cssString(hostile);
    expect(css).toContain(`content: ${quoted};`);
    expect(quoted.slice(1, -1).replace(/\\"/g, '')).not.toContain('"');
  });
});

describe('pageNumberContent', () => {
  const P = '\u0001page\u0001';
  const N = '\u0001pages\u0001';

  it('puts the page counters where the translation has the numbers', () => {
    expect(pageNumberContent(`Sivu ${P} / ${N}`, P, N)).toBe('"Sivu " counter(page) " / " counter(pages)');
    expect(pageNumberContent(`Page ${P} of ${N}`, P, N)).toBe('"Page " counter(page) " of " counter(pages)');
    expect(pageNumberContent(`${N}:${P}`, P, N)).toBe('counter(pages) ":" counter(page)');
    expect(pageNumberContent('', P, N)).toBe('""');
  });
});

describe('printPageCss', () => {
  const css = printPageCss({ header: 'Työ · Covec-linja', date: '14.11.2026', pageNumbers: '"Sivu " counter(page)', accentColour: '#1D5FD6' });

  it('is an A4 page with the header and the page numbers in its margin boxes', () => {
    expect(css).toMatch(/@page \{ size: A4 portrait; margin: 18mm 14mm 16mm 14mm;/);
    expect(css).toMatch(/@top-left \{ content: "Työ · Covec-linja";/);
    expect(css).toMatch(/@top-right \{ content: "14\.11\.2026";/);
    expect(css).toMatch(/@bottom-center \{ content: "Sivu " counter\(page\);/);
  });

  it('makes the whole document light in print media, also under :root.dark, with the light accent', () => {
    const print = /@media print \{ :root, :root\.dark \{ (.*) \} \}/.exec(css)?.[1] ?? '';
    for (const [name, value] of Object.entries(BASE_TOKENS.light)) expect(print).toContain(`--color-${name}: ${value} !important;`);
    expect(print).toContain(`--color-accent: ${accentVariant('#1D5FD6', 'light').accent} !important;`);
    expect(print).toContain('color-scheme: light !important;');
    expect(print).not.toContain(BASE_TOKENS.dark.canvas);
  });

  it('gives every light token and the accent pair as variables', () => {
    const vars = lightVariables(FALLBACK_ACCENT);
    expect(Object.keys(vars)).toHaveLength(Object.keys(BASE_TOKENS.light).length + 2);
    expect(vars['--color-canvas']).toBe(BASE_TOKENS.light.canvas);
    expect(vars['--color-on-accent']).toBe(accentVariant(FALLBACK_ACCENT, 'light').onAccent);
  });
});
