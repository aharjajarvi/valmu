// `npm run screenshots` (T-057): the screenshots of the README, taken again whenever the screens change.
// It starts an empty isolated instance on a fixed clock, creates the made-up demo workspace of
// scripts/screenshots-demo.ts through the app's HTTP API, and photographs the main screens in headless
// Chromium: English, light theme, one window size. The images are written to docs/images/.
//
// Options:
//   --check     compare the new images with docs/images/ instead of writing them there; exit 1 when one is
//               another screen or is missing (T-057 C2: "running the script again gives the same screens")
//   --out <dir> write the images into <dir> instead of docs/images/
//
// The images are first taken into test-results/screenshots/; they are copied to docs/images/ (or <dir>)
// only when every guard passed, so a failed run leaves the committed images as they are.
//
// Two images are the same screen when at most SAME_SCREEN.pixels pixels differ, each by at most
// SAME_SCREEN.delta in any colour channel. Chromium does not draw every page load alike to the byte: a
// rounded corner (of the tasks grid, of the meeting's attendee field and editor) comes out in one of two
// anti-aliased forms, up to 22 pixels that differ by 1 (T-057 L10), also with --disable-gpu,
// --disable-gpu-rasterization and --num-raster-threads=1. A changed screen differs by far more: the new
// switcher arrow of T-051, about 4 100 pixels by up to 169. A new image that is the same screen as the one
// there is not copied, so a run changes docs/images/ only where a screen changed.
//
// Guards, each of which stops the script with exit code 1:
// - the demo texts contain no name of the test seed (`SEED_*`, `WORKSPACE_NAMES` of the test kit);
// - the instance is empty before the demo is created (no workspace, first start);
// - each screen is photographed only after a named element of it shows the demo data, and the fonts are loaded;
// - no page text names the operating-system account (a new instance names its local user after it);
// - no browser console error, no page error, no request that leaves the instance;
// - each image is under 300 KB.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';
import * as testkit from '@valmu/testkit';
import { REPO_ROOT, startIsolatedInstance, WEB_DIST } from '@valmu/testkit';
import { applyScreenshotFonts } from '../e2e/screenshot-fonts.ts';
import {
  createDemoWorkspace,
  DEMO_EDITOR_TASK,
  DEMO_ME,
  DEMO_NOTE,
  DEMO_NOW,
  DEMO_PEOPLE,
  DEMO_PROJECTS,
  DEMO_SERIES,
  DEMO_TIME_ZONE,
  DEMO_VIEW,
  DEMO_WORKSPACE,
  type DemoWorkspace,
  demoTexts,
} from './screenshots-demo.ts';

const IMAGES = path.join(REPO_ROOT, 'docs', 'images');
/** Where each run takes its images first. */
const STAGE_DIR = path.join(REPO_ROOT, 'test-results', 'screenshots');
const VIEWPORT = { width: 1440, height: 900 };
const MAX_BYTES = 300 * 1024;
/** The most pixels, and the largest colour-channel difference, by which two images of the same screen may differ. */
const SAME_SCREEN = { pixels: 500, delta: 2 };
/** How long a screen may take to show its data. */
const READY_MS = 20_000;

function option(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

class GuardError extends Error {}

interface ImageDiff {
  /** Different width or height. */
  size: boolean;
  /** Pixels that differ in any channel. */
  pixels: number;
  /** The largest difference of one channel. */
  delta: number;
}

/** Compares two PNG files pixel by pixel in the browser (no PNG decoder in the dependencies). */
async function compareImages(page: Page, a: Buffer, b: Buffer): Promise<ImageDiff> {
  return page.evaluate(
    async (pngs) => {
      // A loop, not a named helper: tsx would wrap a named function in `__name`, which the page lacks.
      const images: ImageData[] = [];
      for (const base64 of pngs) {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no 2D canvas');
        ctx.drawImage(bitmap, 0, 0);
        images.push(ctx.getImageData(0, 0, bitmap.width, bitmap.height));
      }
      const [x, y] = images;
      if (!x || !y) throw new Error('two images expected');
      if (x.width !== y.width || x.height !== y.height) return { size: true, pixels: 0, delta: 0 };
      let pixels = 0;
      let delta = 0;
      for (let i = 0; i < x.data.length; i += 4) {
        let d = 0;
        for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs((x.data[i + c] ?? 0) - (y.data[i + c] ?? 0)));
        if (d > 0) pixels++;
        delta = Math.max(delta, d);
      }
      return { size: false, pixels, delta };
    },
    [a.toString('base64'), b.toString('base64')] as const,
  );
}

