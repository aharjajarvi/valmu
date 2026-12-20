// The fonts that e2e/screenshot-fonts.css pins for the screenshot baselines (T-018 L31, S1, S2, F3),
// checked inside Chromium before an image is compared. A missing face, or a page whose text does not
// use the pinned family, would not stop the screenshot: the browser draws another font, and the test
// then fails, or a new baseline is written, with the wrong letters. These checks name the element and
// the font instead.
//
// Two checks:
// - `expectScreenshotFonts`, on a blank page of its own: each pinned face is installed, and text of the
//   pinned family at weights 400 and 700 is drawn with that face.
// - `expectPageFonts`, on the photographed page after `applyScreenshotFonts`: for real elements, the
//   font Chromium actually drew their text with (DevTools protocol `CSS.getPlatformFontsForNode`) is
//   the pinned family, and an element of weight 600 or more uses a bold face. CI run 43501653605
//   passed the first check while the shell was drawn with the app's `system-ui` (T-018 F3).
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { expect } from './fixtures.ts';

/** The stylesheet that pins the fonts; its rules apply under `<html data-screenshot-fonts="<platform>">`. */
export const SCREENSHOT_FONTS_CSS = path.join(import.meta.dirname, 'screenshot-fonts.css');

interface PinnedFamily {
  /** The family name in screenshot-fonts.css. */
  family: string;
  /** Proportional text or monospace text (`.font-mono`, `code`, `kbd`, `samp`, `pre`). */
  kind: 'sans' | 'mono';
  /** Full names of the regular and the bold face, as `local()` finds them. */
  regular: string;
  bold: string;
  /** A generic family that draws differently, used as the fallback of the width check. */
  other: 'serif' | 'monospace';
}

/** The fonts of e2e/screenshot-fonts.css per platform. Keep the two files in step. */
export const PINNED_FONTS: Partial<Record<NodeJS.Platform, PinnedFamily[]>> = {
  win32: [
    { family: 'Segoe UI', kind: 'sans', regular: 'Segoe UI', bold: 'Segoe UI Bold', other: 'monospace' },
    { family: 'Consolas', kind: 'mono', regular: 'Consolas', bold: 'Consolas Bold', other: 'serif' },
  ],
  linux: [
    { family: 'Liberation Sans', kind: 'sans', regular: 'Liberation Sans', bold: 'Liberation Sans Bold', other: 'monospace' },
    { family: 'Liberation Mono', kind: 'mono', regular: 'Liberation Mono', bold: 'Liberation Mono Bold', other: 'serif' },
  ],
};

/** A PostScript name of a bold face: `LiberationSans-Bold`, `SegoeUI-Bold`, `SegoeUI-Semibold`. */
const BOLD_FACE = /bold|black|heavy|demi/i;

/**
 * Fails with the name of each pinned face that Chromium cannot find, and of each family whose regular
 * or bold text is not drawn with that face. Platforms without baselines (macOS) have nothing to check.
 * It runs on a blank page of its own: faces loaded into the page being photographed changed 8 pixels
 * of the Windows image.
 */
export async function expectScreenshotFonts(context: BrowserContext, platform: NodeJS.Platform = process.platform): Promise<void> {
  const families = PINNED_FONTS[platform];
  if (!families) return;
  const page = await context.newPage();
  try {
    await checkOn(page, families, platform);
  } finally {
    await page.close();
  }
}

async function checkOn(page: Page, families: PinnedFamily[], platform: NodeJS.Platform): Promise<void> {
  const problems = await page.evaluate(async (list: PinnedFamily[]) => {
    const found: string[] = [];
    const sample = 'Valmu Työ Overview 0123456789 åäö WMil';
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return ['no 2D canvas'];
    const width = (font: string) => {
      ctx.font = font;
      return ctx.measureText(sample).width;
    };
    for (const f of list) {
      const widths: Record<string, number> = {};
      for (const [weight, face] of [
        ['400', f.regular],
        ['700', f.bold],
      ] as const) {
        // The face itself, under a name of its own: `local()` loads it only when it is installed.
        const alias = `valmu-pinned-${weight}-${f.family.replace(/\W/g, '')}`;
        try {
          const loaded = await new FontFace(alias, `local("${face}")`).load();
          // `FontFaceSet.add` is missing from the DOM types this project compiles with.
          (document.fonts as unknown as { add(face: FontFace): void }).add(loaded);
        } catch {
          found.push(`${face}: not installed (local("${face}") does not load)`);
          continue;
        }
        const exact = width(`400 40px "${alias}"`);
        const drawn = width(`${weight} 40px "${f.family}", ${f.other}`);
        widths[weight] = drawn;
        // A relative tolerance: on Linux Chromium measures a face loaded with `local()` in whole
        // pixels and the same face found by its family name with fractions (CI run 43493103472:
        // 770.00 against 775.20, 912.00 against 912.15). A fallback font differs by far more.
        if (Math.abs(exact - drawn) > 0.015 * exact) found.push(`${f.family} at weight ${weight} is not drawn with ${face}: width ${drawn.toFixed(2)}, the face gives ${exact.toFixed(2)}`);
      }
      if (f.kind === 'sans' && widths['400'] !== undefined && widths['700'] !== undefined && widths['700'] <= widths['400']) {
        found.push(`${f.family}: bold text is not wider than regular text (${widths['700']} ≤ ${widths['400']}), so no bold face is drawn`);
      }
    }
    return found;
  }, families);
  expect(problems, `the fonts pinned by e2e/screenshot-fonts.css on ${platform} (install them, see docs/ENVIRONMENT.md § Test)`).toEqual([]);
}

