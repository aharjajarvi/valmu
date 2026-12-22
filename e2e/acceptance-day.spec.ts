// The MVP acceptance day as one scripted scenario (task T-032; spec § 13 "Acceptance: a day of work
// (capture 10 tasks, run a … meeting with carried-over topics, log a commissioning day with
// screenshots, prepare a … visit list) without opening Obsidian, and no task can end up without a
// container"; spec § 12.5 "End-to-end: the MVP acceptance day as one scripted scenario", "Languages:
// the acceptance scenario runs in both languages").
//
// Rules of this file (docs/tasks/T-032.md, Design):
// - Every step acts through the page, by test ID or role, with the keyboard where spec § 6.1 and
//   § 12.5 give a key (capture, `g m`, `Ctrl+K`, `d` / `c` on the agenda). The API is only read, to
//   check what the page did; the only writes outside the page are the seed of the isolated instance.
// - What a part checks, the scenario creates first, with names unique to the run, and checks that
//   it was not there before (trap T2).
// - No selector depends on the visible text of one language; a few visible strings are compared
//   with the message of the run's language, so a wrong language fails (C2).
// - A step that the app makes awkward is not hidden: the comment names its finding (`F#` of the
//   findings table in docs/tasks/T-032.md).
// - T-037: the keyboard path uses each fix of the findings F1, F4, F7, F8, F10 and F12: a prefix of
//   a capture code in the pickers, topics typed quickly while the server answers slowly (trap T1 of
//   T-037), typing into a new log entry without a click, two screenshots with different names, `d`
//   on the visit list, and capture on the site page.
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import type { Locator, Page, Request } from '@playwright/test';
import {
  AttachmentResponse,
  HealthResponse,
  MeetingDetailResponse,
  NoteListResponse,
  PeopleResponse,
  SeriesDetailResponse,
  SeriesListResponse,
  SitesResponse,
  SiteTasksResponse,
  type Task,
  TagsResponse,
  TaskListResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import { type IsolatedInstance, isErrorLine, SEED_ITEMS, SEED_SITES, SEED_TAGS, startIsolatedInstance, WEB_DIST, WORKSPACE_NAMES } from '@valmu/testkit';
import { checkInvariants, INVARIANTS } from '../apps/server/src/db/invariants.ts';
import { INSTANCE_DB_FILE, openDatabase, WORKSPACE_DB_FILE } from '../apps/server/src/db/sqlite.ts';
import { expect, test } from './fixtures.ts';
import { MESSAGES, onlyIn, openApp as openShell, visibleTexts, setLanguage } from './shell-helpers.ts';

type Lang = 'fi' | 'en';
type Key = keyof (typeof MESSAGES)['en'];

/** The test clock of the isolated instance (packages/testkit): Thursday 2026-01-15, ISO week 3. */
const NOW = new Date('2026-01-15T09:00:00.000Z');
/**
 * The limit of one language's run. Measured on the development PC: about 9 s alone and about 20 s
 * in the full `check` (docs/tasks/T-032.md, Log); CI runners are about three times slower, so about
 * 60 s there. 90 s leaves half again as much on CI and over four times the measured time here.
 * D-097: 3 times that; the runs took up to 18.0 s on the Windows runner (`ci` run 51046740746).
 */
const SCENARIO_TIMEOUT_MS = 270_000;

/** A message of the run's language with its `{name}` placeholders filled. */
function m(lang: Lang, key: Key, params: Record<string, string | number> = {}): string {
  return MESSAGES[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`));
}

/** Four lower-case letters, different in every run: names of what the scenario creates (trap T2). */
function runTag(): string {
  return Array.from({ length: 4 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
}

/** A valid 2×2 RGBA PNG whose pixels come from `seed`: a screenshot whose bytes no seed file has. */
function screenshotPng(seed: string): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = (crcTable[(c ^ b) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const px = Buffer.from(seed.padEnd(16, seed).slice(0, 16), 'latin1');
  const raw = Buffer.concat([Buffer.from([0]), px.subarray(0, 8), Buffer.from([0]), px.subarray(8, 16)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A paste of one file, as the browser sends a screenshot from the clipboard (Windows names it `image.png`). */
async function pasteFile(target: Locator, name: string, bytes: Buffer): Promise<void> {
  await target.evaluate(
    (el, f) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { name, base64: bytes.toString('base64') },
  );
}

/** Presses Tab until the element with `testId` has the focus. */
async function tabTo(page: Page, testId: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === testId) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`${testId} was not reached with Tab`);
}

/** No visible string is a message that only the other language has (C2). */
async function expectAllIn(page: Page, lang: Lang, where: string): Promise<void> {
  const other = new Set(onlyIn(lang === 'fi' ? 'en' : 'fi'));
  const texts = await visibleTexts(page);
  expect(texts.length, where).toBeGreaterThan(20);
  expect(
    texts.filter((t) => other.has(t)),
    `${where}: strings of the other language while in ${lang}`,
  ).toEqual([]);
}

class Reader {
  constructor(
    readonly instance: IsolatedInstance,
    readonly w: string,
  ) {}
  private async get<T>(url: string, schema: { parse(v: unknown): T }): Promise<T> {
    const res = await this.instance.api(`/api/w/${this.w}${url}`);
    expect(res.status, url).toBe(200);
    return schema.parse(await res.json());
  }
  tree = () => this.get('/tree', TreeResponse);
  people = () => this.get('/people', PeopleResponse);
  tasks = async (containerId: string): Promise<Task[]> => (await this.get(`/tasks?containerId=${containerId}`, TaskListResponse)).tasks;
  sites = () => this.get('/sites/all', SitesResponse);
  tags = () => this.get('/tags', TagsResponse);
  siteTasks = (siteId: string) => this.get(`/sites/sites/${siteId}/tasks`, SiteTasksResponse);
  seriesList = () => this.get('/meetings/series', SeriesListResponse);
  series = (id: string) => this.get(`/meetings/series/${id}`, SeriesDetailResponse);
  meeting = (id: string) => this.get(`/meetings/meetings/${id}`, MeetingDetailResponse);
  logEntries = async (containerId: string) => (await this.get(`/notes?containerId=${containerId}&type=log`, NoteListResponse)).notes;
  attachment = async (id: string) => (await this.get(`/attachments/${id}`, AttachmentResponse)).attachment;
  async attachmentBytes(id: string): Promise<Buffer> {
    const res = await this.instance.api(`/api/w/${this.w}/attachments/${id}/content`);
    expect(res.status).toBe(200);
    return Buffer.from(await res.arrayBuffer());
  }
  /** Every live task of the workspace: the Inbox and every project and area. */
  async allTasks(): Promise<Task[]> {
    const tree = await this.tree();
    const ids = [tree.inbox.id, ...tree.items.map((i) => i.id)];
    return (await Promise.all(ids.map((id) => this.tasks(id)))).flat();
  }
}

// A step that waits for something that never comes fails within 45 s (D-097: 3 times 15 s), not at the scenario's limit.
test.use({ actionTimeout: 45_000 });

// The fix of finding F2 (docs/tasks/T-032.md): after Tab takes a suggestion, the capture line moved
// the caret back one animation frame later, so keys typed within that frame landed before them
// ("#ktab kjab+" instead of "#ktab +kjab"). The test holds the animation frames until the keys are typed.
// T-019: the same for the `%` picker of the tags.
for (const [sigil, typed, taken] of [
  ['#', 'Osat #covec', 'Osat #covec'],
  ['%', 'Osat %kii', `Osat %${SEED_TAGS.urgent}`],
] as const) {
test(`T-032 F2: keys typed right after Tab takes a capture suggestion stay where they were typed (${sigil} picker)`, async ({ page, instance }) => {
  await openShell(page, instance, '/');
  const input = page.getByTestId('capture-input');
  await input.click();
  await page.keyboard.type(typed);
  await expect(page.getByTestId('capture-suggestion')).toHaveCount(1);
  await page.evaluate(() => {
    const w = window as unknown as { held: FrameRequestCallback[]; realFrame: typeof requestAnimationFrame };
    w.held = [];
    w.realFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => w.held.push(cb);
  });
  await page.keyboard.press('Tab');
  await page.keyboard.type('!1');
  await page.evaluate(() => {
    const w = window as unknown as { held: FrameRequestCallback[]; realFrame: typeof requestAnimationFrame };
    window.requestAnimationFrame = w.realFrame;
    for (const cb of w.held) cb(performance.now());
  });
  await page.keyboard.type(' pe');
  await expect(input).toHaveValue(`${taken} !1 pe`);
});
}

for (const lang of ['fi', 'en'] as const) {
  test(`§ 13 MVP acceptance day in ${lang}: capture ten tasks, a meeting with carried-over topics, a commissioning log with screenshots, a site visit list; then no task without a container and every invariant holds (T-032 C1–C3)`, async ({
    page,
    instance,
  }) => {
    test.setTimeout(SCENARIO_TIMEOUT_MS);
    const started = Date.now();
    const tag = runTag();
    const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
    const workspace = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
    if (!workspace) throw new Error('seed: the workspace with every feature');
    const r = new Reader(instance, workspace.id);

    // The names the run creates (trap T2: none exists before).
    const projectName = `Käyttöönotto ${tag.toUpperCase()}`;
    const projectCode = `kt${tag}`;
    const siteName = `Koivujärvi ${tag.toUpperCase()}`;
    const siteCode = `kj${tag}`;
    const personFirst = `Timo${tag}`;
    const personName = `${personFirst} Testinen`;
    const seriesName = `Tilannekatsaus ${personFirst}`;
    const topics = { carried: `Anturihankinta ${tag}`, discussed: `Lomat ${tag}`, unticked: `Koulutus ${tag}` };
    const before = await r.allTasks();
    expect((await r.tree()).items.map((i) => i.name)).not.toContain(projectName);
    expect((await r.sites()).sites.map((s) => s.name)).not.toContain(siteName);

    // --- The start of the day: the app in the run's language, the browser clock at the test clock.
    await page.clock.setFixedTime(NOW);
    await openShell(page, instance, '/');
    await setLanguage(page, lang);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.getByTestId('nav-tasks')).toHaveText(m(lang, 'nav.tasks'));

    // --- Preparation through the page: a project with a capture code, a site with a code, a person.
    // T-045: "New" in the top bar → project opens the centred create dialog.
    await page.getByTestId('new-button').click();
    await page.getByTestId('new-project').click();
    const form = page.getByTestId('create-dialog');
    await form.getByTestId('create-name').fill(projectName);
    await form.getByTestId('create-capture-code').fill(projectCode);
    await form.getByTestId('create-submit').click();
    await expect(page.getByTestId('item-name')).toHaveText(projectName);
    const project = (await r.tree()).items.find((i) => i.name === projectName);
    if (!project) throw new Error('the new project is not in the tree');
    expect(project.captureCode).toBe(projectCode);

    // T-047: Settings → Sites, a new site in a dialog.
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-sites').click();
    const sitesSection = page.getByTestId('settings-sites');
    await sitesSection.getByTestId('site-new-open').click();
    await page.getByTestId('site-new-name').fill(siteName);
    await page.getByTestId('site-new-code').fill(siteCode);
    await page.getByTestId('site-new-save').click();
    await expect(sitesSection.getByTestId('site-row').filter({ has: page.getByTestId('site-name').getByText(siteName, { exact: true }) }).getByTestId('site-code')).toHaveText(`+${siteCode}`);
    const allSites = (await r.sites()).sites;
    const site = allSites.find((s) => s.name === siteName);
    const otherSite = allSites.find((s) => s.name === SEED_SITES.second);
    if (!site || !otherSite) throw new Error('sites');

    await page.getByTestId('nav-people').click();
    await page.getByTestId('person-new').click();
    await page.getByTestId('person-name').fill(personName);
    await page.getByTestId('person-create').click();
    await expect.poll(async () => (await r.people()).people.map((p) => p.name)).toContain(personName);
    const people = await r.people();
    const timo = people.people.find((p) => p.name === personName)?.id;
    const me = people.mePersonId;
    const tree = await r.tree();
    const inbox = tree.inbox.id;
    const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
    if (!timo || !me || !covec) throw new Error('people or the seeded project');

    // ================================================================================================
    // Part 1: capture ten tasks, keyboard only (spec UC1, § 6 "Capture line", § 12.5 "Keyboard-only run of capture").
    // ================================================================================================
    const input = page.getByTestId('capture-input');
    const chips = page.getByTestId('capture-chips');
    const chip = (kind: string) => chips.locator(`[data-testid="capture-chip"][data-kind="${kind}"]`);
    // Focus leaves the People screen's form; `a` focuses the capture line (spec § 6.1, D-037).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('a');
    await expect(input).toBeFocused();

    // Line 1 with the pickers: `#` and `+` list matches and Tab takes the first (T-012, T-013).
    // F1 (fixed, T-037 O3): a prefix of a capture code lists its project or site; four of the six
    // letters are typed, and Tab writes the whole code.
    await page.keyboard.type(`Kalibroi painelähetin #${projectCode.slice(0, 4)}`);
    await expect(page.getByTestId('capture-suggestion')).toHaveCount(1);
    await expect(page.getByTestId('capture-suggestion')).toContainText(projectName);
    await page.keyboard.press('Tab');
    await page.keyboard.type(`+${siteCode.slice(0, 4)}`);
    await expect(page.getByTestId('capture-suggestion')).toHaveCount(1);
    await expect(page.getByTestId('capture-suggestion')).toContainText(siteName);
    await page.keyboard.press('Tab');
    await expect(input).toHaveValue(`Kalibroi painelähetin #${projectCode} +${siteCode} `);
    await page.keyboard.type('!1 pe');
    await expect(chip('project')).toHaveText(m(lang, 'capture.chip.project', { name: projectName }));
    await expect(chip('site')).toHaveText(m(lang, 'capture.site.chip', { name: siteName }));
    await expect(chip('priority')).toHaveText('P1');
    await expect(chip('date')).toHaveText(m(lang, 'capture.chip.due', { date: lang === 'fi' ? '16.1.2026' : '16 Jan 2026' }));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: 'Kalibroi painelähetin', place: projectName }));
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();

    // Lines 2–10, typed in full; Finnish and English date words under either UI language (spec § 6.2).
    interface Expected {
      line: string;
      title: string;
      place: string;
      fields: Partial<Task>;
    }
    const lines: Expected[] = [
      { line: `Vaihda venttiili V12 #${projectCode} +${siteCode} @${personFirst} huomenna`, title: 'Vaihda venttiili V12', place: projectName, fields: { containerId: project.id, siteId: site.id, ownerPersonId: timo, dueDate: '2026-01-16' } },
      { line: `Tarkista kaapelointi #${projectCode} !2 ens viikolla`, title: 'Tarkista kaapelointi', place: projectName, fields: { containerId: project.id, priority: 2, dueDate: '2026-01-19' } },
      { line: `Tilaa varaosat #${projectCode} >${personFirst}`, title: 'Tilaa varaosat', place: projectName, fields: { containerId: project.id, status: 'waiting', waitingPersonId: timo } },
      { line: `Mittaa tärinä +${siteCode} !3 vko 5`, title: 'Mittaa tärinä', place: m(lang, 'nav.inbox'), fields: { siteId: site.id, priority: 3, dueDate: '2026-01-26' } },
      { line: 'Soita toimittajalle tomorrow', title: 'Soita toimittajalle', place: m(lang, 'nav.inbox'), fields: { dueDate: '2026-01-16' } },
      { line: `Päivitä piirustukset #covec +${siteCode}`, title: 'Päivitä piirustukset', place: SEED_ITEMS.covec, fields: { containerId: covec, siteId: site.id } },
      { line: `Asenna anturi #covec +${otherSite.captureCode} 20.1.`, title: 'Asenna anturi', place: SEED_ITEMS.covec, fields: { containerId: covec, siteId: otherSite.id, dueDate: '2026-01-20' } },
    ];
    for (const l of lines) {
      await page.keyboard.type(l.line);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: l.title, place: l.place }));
      await expect(input).toHaveValue('');
    }
    // Line 9: a tag from the `%` picker (T-019, spec § 6 "Typing `#` or `%` lists matching projects
    // or tags and `Tab` takes the first"; was finding F3): the token leaves the title, and the task
    // gets exactly that tag.
    await page.keyboard.type('Kirjaa mittaukset %kii');
    await expect(page.getByTestId('capture-suggestion')).toHaveCount(1);
    await expect(page.getByTestId('capture-suggestion')).toContainText(SEED_TAGS.urgent);
    await page.keyboard.press('Tab');
    await expect(input).toHaveValue(`Kirjaa mittaukset %${SEED_TAGS.urgent} `);
    await page.keyboard.type(`#${projectCode}`);
    await expect(chip('tag')).toHaveAttribute('data-state', 'set');
    await expect(chip('tag')).toHaveText(m(lang, 'tag.capture.chip', { name: SEED_TAGS.urgent }));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: 'Kirjaa mittaukset', place: projectName }));
    await expect(input).toHaveValue('');
    const tagged: Expected = { line: '', title: 'Kirjaa mittaukset', place: projectName, fields: { containerId: project.id } };
    const last: Expected = { line: `Käy läpi hälytykset #${projectCode} +${siteCode} next week`, title: 'Käy läpi hälytykset', place: projectName, fields: { containerId: project.id, siteId: site.id, dueDate: '2026-01-19' } };
    await page.keyboard.type(last.line);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: last.title, place: last.place }));
    await expect(input).toHaveValue('');
    // The ten tasks, through the data: exactly the fields the lines say, every other field its default.
    const after = await r.allTasks();
    const created = after.filter((t) => !before.some((b) => b.id === t.id));
    expect(created).toHaveLength(10);
    const expected: Expected[] = [
      { line: '', title: 'Kalibroi painelähetin', place: projectName, fields: { containerId: project.id, siteId: site.id, priority: 1, dueDate: '2026-01-16' } },
      ...lines,
      tagged,
      last,
    ];
    // The tags: line 9's task has exactly the tag it named; the other nine have none.
    const { tags, links } = await r.tags();
    const urgent = tags.find((x) => x.name === SEED_TAGS.urgent)?.id;
    for (const t of created) {
      expect(links.filter((l) => l.entityId === t.id).map((l) => l.tagId), t.title).toEqual(t.title === tagged.title ? [urgent] : []);
    }
    for (const e of expected) {
      const task = created.find((t) => t.title === e.title);
      expect(task, e.title).toBeDefined();
      expect(
        {
          containerId: task?.containerId,
          parentTaskId: task?.parentTaskId,
          status: task?.status,
          priority: task?.priority,
          dueDate: task?.dueDate,
          startDate: task?.startDate,
          ownerPersonId: task?.ownerPersonId,
          waitingPersonId: task?.waitingPersonId,
          waitingOrganizationId: task?.waitingOrganizationId,
          siteId: task?.siteId,
          needsPresence: task?.needsPresence,
          bodyMd: task?.bodyMd,
        },
        e.title,
      ).toEqual({
        containerId: inbox,
        parentTaskId: null,
        status: 'todo',
        priority: null,
        dueDate: null,
        startDate: null,
        ownerPersonId: me,
        waitingPersonId: null,
        waitingOrganizationId: null,
        siteId: null,
        needsPresence: false,
        bodyMd: null,
        ...e.fields,
      });
    }
    await expectAllIn(page, lang, 'part 1, People screen with the capture line');

    // ================================================================================================
    // Part 2: run a meeting with carried-over topics (spec UC5, § 6 Meeting, § 6.1 `g m`, `d` / `c`).
    // ================================================================================================
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('g');
    await page.keyboard.press('m');
    await expect(page.getByTestId('meetings-screen')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(m(lang, 'nav.meetings'));
    await page.getByTestId('series-new-name').focus();
    await page.keyboard.type(seriesName);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('series-page')).toBeVisible();
    const seriesId = (await r.seriesList()).series.find((x) => x.name === seriesName)?.id;
    if (!seriesId) throw new Error('the new series');
    // The backlog: three topics queued by keyboard between meetings.
    await page.getByTestId('backlog-new-text').focus();
    // F4 (fixed, T-037 O4): the field empties at Enter, so the three topics are typed one right after
    // the other. Trap T1 of T-037: the server answers slowly, the first topic slowest, so a client
    // that joined the texts or sent the topics side by side would show it in the texts or the order.
    const topicDelays = [900, 450, 0];
    const topicRequests: string[] = [];
    await page.route(
      (url) => url.pathname === `/api/w/${workspace.id}/meetings/topics`,
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        topicRequests.push(String((route.request().postDataJSON() as { text?: unknown }).text));
        await new Promise((resolve) => setTimeout(resolve, topicDelays[topicRequests.length - 1] ?? 0));
        await route.continue();
      },
    );
    for (const text of [topics.carried, topics.discussed, topics.unticked]) {
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    }
    await expect(page.getByTestId('backlog-new-text')).toHaveValue('');
    await expect(page.getByTestId('backlog-topic-text')).toHaveText([topics.carried, topics.discussed, topics.unticked]);
    expect(topicRequests).toEqual([topics.carried, topics.discussed, topics.unticked]);
    await page.unrouteAll({ behavior: 'wait' });
    expect((await r.series(seriesId)).topics.map((t) => t.text)).toEqual([topics.carried, topics.discussed, topics.unticked]);
    // The first meeting, today (the date field's default).
    await expect(page.getByTestId('series-new-meeting-date')).toHaveValue('2026-01-15');
    await page.getByTestId('series-new-meeting').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('meeting-page')).toBeVisible();
    const firstMeeting = (await page.getByTestId('meeting-page').getAttribute('data-meeting-id')) ?? '';
    const agendaRows = page.getByTestId('agenda-topic');
    const agendaRow = (text: string) => agendaRows.filter({ has: page.getByTestId('agenda-topic-text').getByText(text, { exact: true }) });
    await expect(agendaRows.getByTestId('agenda-topic-text')).toHaveText([topics.carried, topics.discussed, topics.unticked]);
    // Tab reaches the agenda in one stop; `c` carries the first topic over, `d` marks the second
    // discussed; the third is not reached in this meeting and is left unticked (F5, Q-10).
    await page.getByTestId('meeting-title').focus();
    await tabTo(page, 'agenda-topic');
    await page.keyboard.press('c');
    await expect(agendaRow(topics.carried)).toHaveAttribute('data-outcome', 'carried');
    await expect(agendaRow(topics.discussed)).toBeFocused();
    await page.keyboard.press('d');
    await expect(agendaRow(topics.discussed)).toHaveAttribute('data-outcome', 'discussed');
    await expect(agendaRow(topics.carried).getByTestId('agenda-topic-outcome')).toHaveText(`→ ${m(lang, 'agenda.outcome.carried')}`);
    // Notes and a decision, by keyboard.
    await tabTo(page, 'meeting-editor');
    await page.keyboard.type(`Käytiin läpi ${topics.discussed}.`);
    await page.getByTestId('decision-new').focus();
    await page.keyboard.type(`Hankitaan anturit ${tag}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('decision-text')).toHaveText([`Hankitaan anturit ${tag}`]);
    await expect.poll(async () => (await r.meeting(firstMeeting)).meeting.bodyMd).toContain(`Käytiin läpi ${topics.discussed}.`);

    // The next meeting a week later: the carried topic is on its agenda with its count; the discussed one is not.
    await page.getByTestId('meeting-series').click();
    await page.getByTestId('series-new-meeting-date').fill('2026-01-22');
    await page.getByTestId('series-new-meeting').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('meeting-page')).not.toHaveAttribute('data-meeting-id', firstMeeting);
    const secondMeeting = (await page.getByTestId('meeting-page').getAttribute('data-meeting-id')) ?? '';
    await expect(agendaRows.getByTestId('agenda-topic-text')).toHaveText([topics.carried, topics.unticked]);
    await expect(agendaRow(topics.carried)).toContainText(m(lang, 'agenda.carriedCount', { count: 1 }));
    // F5 (Q-10): the topic left unticked is on the agenda too, but nothing says that it waited a meeting.
    await expect(agendaRow(topics.unticked)).not.toContainText(m(lang, 'agenda.carriedCount', { count: 1 }));
    // Through the data: the carried topic is on the next meeting, the discussed one is not.
    const second = await r.meeting(secondMeeting);
    expect(second.agenda.map((i) => [i.topic.text, i.outcome])).toEqual([
      [topics.carried, null],
      [topics.unticked, null],
    ]);
    const first = await r.meeting(firstMeeting);
    expect(first.agenda.map((i) => [i.topic.text, i.outcome])).toEqual([
      [topics.carried, 'carried'],
      [topics.discussed, 'discussed'],
    ]);
    expect(first.decisions.map((d) => d.text)).toEqual([`Hankitaan anturit ${tag}`]);
    // The backlog of the series holds the queued topics: the discussed one has left it.
    const backlog = (await r.series(seriesId)).topics;
    expect(backlog.map((t) => [t.text, t.state, t.carriedCount])).toEqual([
      [topics.carried, 'queued', 1],
      [topics.unticked, 'queued', 0],
    ]);
    // In the second meeting the carried topic is discussed at last.
    await page.getByTestId('meeting-title').focus();
    await tabTo(page, 'agenda-topic');
    await expect(agendaRow(topics.carried)).toBeFocused();
    await page.keyboard.press('d');
    await expect(agendaRow(topics.carried)).toHaveAttribute('data-outcome', 'discussed');
    await expect.poll(async () => (await r.series(seriesId)).topics.map((t) => t.text)).toEqual([topics.unticked]);
    expect((await r.meeting(secondMeeting)).agenda.map((i) => [i.topic.text, i.topic.state, i.outcome])).toEqual([
      [topics.carried, 'closed', 'discussed'],
      [topics.unticked, 'queued', null],
    ]);
    await expectAllIn(page, lang, 'part 2, the meeting page');

    // ================================================================================================
    // Part 3: log a commissioning day with screenshots (spec UC2 "pasted screenshots", § 9, T-015, T-016, D-045).
    // ================================================================================================
    // The project through the palette (Ctrl+K, its name, Enter), then its Log tab.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+k');
    await page.keyboard.type(projectName);
    await expect(page.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'project');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('item-name')).toHaveText(projectName);
    // F6: the item page has no key for its tabs; the Log tab is reached by a click.
    await page.getByTestId('item-tab-log').click();
    await expect(page.getByTestId('log-new')).toHaveText(m(lang, 'log.new'));
    expect(await r.logEntries(project.id)).toEqual([]);
    await page.getByTestId('log-new').click();
    const entry = page.getByTestId('log-entry').first();
    const editor = entry.getByTestId('log-entry-editor');
    await expect(editor).toBeVisible();
    // F7 (fixed, T-037 O1): "+ Log entry" puts the focus into the new entry's text; no click.
    await expect(editor).toBeFocused();
    const shots = [screenshotPng(`${tag}-A-${lang}`), screenshotPng(`${tag}-B-${lang}`)];
    await page.keyboard.type(`Käyttöönotto ${tag}: pumput ajettu sisään.`);
    await page.keyboard.press('Enter');
    // F8 (fixed, T-037 O5): the browser names each screenshot from the clipboard `image.png`; the
    // editor names it by the time of the paste, and the second one of the same second gets `-2`.
    await pasteFile(editor, 'image.png', shots[0] as Buffer);
    await expect(entry.getByTestId('editor-notice')).toHaveText(m(lang, 'attachment.uploaded', { count: 1 }));
    await expect(editor.getByTestId('editor-attachment-image')).toHaveCount(1);
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('HMI:n hälytysnäkymä iltapäivällä.');
    await page.keyboard.press('Enter');
    await pasteFile(editor, 'image.png', shots[1] as Buffer);
    await expect(editor.getByTestId('editor-attachment-image')).toHaveCount(2);
    for (const img of await editor.getByTestId('editor-attachment-image').all()) await expect(img).toHaveAttribute('data-state', 'ok');
    // Through the data: the entry holds both images, and the stored bytes are the pasted bytes.
    const linkPattern = /!\[(image-\d{8}-\d{6}(?:-2)?\.png)\]\(attachment:([0-9A-Z]{26})\)/g;
    await expect.poll(async () => [...((await r.logEntries(project.id))[0]?.bodyMd ?? '').matchAll(linkPattern)].length).toBe(2);
    const [logEntry] = await r.logEntries(project.id);
    if (!logEntry) throw new Error('the log entry');
    expect(logEntry.date).toBe('2026-01-15');
    expect(logEntry.bodyMd).toContain(`Käyttöönotto ${tag}: pumput ajettu sisään.`);
    expect(logEntry.bodyMd).toContain('HMI:n hälytysnäkymä iltapäivällä.');
    const pasted = [...logEntry.bodyMd.matchAll(linkPattern)].map((x) => ({ name: x[1] as string, id: x[2] as string }));
    const ids = pasted.map((l) => l.id);
    const names = pasted.map((l) => l.name);
    expect(new Set(names).size, `two names: ${names.join(', ')}`).toBe(2);
    expect(names[1]).toBe(names[0]?.replace(/\.png$/, '-2.png'));
    for (const [i, id] of ids.entries()) {
      const row = await r.attachment(id);
      expect(row).toMatchObject({ owner: { entity: 'note', id: logEntry.id }, storage: 'copy', mime: 'image/png', size: shots[i]?.length, inline: true, state: 'ok', filename: names[i] });
      expect((await r.attachmentBytes(id)).equals(shots[i] as Buffer), `attachment ${i + 1}: stored bytes equal the pasted bytes`).toBe(true);
    }
    // "Done": the entry shows both pictures read-only, as the Log tab lists it.
    await entry.getByTestId('log-entry-edit').click();
    await expect(entry.getByTestId('log-entry-edit')).toHaveAccessibleName(m(lang, 'log.edit'));
    await expect(entry.getByTestId('log-entry-body').getByTestId('view-attachment-image')).toHaveCount(2);
    for (const img of await entry.getByTestId('log-entry-body').getByTestId('view-attachment-image').all()) await expect(img).toHaveAttribute('data-state', 'ok');
    // The Files tab of the project lists both screenshots with the log entry as their owner, each by its own name.
    await page.getByTestId('item-tab-files').click();
    await expect(page.getByTestId('file-row')).toHaveCount(2);
    expect((await page.getByTestId('file-download').allTextContents()).sort()).toEqual([...names].sort());
    await expectAllIn(page, lang, 'part 3, the Files tab');

    // ================================================================================================
    // Part 4: prepare the visit list of one site (spec UC6, UC32, § 6 "Site visit", T-013, D-042).
    // ================================================================================================
    // F9: the Site visit screen has no "go to" key; T-043: it is reached from the heading of the Overview widget "On site, per site".
    await page.getByTestId('nav-overview').click();
    await page.getByTestId('overview-sites-open').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(m(lang, 'nav.siteVisit'));
    const visitLink = page.getByTestId('site-visit-link').and(page.locator(`[data-site-id="${site.id}"]`));
    await expect(visitLink).toHaveText(siteName);
    const siteOpen = expected.filter((e) => e.fields.siteId === site.id).map((e) => e.title);
    expect(siteOpen).toHaveLength(5);
    await expect(page.getByTestId('site-visit-link').and(page.locator(`[data-site-id="${site.id}"]`)).locator('xpath=..').getByTestId('site-visit-open')).toHaveText(
      m(lang, 'site.group.open', { count: siteOpen.length }),
    );
    await visitLink.click();
    await expect(page.getByTestId('site-page-name')).toHaveText(siteName);
    await expect(page.getByTestId('site-page-count')).toHaveText(m(lang, 'site.page.count', { count: siteOpen.length }));
    // Each open task of the site once, from three containers; none of another site.
    const shown = async () => (await page.getByTestId('site-task-title').allTextContents()).sort();
    await expect.poll(shown).toEqual([...siteOpen].sort());
    const siteData = await r.siteTasks(site.id);
    const siteTaskIds = siteData.tasks.map((t) => t.id);
    expect(new Set(siteTaskIds).size).toBe(siteTaskIds.length);
    expect(siteData.tasks.map((t) => t.title).sort()).toEqual([...siteOpen].sort());
    expect(siteData.tasks.every((t) => t.siteId === site.id && t.status !== 'done' && t.status !== 'dropped')).toBe(true);
    expect(new Set(siteData.tasks.map((t) => t.containerId))).toEqual(new Set([project.id, inbox, covec]));
    const elsewhere = (await r.allTasks()).filter((t) => t.siteId !== null && t.siteId !== site.id).map((t) => t.title);
    expect(elsewhere).toContain('Asenna anturi');
    for (const title of elsewhere) await expect(page.getByTestId('site-task-title').getByText(title, { exact: true })).toHaveCount(0);
    // On the visit: one task is done. F10 (fixed, T-037 O2): `↓` moves through the rows and `d` marks
    // the task of the focused row done in place, with the write of the task list: one PATCH with the
    // version of the row shown (optimistic locking), nothing else.
    const calibrate = siteData.tasks.find((t) => t.title === 'Kalibroi painelähetin');
    if (!calibrate) throw new Error('the task to mark done');
    const writes: string[] = [];
    const onRequest = (req: Request) => {
      if (req.method() !== 'GET' && req.url().includes('/api/')) writes.push(`${req.method()} ${new URL(req.url()).pathname} ${req.postData() ?? ''}`);
    };
    page.on('request', onRequest);
    const at = (await page.getByTestId('site-task-title').allTextContents()).indexOf('Kalibroi painelähetin');
    expect(at).toBeGreaterThanOrEqual(0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i <= at; i++) await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('site-task-title').nth(at)).toBeFocused();
    await page.keyboard.press('d');
    await expect.poll(shown).toEqual(siteOpen.filter((t) => t !== 'Kalibroi painelähetin').sort());
    await expect(page.getByTestId('site-page-count')).toHaveText(m(lang, 'site.page.count', { count: siteOpen.length - 1 }));
    expect((await r.siteTasks(site.id)).tasks.map((t) => t.title)).not.toContain('Kalibroi painelähetin');
    page.off('request', onRequest);
    expect(writes).toEqual([`PATCH /api/w/${workspace.id}/tasks/${calibrate.id} ${JSON.stringify({ expectedVersion: calibrate.version, merge: false, status: 'done' })}`]);
    expect((await r.tasks(calibrate.containerId)).find((t) => t.id === calibrate.id)).toMatchObject({ status: 'done', version: calibrate.version + 1 });
    // F12, F13 (fixed, T-037 O6): `a` and a line on the site page: the placeholder names `+site`, the
    // chip shows the page's site, and the task gets it (in the Inbox, as no project is named).
    const onSiteTitle = `Tarkista ${tag} tiivisteet`;
    await page.keyboard.press('a');
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('placeholder', m(lang, 'capture.input.placeholderSites'));
    await page.keyboard.type(onSiteTitle);
    await expect(page.getByTestId('capture-chip-site-default')).toHaveText(m(lang, 'capture.site.pageDefault', { name: siteName }));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: onSiteTitle, place: m(lang, 'nav.inbox') }));
    await expect(input).toHaveValue('');
    await expect.poll(shown).toEqual([...siteOpen.filter((t) => t !== 'Kalibroi painelähetin'), onSiteTitle].sort());
    await expect(page.getByTestId('site-page-count')).toHaveText(m(lang, 'site.page.count', { count: siteOpen.length }));
    const onSite = (await r.allTasks()).filter((t) => t.title === onSiteTitle);
    expect(onSite.map((t) => [t.containerId, t.siteId, t.status, t.priority, t.dueDate, t.ownerPersonId, t.parentTaskId])).toEqual([[inbox, site.id, 'todo', null, null, me, null]]);
    await expectAllIn(page, lang, 'part 4, the site page');

    // ================================================================================================
    // C3 (O3): no task is without a container, and every invariant holds, read after the day.
    // ================================================================================================
    // The health route reports the invariants of the last start, so the server is restarted on the
    // same data directory: its start runs every invariant on every database (spec § 12.1, § 12.3).
    // The page leaves the app first (a page of the instance without the client), so that no request
    // of the app runs into the stopped server.
    await page.goto('/api/health');
    instance.process.kill();
    await new Promise<void>((resolve) => (instance.process.exitCode !== null ? resolve() : instance.process.once('exit', () => resolve())));
    // The invariants directly on the files, with the context the server gives them.
    const instanceDb = openDatabase(path.join(instance.dataDir, INSTANCE_DB_FILE), { readOnly: true });
    try {
      for (const w of list) {
        const db = openDatabase(path.join(instance.dataDir, w.dir, WORKSPACE_DB_FILE), { readOnly: true });
        try {
          const ctx = { kind: 'workspace' as const, db, dataDir: instance.dataDir, instanceDb, workspaceId: w.id, workspaceDir: w.dir };
          const containerCheck = checkInvariants(ctx, INVARIANTS.filter((i) => i.id === 'task-container'));
          expect(containerCheck, `${w.dir}: task-container`).toEqual({ checked: 1, violations: [] });
          const all = checkInvariants(ctx);
          expect(all.violations, `${w.dir}: invariants`).toEqual([]);
          expect(all.checked).toBeGreaterThan(20);
          expect((db.prepare('SELECT count(*) FROM task WHERE container_id IS NULL').pluck().get() as number) ?? -1).toBe(0);
        } finally {
          db.close();
        }
      }
    } finally {
      instanceDb.close();
    }
    const restarted = await startIsolatedInstance({ dataDir: instance.dataDir, webDir: WEB_DIST });
    try {
      const health = HealthResponse.parse(await (await restarted.api('/api/health')).json());
      expect(health.invariants.ok).toBe(true);
      expect(health.invariants.checked).toBeGreaterThan(20);
      // The day's data is in the restarted server: the invariants above ran on it. The ten tasks of
      // part 1 and (T-037) the one captured on the site page, by title.
      const again = new Reader(restarted, workspace.id);
      const day = (await again.allTasks()).filter((t) => !before.some((b) => b.id === t.id));
      expect(day).toHaveLength(11);
      expect(day.map((t) => t.title).sort()).toEqual([...expected.map((e) => e.title), onSiteTitle].sort());
    } finally {
      await restarted.stop();
    }
    expect(restarted.log.filter(isErrorLine).map((l) => l.text), 'server errors of the restart').toEqual([]);

    const seconds = (Date.now() - started) / 1000;
    test.info().annotations.push({ type: 'duration', description: `${seconds.toFixed(1)} s` });
    console.log(`T-032 acceptance day (${lang}): ${seconds.toFixed(1)} s`);
  });
}