function sameScreen(d: ImageDiff): boolean {
  return !d.size && d.pixels <= SAME_SCREEN.pixels && d.delta <= SAME_SCREEN.delta;
}

function diffText(d: ImageDiff): string {
  return d.size ? 'another size' : d.pixels === 0 ? 'equal' : `${d.pixels} pixels differ, by at most ${d.delta}`;
}

/** Every text of the test seed's name exports: `SEED_*` and `WORKSPACE_NAMES`, nested values included. */
function seedNames(): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object' && !Buffer.isBuffer(value)) Object.values(value).forEach(walk);
  };
  for (const [name, value] of Object.entries(testkit)) {
    if ((name.startsWith('SEED_') && name !== 'SEED_MANIFEST') || name === 'WORKSPACE_NAMES') walk(value);
  }
  return out;
}

/** T-057 C1, trap T1: no demo text contains a name of the test seed (a name of 4 characters or more, ignoring case). */
function seedNamesInDemo(texts: readonly string[], names: readonly string[]): string[] {
  const found: string[] = [];
  for (const name of names) {
    const n = name.trim().toLowerCase();
    if (n.length < 4) continue;
    for (const t of texts) if (t.toLowerCase().includes(n)) found.push(`"${name}" in "${t.slice(0, 60)}"`);
  }
  return found;
}

interface Screen {
  /** The file name without `.png`. */
  name: string;
  /** Opens the screen and waits until it shows the demo data. */
  open(page: Page, demo: DemoWorkspace): Promise<void>;
}

const visible = { timeout: READY_MS };

const taskRow = (page: Page, title: string) =>
  page.getByTestId('task-row').filter({ has: page.getByTestId('task-row-title').getByText(title, { exact: true }) });

async function openProject(page: Page, demo: DemoWorkspace): Promise<void> {
  await page.goto(`/projects/${demo.projectId}/tasks`);
  const item = page.getByTestId('item-page');
  await expect(item).toContainText(DEMO_PROJECTS.pump, visible);
  await expect(taskRow(page, DEMO_EDITOR_TASK)).toBeVisible(visible);
  await expect(taskRow(page, 'Survey the dry well')).toBeVisible(visible);
}