/** Adds e2e/screenshot-fonts.css to the page and turns on its rules for `platform`. Nothing on a platform without pinned fonts. */
export async function applyScreenshotFonts(page: Page, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!PINNED_FONTS[platform]) return;
  await page.addStyleTag({ path: SCREENSHOT_FONTS_CSS });
  await page.evaluate((p) => document.documentElement.setAttribute('data-screenshot-fonts', p), platform);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** An element whose text must be drawn with a pinned family: a name for the message and a CSS selector. */
export interface FontProbe {
  name: string;
  selector: string;
  kind: PinnedFamily['kind'];
}

/**
 * Fails unless the text of every element of `probes` is drawn with the pinned family of its kind, with
 * a bold face when its computed `font-weight` is 600 or more and a regular face otherwise. The failure
 * message lists every element: its text, computed `font-family` and `font-weight`, and each font that
 * Chromium used for it, with its PostScript name and glyph count. Run it after `applyScreenshotFonts`.
 */
export async function expectPageFonts(page: Page, probes: readonly FontProbe[], platform: NodeJS.Platform = process.platform): Promise<void> {
  const families = PINNED_FONTS[platform];
  if (!families) return;
  const cdp = await page.context().newCDPSession(page);
  const lines: string[] = [];
  let failed = false;
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const marker = await page.evaluate(() => document.documentElement.getAttribute('data-screenshot-fonts'));
    lines.push(`<html data-screenshot-fonts="${marker ?? ''}">${marker === platform ? '' : `  WRONG: expected "${platform}" (applyScreenshotFonts not run?)`}`);
    if (marker !== platform) failed = true;
    for (const probe of probes) {
      const want = families.find((f) => f.kind === probe.kind);
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: probe.selector });
      if (!want || nodeId === 0) {
        failed = true;
        lines.push(`${probe.name} (${probe.selector}): WRONG: no such element`);
        continue;
      }
      const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', { nodeId });
      const style = (property: string) => computedStyle.find((p) => p.name === property)?.value ?? '?';
      const weight = Number(style('font-weight'));
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      const text = ((await page.locator(probe.selector).first().textContent()) ?? '').trim().slice(0, 30);
      const bold = weight >= 600;
      const wrong: string[] = [];
      if (fonts.length === 0) wrong.push('no font reported (no text?)');
      // Windows names the semibold face's family "Segoe UI Semibold"; its PostScript name is
      // `SegoeUI-Semibold`. A face of the family has a PostScript name `<family without spaces>` or
      // `<family without spaces>-<style>` (not `LiberationSansNarrow-Bold`).
      const ownFace = new RegExp(`^${want.family.replace(/\s/g, '')}(-|$)`);
      for (const f of fonts) {
        if (!f.familyName.startsWith(want.family) || !ownFace.test(f.postScriptName)) wrong.push(`drawn with ${f.familyName} (${f.postScriptName}), not ${want.family}`);
        else if (bold && !BOLD_FACE.test(f.postScriptName)) wrong.push(`weight ${weight} drawn with the regular face ${f.postScriptName}`);
        else if (!bold && BOLD_FACE.test(f.postScriptName)) wrong.push(`weight ${weight} drawn with the bold face ${f.postScriptName}`);
      }
      if (wrong.length > 0) failed = true;
      const used = fonts.map((f) => `${f.familyName} (${f.postScriptName}${f.isCustomFont ? ', web font' : ''}) ${f.glyphCount} glyphs`).join(' + ');
      lines.push(`${probe.name} "${text}": font-family ${style('font-family')}; font-weight ${weight}; drawn with ${used || 'nothing'}${wrong.length > 0 ? `  WRONG: ${wrong.join('; ')}` : ''}`);
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
  expect(failed, `fonts of the page on ${platform}, as drawn (DevTools CSS.getPlatformFontsForNode):\n${lines.join('\n')}\n`).toBe(false);
}
