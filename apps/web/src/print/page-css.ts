// The page rules of a print layout (task T-031; spec UC29 "Layouts are A4, always light theme, with a
// header (workspace, project, date) and page numbers"; § 6.2 "Print layouts and PDF are always light").
// Pure functions: the open layout puts their text into one `<style>` element (PrintView.tsx).
//
// The header and the page numbers are CSS page-margin boxes (`@top-left`, `@top-right`,
// `@bottom-center` inside `@page`, CSS Paged Media Level 3). They are part of the page's own style
// sheet, so they are in every print of the page, also from the browser's own print dialog; the
// header and footer templates of Playwright's `page.pdf()` are not. The end-to-end test reads them
// back from a real PDF of headless Chromium (e2e/print.spec.ts).
import type { CSSProperties } from 'react';
import { accentVariant, safeColour } from '../theme/accent.ts';
import { BASE_TOKENS } from '../theme/tokens.ts';

/** A4 portrait. The margins hold the header and the page numbers. */
export const PAGE_SIZE = 'A4 portrait';
export const PAGE_MARGIN = { top: '18mm', right: '14mm', bottom: '16mm', left: '14mm' } as const;

/** The sans-serif family of the client (`fontFamily.sans` of apps/web/tailwind.config.ts): the margin boxes do not inherit the body's font. */
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** `text` as a CSS string literal: quotes, backslashes and line breaks escaped, control characters dropped. */
export function cssString(text: string): string {
  let out = '"';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '"' || ch === '\\') out += `\\${ch}`;
    else if (ch === '\n' || ch === '\r' || ch === '\t') out += ' ';
    else if (code < 0x20 || code === 0x7f) continue;
    else out += ch;
  }
  return `${out}"`;
}

/**
 * The `content` value of the page-number box. `template` is the translated text with the two
 * markers `pageMarker` and `pagesMarker` where the numbers go ("Sivu ⟨page⟩ / ⟨pages⟩").
 */
export function pageNumberContent(template: string, pageMarker: string, pagesMarker: string): string {
  const parts: string[] = [];
  let rest = template;
  while (rest.length > 0) {
    const p = rest.indexOf(pageMarker);
    const q = rest.indexOf(pagesMarker);
    const next = [p, q].filter((i) => i >= 0).sort((a, b) => a - b)[0];
    if (next === undefined) {
      parts.push(cssString(rest));
      break;
    }
    if (next > 0) parts.push(cssString(rest.slice(0, next)));
    const isPage = next === p;
    parts.push(isPage ? 'counter(page)' : 'counter(pages)');
    rest = rest.slice(next + (isPage ? pageMarker : pagesMarker).length);
  }
  return parts.length > 0 ? parts.join(' ') : '""';
}

/** The light theme's colour variables, with the accent of `accentColour` in its light variant. */
export function lightVariables(accentColour: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(BASE_TOKENS.light)) vars[`--color-${name}`] = value;
  const accent = accentVariant(safeColour(accentColour), 'light');
  vars['--color-accent'] = accent.accent;
  vars['--color-on-accent'] = accent.onAccent;
  return vars;
}

/** The light variables as the inline style of the layout's root: the preview on the screen is light too. */
export function lightStyle(accentColour: string): CSSProperties {
  return { ...lightVariables(accentColour), colorScheme: 'light' } as CSSProperties;
}

export interface PageCssInput {
  /** Left of the header: the workspace, and the project when there is one. */
  header: string;
  /** Right of the header: the date. */
  date: string;
  /** The `content` value of the page numbers (`pageNumberContent`). */
  pageNumbers: string;
  accentColour: string;
}

/**
 * The style sheet of an open print layout: the page box, its margin boxes, and, in print media,
 * the light theme on the whole document even while the app is dark (the dark variables live on
 * `:root.dark`; the accent is an inline style on `<html>`, hence `!important`).
 */
export function printPageCss(input: PageCssInput): string {
  const light = Object.entries(lightVariables(input.accentColour))
    .map(([name, value]) => `${name}: ${value} !important;`)
    .join(' ');
  const box = `font-family: ${SANS}; font-size: 8pt; color: ${BASE_TOKENS.light.muted};`;
  const m = PAGE_MARGIN;
  return [
    `@page { size: ${PAGE_SIZE}; margin: ${m.top} ${m.right} ${m.bottom} ${m.left};`,
    `  @top-left { content: ${cssString(input.header)}; ${box} vertical-align: bottom; text-align: left; }`,
    `  @top-right { content: ${cssString(input.date)}; ${box} vertical-align: bottom; text-align: right; }`,
    `  @bottom-center { content: ${input.pageNumbers}; ${box} vertical-align: top; }`,
    '}',
    `@media print { :root, :root.dark { ${light} color-scheme: light !important; } }`,
  ].join('\n');
}