/** The screens of T-057 § Design, in the order of the README. */
const SCREENS: Screen[] = [
  {
    name: 'overview',
    open: async (page) => {
      await page.goto('/');
      const screen = page.getByTestId('overview-screen');
      await expect(screen).toBeVisible(visible);
      await expect(page.getByTestId('overview-projects')).toContainText(DEMO_PROJECTS.coldStore, visible);
      await expect(screen).toContainText(DEMO_EDITOR_TASK, visible);
    },
  },
  { name: 'project', open: openProject },
  {
    name: 'tasks-grid',
    open: async (page, demo) => {
      await page.goto(`/tasks/views/${demo.viewId}`);
      await expect(page.getByTestId('view-current')).toContainText(DEMO_VIEW, visible);
      await expect(page.locator('.ag-row').filter({ hasText: DEMO_EDITOR_TASK })).toBeVisible(visible);
      await expect(page.getByTestId('grid-group-name').first()).toBeVisible(visible);
      await expect(page.locator('.ag-cell[col-id="due"]').filter({ hasText: '11 Mar 2026' })).toBeVisible(visible);
      await expect(page.locator('.ag-cell[col-id="tags"]').filter({ hasText: 'procurement' }).first()).toBeVisible(visible);
    },
  },
  {
    name: 'task-editor',
    open: async (page, demo) => {
      await openProject(page, demo);
      await taskRow(page, DEMO_EDITOR_TASK).getByTestId('task-row-title').click();
      const editor = page.getByTestId('editor-dialog').getByTestId('task-editor');
      await expect(editor.getByTestId('task-title')).toHaveValue(DEMO_EDITOR_TASK, visible);
      await expect(editor).toContainText('Option A curves received', visible);
    },
  },
  {
    name: 'note',
    open: async (page, demo) => {
      await page.goto(`/notes/${demo.noteId}`);
      const note = page.getByTestId('note-page');
      await expect(note).toBeVisible(visible);
      await expect(note.getByTestId('markdown-editor')).toContainText('Duty point', visible);
      await expect(note.getByTestId('markdown-editor')).toContainText(DEMO_PEOPLE.utility, visible);
      await expect(note).toContainText(DEMO_NOTE, visible);
    },
  },
  {
    name: 'meeting',
    open: async (page, demo) => {
      await page.goto(`/meetings/${demo.meetingId}`);
      const meeting = page.getByTestId('meeting-page');
      await expect(meeting).toContainText(DEMO_SERIES, visible);
      await expect(meeting).toContainText('Outline of the savings report', visible);
      await expect(meeting).toContainText('split-case pumps', visible);
      await expect(meeting).toContainText('Action items', visible);
    },
  },
  {
    name: 'calendar-week',
    open: async (page) => {
      await page.goto('/calendar');
      const screen = page.getByTestId('calendar-screen');
      await expect(screen).toBeVisible(visible);
      await page.getByTestId('calendar-view-week').click();
      await expect(screen).toHaveAttribute('data-view', 'week', visible);
      await expect(page.getByTestId('calendar-day').first()).toHaveAttribute('data-date', '2026-03-09', visible);
      await expect(page.getByTestId('calendar-task').filter({ hasText: DEMO_EDITOR_TASK })).toBeVisible(visible);
    },
  },
];

