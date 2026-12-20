// Shared data for the shell end-to-end tests (T-009): the messages of both languages, the
// screens of the navigation and the theme token names, from the client source.
import { expect, type Page } from '@playwright/test';
import { WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { type Language, MESSAGES } from '@valmu/i18n';
import { NAV_SCREENS, SCREENS, type ScreenDef } from '../apps/web/src/shell/screens.ts';
import { ACCENT_SURFACES } from '../apps/web/src/theme/accent.ts';
import { ACTIVE_WORKSPACE_STORAGE_KEY } from '../apps/web/src/workspace/selection.ts';
import { ACCENT_TOKENS, TOKEN_NAMES } from '../apps/web/src/theme/tokens.ts';
import { type ColourAudit, auditColours } from './colour-audit.ts';

export { MESSAGES, NAV_SCREENS, SCREENS, TOKEN_NAMES };

/** Messages of `language` that the other language writes differently (and have no placeholder). */
export function onlyIn(language: Language): string[] {
  const other = language === 'fi' ? MESSAGES.en : MESSAGES.fi;
  const otherValues = new Set<string>(Object.values(other));
  return Object.values(MESSAGES[language]).filter((v) => !otherValues.has(v) && !/\{\w+\}/.test(v));
}

/** Every visible text node and text attribute on the page, trimmed. */
export async function visibleTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      const parent = node.parentElement;
      if (text && parent && parent.getClientRects().length > 0) out.push(text);
    }
    for (const el of Array.from(document.querySelectorAll('[aria-label],[title],[placeholder]'))) {
      for (const attr of ['aria-label', 'title', 'placeholder']) {
        const value = el.getAttribute(attr);
        if (value) out.push(value.trim());
      }
    }
    return out;
  });
}

export async function audit(page: Page): Promise<ColourAudit> {
  return page.evaluate(auditColours, { tokenNames: TOKEN_NAMES, minRatio: 4.5, accentTokens: ACCENT_TOKENS, accentSurfaces: ACCENT_SURFACES });
}

/**
 * Chooses a language with the language button of the top bar (T-043): `fi`, `en`, or `''` for the
 * browser's language, and waits until the button states the choice.
 */
/**
 * Closes the task editor dialog with its ✕ and waits until it is gone. The dialog is modal (T-053,
 * `D-093`): the page behind it, the sidebar and the palette wait until it is closed.
 */
export async function closeEditor(page: Page): Promise<void> {
  await page.getByTestId('editor-dialog').getByTestId('task-editor-close').click();
  await expect(page.getByTestId('editor-dialog')).toBeHidden();
}

export async function setLanguage(page: Page, language: string): Promise<void> {
  const choice = language === '' ? 'auto' : language;
  await page.getByTestId('top-bar').getByTestId('language-button').click();
  await page.getByTestId('language-menu').getByTestId(`language-option-${choice}`).click();
  await expect(page.getByTestId('language-button')).toHaveAttribute('data-setting', choice);
}

/** Moves the theme button of the top bar (system → light → dark) until it states `setting` (T-043). */
export async function setTheme(page: Page, setting: 'system' | 'light' | 'dark'): Promise<void> {
  const button = page.getByTestId('top-bar').getByTestId('theme-button');
  for (let i = 0; i < 3 && (await button.getAttribute('data-setting')) !== setting; i++) {
    const before = await button.getAttribute('data-setting');
    await button.click();
    await expect(button).not.toHaveAttribute('data-setting', before ?? '');
  }
  await expect(button).toHaveAttribute('data-setting', setting);
}

/**
 * Opens `screen` the way a user reaches it (T-043): its navigation entry, or the link of a screen
 * without one (Projects, Search, Settings, Trash: `nav-<id>`; Site visit: the heading of the
 * Overview widget). A screen that is not built has no link: its address is opened.
 */
export async function openScreen(page: Page, screen: ScreenDef): Promise<void> {
  if (!screen.built) {
    await page.goto(screen.path);
    await appReady(page);
  } else if (screen.id === 'site-visit') {
    await page.getByTestId('nav-overview').click();
    await page.getByTestId('overview-sites-open').click();
  } else {
    await page.getByTestId(`nav-${screen.id}`).click();
  }
  await expect(page).toHaveURL((url) => url.pathname === screen.path);
}

/** The shell is on the page: the header shows the active workspace's name. */
export async function appReady(page: Page): Promise<void> {
  await expect(page.getByTestId('workspace-header-name')).not.toHaveText('…');
}

/**
 * Opens `path` with the seeded workspace that has every default feature (`Työ`, the preset
 * `everything`) active, unless the page chose another workspace already, and waits for the shell.
 * The first workspace in sort order of the seed has no optional feature, so the screens of the
 * shell tests would otherwise be hidden (T-033).
 */
export async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const everything = list.find((w) => w.settings?.name === WORKSPACE_NAMES[0]);
  if (!everything) throw new Error('the seeded workspace with every feature is missing');
  await page.addInitScript(
    ([key, id]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, id);
    },
    [ACTIVE_WORKSPACE_STORAGE_KEY, everything.id] as const,
  );
  await page.goto(path);
  await appReady(page);
}

/**
 * Holds the browser's copy of each answer to `method` requests matching `pattern` for `ms` after the
 * server has answered: the server has the change, the page does not know it yet. This is how the
 * slow CI runners interleave a test's API reads with the page (CI run 43630581068).
 */
export async function lateAnswers(page: Page, pattern: string | RegExp | ((url: URL) => boolean), method: string, ms: number): Promise<{ answered: () => number }> {
  let answered = 0;
  await page.route(pattern, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    const response = await route.fetch();
    await new Promise((r) => setTimeout(r, ms));
    await route.fulfill({ response });
    answered++;
  });
  // `answered()`: how many of the held answers the page has got.
  return { answered: () => answered };
}

/**
 * Holds the `close` event of every `<dialog>` for `ms` before the page's own listeners get it.
 * Chromium sends that event with the next animation frame, not at `close()`; on the slow CI runners
 * the next frame can come after the user has already opened the dialog again (CI run 43636866463).
 * Call before `page.goto`. `delivered()` counts the held events the page has got.
 */
export async function lateCloseEvents(page: Page, ms: number): Promise<{ delivered: () => Promise<number> }> {
  await page.addInitScript((delay) => {
    const resent = new WeakSet<Event>();
    const state = window as unknown as { __valmuLateCloses: number };
    state.__valmuLateCloses = 0;
    window.addEventListener(
      'close',
      (e) => {
        if (resent.has(e) || !(e.target instanceof HTMLDialogElement)) return;
        e.stopImmediatePropagation();
        const target = e.target;
        setTimeout(() => {
          const again = new Event('close');
          resent.add(again);
          target.dispatchEvent(again);
          state.__valmuLateCloses++;
        }, delay);
      },
      true,
    );
  }, ms);
  return { delivered: () => page.evaluate(() => (window as unknown as { __valmuLateCloses: number }).__valmuLateCloses) };
}