/** The checks of every page before it is photographed: language, theme, fonts, no account name. */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('lang', 'en', visible);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light', visible);
  await expect(page.getByTestId('workspace-header-name')).toHaveText(DEMO_WORKSPACE, visible);
  await applyScreenshotFonts(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // The pointer rests on the window's bottom right corner, so no row or button shows a hover state.
  await page.mouse.move(VIEWPORT.width - 1, VIEWPORT.height - 1);
  const account = userInfo().username.trim();
  if (account.length >= 3 && account !== DEMO_ME) {
    // Each text node, each field's value and each text attribute, one per line.
    const text = await page.evaluate(() => {
      const out: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) out.push(node.textContent ?? '');
      for (const el of Array.from(document.querySelectorAll('input, textarea'))) out.push((el as HTMLInputElement).value);
      for (const el of Array.from(document.querySelectorAll('[aria-label], [title], [placeholder]'))) {
        for (const attr of ['aria-label', 'title', 'placeholder']) out.push(el.getAttribute(attr) ?? '');
      }
      return out.join('\n');
    });
    if (new RegExp(`\\b${account.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) {
      throw new GuardError(`the page names the operating-system account "${account}"; the demo must rename everything named after it`);
    }
  }
}

async function main(): Promise<number> {
  const check = process.argv.includes('--check');
  const out = path.resolve(option('--out') ?? IMAGES);
  if (!existsSync(path.join(WEB_DIST, 'index.html'))) throw new GuardError(`no built client in ${WEB_DIST}: run npm run build:web (npm run screenshots does)`);

  const found = seedNamesInDemo(demoTexts(), seedNames());
  if (found.length > 0) throw new GuardError(`the demo data uses names of the test seed:\n  ${found.join('\n  ')}`);

  const instance = await startIsolatedInstance({
    empty: true,
    clock: DEMO_NOW,
    prefix: 'valmu-screenshots-',
    webDir: WEB_DIST,
    env: { VALMU_TEST_ROUTES: '1' },
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const me = (await (await instance.api('/api/me')).json()) as { firstStart?: boolean };
    const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces?: unknown[] };
    if (me.firstStart !== true || list.workspaces?.length !== 0) throw new GuardError('the instance is not empty: the screenshots would show other data');
    const demo = await createDemoWorkspace(instance);

    rmSync(STAGE_DIR, { recursive: true, force: true });
    mkdirSync(STAGE_DIR, { recursive: true });
    const context = await browser.newContext({
      baseURL: instance.url,
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      locale: 'en-GB',
      timezoneId: DEMO_TIME_ZONE,
      colorScheme: 'light',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const problems: string[] = [];
    const own = new URL(instance.url).host;
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.host === own || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
      problems.push(`blocked network request: ${url.href}`);
      return route.abort('blockedbyclient');
    });
    const sizes: string[] = [];
    for (const screen of SCREENS) {
      const page = await context.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') problems.push(`${screen.name}: browser console error: ${msg.text()}`);
      });
      page.on('pageerror', (err) => problems.push(`${screen.name}: page error: ${err.message}`));
      await page.clock.setFixedTime(new Date(DEMO_NOW));
      await screen.open(page, demo);
      await settle(page);
      const file = path.join(STAGE_DIR, `${screen.name}.png`);
      await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
      const bytes = statSync(file).size;
      sizes.push(`${screen.name}.png ${(bytes / 1024).toFixed(1)} KB`);
      if (bytes >= MAX_BYTES) problems.push(`${screen.name}.png is ${bytes} bytes, over the limit of ${MAX_BYTES}`);
      await page.close();
    }
    await context.close();
    const serverErrors = instance.log.filter(testkit.isErrorLine).map((l) => l.text);
    problems.push(...serverErrors.map((t) => `server error line: ${t}`));
    if (problems.length > 0) throw new GuardError(problems.join('\n'));
    console.log(`screenshots: ${SCREENS.length} images taken\n  ${sizes.join('\n  ')}`);

    // Each new image against the one in the target folder (docs/images/ for --check).
    const target = check ? IMAGES : out;
    const comparePage = await browser.newPage();
    const changed: string[] = [];
    const lines: string[] = [];
    for (const screen of SCREENS) {
      const name = `${screen.name}.png`;
      const there = path.join(target, name);
      if (!existsSync(there)) {
        changed.push(name);
        lines.push(`${name}: new`);
        continue;
      }
      const d = await compareImages(comparePage, readFileSync(there), readFileSync(path.join(STAGE_DIR, name)));
      if (!sameScreen(d)) changed.push(name);
      lines.push(`${name}: ${diffText(d)}${sameScreen(d) ? '' : ', another screen'}`);
    }
    await comparePage.close();
    const where = path.relative(REPO_ROOT, target);
    if (check) {
      if (changed.length > 0) {
        console.error(`screenshots check: FAILED against ${where}\n  ${lines.join('\n  ')}\nThe new images are in ${path.relative(REPO_ROOT, STAGE_DIR)}.`);
        return 1;
      }
      console.log(`screenshots check: every image is the same screen as in ${where}\n  ${lines.join('\n  ')}`);
    } else {
      mkdirSync(out, { recursive: true });
      for (const name of changed) copyFileSync(path.join(STAGE_DIR, name), path.join(out, name));
      console.log(`screenshots: ${changed.length} of ${SCREENS.length} written to ${where}\n  ${lines.join('\n  ')}`);
    }
    return 0;
  } finally {
    await browser.close();
    await instance.stop();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof GuardError ? `screenshots: ${err.message}` : err);
    process.exit(1);
  },
);
