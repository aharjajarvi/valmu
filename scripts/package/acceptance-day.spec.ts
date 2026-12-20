// The MVP acceptance day of T-032 (spec § 13, § 12.5) against the packaged app (T-018 O10, T-032 F15):
// `npm run package`, then `npm run test:package-acceptance` (config: acceptance.config.ts here).
//
// The variant differs from e2e/acceptance-day.spec.ts where the package differs from a development
// build; every step of the page is the same, by the same test IDs and keys.
//
// | Development build (e2e/acceptance-day.spec.ts) | Package (this file) |
// |---|---|
// | An isolated instance of the test kit, run from source | A copy of `dist/package/valmu-<version>-<target>/`, started by its own launcher in a clean environment (scripts/package/run-package.ts) |
// | The test clock `VALMU_CLOCK` (Thursday 2026-01-15) and the browser clock fixed at it | The system clock, which the package must use (it refuses `VALMU_CLOCK`). Every expected date is computed here from today in the workspace's time zone, with date rules written out below, not with the app's parser |
// | The seed: workspaces, the project "Covec", sites, the tag "kiire" | An empty data directory. The first workspace is made on the first-start screen; then the run's own seed through the package's API: a second project, a second site and the tag "kiire" (the only writes outside the page, as the test kit's seed in the original) |
// | `20.1.`, `vko 5` | The same forms for a date five days ahead (`d.m.`) and the week two weeks ahead (`vko N`) |
// | Server killed, invariants on the files, restart | The package stopped as a user stops it (the tray's "quit"; SIGTERM on Linux), invariants on the files, the package started again on the same data directory |
//
// The same guards as the end-to-end fixtures: a browser console error, a request that leaves
// 127.0.0.1, or an error line of the package fails the run.
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { expect, type Locator, type Page, type Request, test } from '@playwright/test';
import { formatCalendarDate } from '@valmu/i18n';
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
import { checkInvariants, INVARIANTS } from '../../apps/server/src/db/invariants.ts';
import { INSTANCE_DB_FILE, openDatabase, WORKSPACE_DB_FILE } from '../../apps/server/src/db/sqlite.ts';
import { MESSAGES, onlyIn, setLanguage, visibleTexts } from '../../e2e/shell-helpers.ts';
import { copyPackage, isPackageErrorLine, type PackageCopy, type RunningPackage } from './run-package.ts';

type Lang = 'fi' | 'en';
type Key = keyof (typeof MESSAGES)['en'];

/** The limit of one language's run, the package's starts and stops included. */
const SCENARIO_TIMEOUT_MS = 180_000;

function m(lang: Lang, key: Key, params: Record<string, string | number> = {}): string {
  return MESSAGES[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`));
}

function runTag(): string {
  return Array.from({ length: 4 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
}

// --- calendar dates, written out (not the app's parser) ---------------------------------------

/** Today (`YYYY-MM-DD`) in `timeZone`. */
function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const utc = (date: string): Date => new Date(`${date}T00:00:00.000Z`);
const iso = (d: Date): string => d.toISOString().slice(0, 10);
function addDays(date: string, days: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}
/** 1 = Monday … 7 = Sunday. */
function weekday(date: string): number {
  return ((utc(date).getUTCDay() + 6) % 7) + 1;
}
/** The ISO week number: the week of the Thursday of the date's week, counted from that year's first Thursday. */
function isoWeekNumber(date: string): number {
  const thursday = utc(addDays(date, 4 - weekday(date)));
  const jan1 = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7) + 1;
}

/** A valid 2×2 RGBA PNG whose pixels come from `seed`. */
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

async function tabTo(page: Page, testId: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === testId) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`${testId} was not reached with Tab`);
}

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
    readonly pkg: RunningPackage,
    readonly w: string,
  ) {}
  private async get<T>(url: string, schema: { parse(v: unknown): T }): Promise<T> {
    const res = await this.pkg.api(`/api/w/${this.w}${url}`);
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
    const res = await this.pkg.api(`/api/w/${this.w}/attachments/${id}/content`);
    expect(res.status).toBe(200);
    return Buffer.from(await res.arrayBuffer());
  }
  async allTasks(): Promise<Task[]> {
    const tree = await this.tree();
    const ids = [tree.inbox.id, ...tree.items.map((i) => i.id)];
    return (await Promise.all(ids.map((id) => this.tasks(id)))).flat();
  }
}

/** A write of the run's seed through the package's API; it must answer 201. */
async function seed<T>(pkg: RunningPackage, apiPath: string, body: unknown, pick: (b: Record<string, unknown>) => T): Promise<T> {
  const res = await pkg.api(apiPath, { method: 'POST', body: JSON.stringify(body) });
  const json = (await res.json()) as Record<string, unknown>;
  expect(res.status, `seed ${apiPath}: ${JSON.stringify(json)}`).toBe(201);
  return pick(json);
}

test.use({ actionTimeout: 15_000 });

for (const lang of ['fi', 'en'] as const) {
  test(`T-018 O10: § 13 MVP acceptance day in ${lang} on the packaged app, system clock, own data: capture ten tasks, a meeting with carried-over topics, a commissioning log with screenshots, a site visit list; then no task without a container and every invariant holds`, async ({
    page,
  }) => {
    test.setTimeout(SCENARIO_TIMEOUT_MS);
    const started = Date.now();
    const tag = runTag();
    let copy: PackageCopy | null = null;
    let pkg: RunningPackage | null = null;
    const consoleErrors: string[] = [];
    const blocked: string[] = [];
    const packageLogs: RunningPackage['log'][] = [];
    try {
      copy = copyPackage();
      const dataDir = path.join(copy.work, 'data');
      pkg = await copy.start(dataDir);
      packageLogs.push(pkg.log);
      const base = pkg.url;
      const health = HealthResponse.parse(await (await pkg.api('/api/health')).json());
      expect(health.build, 'the packaged build').toBe('production');
      expect(path.resolve(health.dataDir).toLowerCase()).toBe(path.resolve(dataDir).toLowerCase());

      // The guards of e2e/fixtures.ts: console errors, and no request leaves the package.
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => consoleErrors.push(`page error: ${err.message}`));
      await page.route(
        (url) => url.hostname !== '127.0.0.1',
        (route) => {
          blocked.push(route.request().url());
          return route.abort();
        },
      );

      // --- The first start: the empty package shows the first-start screen; the workspace is made there.
      const workspaceName = `Työ ${tag.toUpperCase()}`;
      await page.goto(base);
      await expect(page.getByTestId('first-start')).toBeVisible();
      await page.getByTestId('first-start-name').fill(workspaceName);
      await page.getByTestId('first-start-create').click();
      await expect(page.getByTestId('workspace-header-name')).toHaveText(workspaceName);
      const list = WorkspaceListResponse.parse(await (await pkg.api('/api/workspaces')).json()).workspaces;
      expect(list.map((w) => w.settings?.name)).toEqual([workspaceName]);
      const workspace = list[0];
      if (!workspace?.settings) throw new Error('the workspace of the first start');
      expect(workspace.settings.features).toEqual(expect.arrayContaining(['meetings', 'sites']));
      const timeZone = workspace.settings.timeZone;
      const r = new Reader(pkg, workspace.id);

      // --- The run's seed through the API: a second project, a second site, the tag "kiire".
      const otherCode = `cm${tag}`;
      const otherProjectName = `Covec ${tag.toUpperCase()}`;
      const covec = await seed(pkg, `api/w/${workspace.id}/items`, { kind: 'project', name: otherProjectName, captureCode: otherCode }, (b) => (b['item'] as { id: string }).id);
      const otherSiteCode = `ts${tag}`;
      await seed(pkg, `api/w/${workspace.id}/sites/sites`, { name: `Toinen ${tag.toUpperCase()}`, captureCode: otherSiteCode }, (b) => b);
      const urgentName = 'kiire';
      await seed(pkg, `api/w/${workspace.id}/tags`, { name: urgentName }, (b) => b);

      // --- The day's dates, from today in the workspace's time zone (the system clock).
      const today = todayIn(timeZone);
      const friday = addDays(today, (5 - weekday(today) + 7) % 7);
      const tomorrow = addDays(today, 1);
      const nextMonday = addDays(today, 8 - weekday(today));
      const inTwoWeeks = addDays(today, 14);
      const weekNumber = isoWeekNumber(inTwoWeeks);
      const weekMonday = addDays(inTwoWeeks, 1 - weekday(inTwoWeeks));
      const inFiveDays = addDays(today, 5);
      const dotted = `${Number(inFiveDays.slice(8, 10))}.${Number(inFiveDays.slice(5, 7))}.`;
      const nextWeekMeeting = addDays(today, 7);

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

      // --- The start of the day: the app in the run's language. The browser clock is the system clock.
      await setLanguage(page, lang);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page.getByTestId('nav-tasks')).toHaveText(m(lang, 'nav.tasks'));

      // --- Preparation through the page: a project with a capture code, a site with a code, a person.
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
      const otherSite = allSites.find((s) => s.captureCode === otherSiteCode);
      if (!site || !otherSite) throw new Error('sites');

      await page.getByTestId('nav-people').click();
      await page.getByTestId('person-new').click();
      await page.getByTestId('person-name').fill(personName);
      await page.getByTestId('person-create').click();
      await expect.poll(async () => (await r.people()).people.map((p) => p.name)).toContain(personName);
      const people = await r.people();
      const timo = people.people.find((p) => p.name === personName)?.id;
      const me = people.mePersonId;
      const inbox = (await r.tree()).inbox.id;
      if (!timo || !me) throw new Error('people');

      // ==============================================================================================
      // Part 1: capture ten tasks, keyboard only.
      // ==============================================================================================
      const input = page.getByTestId('capture-input');
      const chips = page.getByTestId('capture-chips');
      const chip = (kind: string) => chips.locator(`[data-testid="capture-chip"][data-kind="${kind}"]`);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('a');
      await expect(input).toBeFocused();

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
      await expect(chip('date')).toHaveText(m(lang, 'capture.chip.due', { date: formatCalendarDate(lang, friday) }));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: 'Kalibroi painelähetin', place: projectName }));
      await expect(input).toHaveValue('');
      await expect(input).toBeFocused();

      interface Expected {
        line: string;
        title: string;
        place: string;
        fields: Partial<Task>;
      }
      const lines: Expected[] = [
        { line: `Vaihda venttiili V12 #${projectCode} +${siteCode} @${personFirst} huomenna`, title: 'Vaihda venttiili V12', place: projectName, fields: { containerId: project.id, siteId: site.id, ownerPersonId: timo, dueDate: tomorrow } },
        { line: `Tarkista kaapelointi #${projectCode} !2 ens viikolla`, title: 'Tarkista kaapelointi', place: projectName, fields: { containerId: project.id, priority: 2, dueDate: nextMonday } },
        { line: `Tilaa varaosat #${projectCode} >${personFirst}`, title: 'Tilaa varaosat', place: projectName, fields: { containerId: project.id, status: 'waiting', waitingPersonId: timo } },
        { line: `Mittaa tärinä +${siteCode} !3 vko ${weekNumber}`, title: 'Mittaa tärinä', place: m(lang, 'nav.inbox'), fields: { siteId: site.id, priority: 3, dueDate: weekMonday } },
        { line: 'Soita toimittajalle tomorrow', title: 'Soita toimittajalle', place: m(lang, 'nav.inbox'), fields: { dueDate: tomorrow } },
        { line: `Päivitä piirustukset #${otherCode} +${siteCode}`, title: 'Päivitä piirustukset', place: otherProjectName, fields: { containerId: covec, siteId: site.id } },
        { line: `Asenna anturi #${otherCode} +${otherSiteCode} ${dotted}`, title: 'Asenna anturi', place: otherProjectName, fields: { containerId: covec, siteId: otherSite.id, dueDate: inFiveDays } },
      ];
      for (const l of lines) {
        await page.keyboard.type(l.line);
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: l.title, place: l.place }));
        await expect(input).toHaveValue('');
      }
      await page.keyboard.type('Kirjaa mittaukset %kii');
      await expect(page.getByTestId('capture-suggestion')).toHaveCount(1);
      await expect(page.getByTestId('capture-suggestion')).toContainText(urgentName);
      await page.keyboard.press('Tab');
      await expect(input).toHaveValue(`Kirjaa mittaukset %${urgentName} `);
      await page.keyboard.type(`#${projectCode}`);
      await expect(chip('tag')).toHaveAttribute('data-state', 'set');
      await expect(chip('tag')).toHaveText(m(lang, 'tag.capture.chip', { name: urgentName }));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: 'Kirjaa mittaukset', place: projectName }));
      await expect(input).toHaveValue('');
      const tagged: Expected = { line: '', title: 'Kirjaa mittaukset', place: projectName, fields: { containerId: project.id } };
      const last: Expected = { line: `Käy läpi hälytykset #${projectCode} +${siteCode} next week`, title: 'Käy läpi hälytykset', place: projectName, fields: { containerId: project.id, siteId: site.id, dueDate: nextMonday } };
      await page.keyboard.type(last.line);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('capture-status')).toHaveText(m(lang, 'capture.created', { title: last.title, place: last.place }));
      await expect(input).toHaveValue('');
      const after = await r.allTasks();
      const created = after.filter((t) => !before.some((b) => b.id === t.id));
      expect(created).toHaveLength(10);
      const expected: Expected[] = [
        { line: '', title: 'Kalibroi painelähetin', place: projectName, fields: { containerId: project.id, siteId: site.id, priority: 1, dueDate: friday } },
        ...lines,
        tagged,
        last,
      ];
      const { tags, links } = await r.tags();
      const urgent = tags.find((x) => x.name === urgentName)?.id;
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

      // ==============================================================================================
      // Part 2: run a meeting with carried-over topics.
      // ==============================================================================================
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
      await page.getByTestId('backlog-new-text').focus();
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
      await page.unroute((url) => url.pathname === `/api/w/${workspace.id}/meetings/topics`);
      expect((await r.series(seriesId)).topics.map((t) => t.text)).toEqual([topics.carried, topics.discussed, topics.unticked]);
      // The first meeting, today by the system clock (the date field's default).
      await expect(page.getByTestId('series-new-meeting-date')).toHaveValue(today);
      await page.getByTestId('series-new-meeting').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('meeting-page')).toBeVisible();
      const firstMeeting = (await page.getByTestId('meeting-page').getAttribute('data-meeting-id')) ?? '';
      const agendaRows = page.getByTestId('agenda-topic');
      const agendaRow = (text: string) => agendaRows.filter({ has: page.getByTestId('agenda-topic-text').getByText(text, { exact: true }) });
      await expect(agendaRows.getByTestId('agenda-topic-text')).toHaveText([topics.carried, topics.discussed, topics.unticked]);
      await page.getByTestId('meeting-title').focus();
      await tabTo(page, 'agenda-topic');
      await page.keyboard.press('c');
      await expect(agendaRow(topics.carried)).toHaveAttribute('data-outcome', 'carried');
      await expect(agendaRow(topics.discussed)).toBeFocused();
      await page.keyboard.press('d');
      await expect(agendaRow(topics.discussed)).toHaveAttribute('data-outcome', 'discussed');
      await expect(agendaRow(topics.carried).getByTestId('agenda-topic-outcome')).toHaveText(`→ ${m(lang, 'agenda.outcome.carried')}`);
      await tabTo(page, 'meeting-editor');
      await page.keyboard.type(`Käytiin läpi ${topics.discussed}.`);
      await page.getByTestId('decision-new').focus();
      await page.keyboard.type(`Hankitaan anturit ${tag}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('decision-text')).toHaveText([`Hankitaan anturit ${tag}`]);
      await expect.poll(async () => (await r.meeting(firstMeeting)).meeting.bodyMd).toContain(`Käytiin läpi ${topics.discussed}.`);

      // The next meeting a week later.
      await page.getByTestId('meeting-series').click();
      await page.getByTestId('series-new-meeting-date').fill(nextWeekMeeting);
      await page.getByTestId('series-new-meeting').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('meeting-page')).not.toHaveAttribute('data-meeting-id', firstMeeting);
      const secondMeeting = (await page.getByTestId('meeting-page').getAttribute('data-meeting-id')) ?? '';
      await expect(agendaRows.getByTestId('agenda-topic-text')).toHaveText([topics.carried, topics.unticked]);
      await expect(agendaRow(topics.carried)).toContainText(m(lang, 'agenda.carriedCount', { count: 1 }));
      await expect(agendaRow(topics.unticked)).not.toContainText(m(lang, 'agenda.carriedCount', { count: 1 }));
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
      expect((await r.series(seriesId)).topics.map((t) => [t.text, t.state, t.carriedCount])).toEqual([
        [topics.carried, 'queued', 1],
        [topics.unticked, 'queued', 0],
      ]);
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

      // ==============================================================================================
      // Part 3: log a commissioning day with screenshots.
      // ==============================================================================================
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('Control+k');
      await page.keyboard.type(projectName);
      await expect(page.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'project');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('item-name')).toHaveText(projectName);
      await page.getByTestId('item-tab-log').click();
      await expect(page.getByTestId('log-new')).toHaveText(m(lang, 'log.new'));
      expect(await r.logEntries(project.id)).toEqual([]);
      await page.getByTestId('log-new').click();
      const entry = page.getByTestId('log-entry').first();
      const editor = entry.getByTestId('log-entry-editor');
      await expect(editor).toBeVisible();
      await expect(editor).toBeFocused();
      const shots = [screenshotPng(`${tag}-A-${lang}`), screenshotPng(`${tag}-B-${lang}`)];
      await page.keyboard.type(`Käyttöönotto ${tag}: pumput ajettu sisään.`);
      await page.keyboard.press('Enter');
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
      // The names come from the time of the paste; on the system clock the two pastes can fall in two
      // different seconds, so the second name is the first with `-2` only when they share the second.
      const linkPattern = /!\[(image-\d{8}-\d{6}(?:-2)?\.png)\]\(attachment:([0-9A-Z]{26})\)/g;
      await expect.poll(async () => [...((await r.logEntries(project.id))[0]?.bodyMd ?? '').matchAll(linkPattern)].length).toBe(2);
      const [logEntry] = await r.logEntries(project.id);
      if (!logEntry) throw new Error('the log entry');
      expect(logEntry.date).toBe(today);
      expect(logEntry.bodyMd).toContain(`Käyttöönotto ${tag}: pumput ajettu sisään.`);
      expect(logEntry.bodyMd).toContain('HMI:n hälytysnäkymä iltapäivällä.');
      const pasted = [...logEntry.bodyMd.matchAll(linkPattern)].map((x) => ({ name: x[1] as string, id: x[2] as string }));
      const ids = pasted.map((l) => l.id);
      const names = pasted.map((l) => l.name);
      expect(new Set(names).size, `two names: ${names.join(', ')}`).toBe(2);
      for (const name of names) expect(name.slice(6, 14), `${name}: the date of today`).toBe(today.replaceAll('-', ''));
      for (const [i, id] of ids.entries()) {
        const row = await r.attachment(id);
        expect(row).toMatchObject({ owner: { entity: 'note', id: logEntry.id }, storage: 'copy', mime: 'image/png', size: shots[i]?.length, inline: true, state: 'ok', filename: names[i] });
        expect((await r.attachmentBytes(id)).equals(shots[i] as Buffer), `attachment ${i + 1}: stored bytes equal the pasted bytes`).toBe(true);
      }
      await entry.getByTestId('log-entry-edit').click();
      await expect(entry.getByTestId('log-entry-edit')).toHaveAccessibleName(m(lang, 'log.edit'));
      await expect(entry.getByTestId('log-entry-body').getByTestId('view-attachment-image')).toHaveCount(2);
      for (const img of await entry.getByTestId('log-entry-body').getByTestId('view-attachment-image').all()) await expect(img).toHaveAttribute('data-state', 'ok');
      await page.getByTestId('item-tab-files').click();
      await expect(page.getByTestId('file-row')).toHaveCount(2);
      expect((await page.getByTestId('file-download').allTextContents()).sort()).toEqual([...names].sort());
      await expectAllIn(page, lang, 'part 3, the Files tab');

      // ==============================================================================================
      // Part 4: prepare the visit list of one site.
      // ==============================================================================================
      await page.getByTestId('nav-overview').click();
      await page.getByTestId('overview-sites-open').click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(m(lang, 'nav.siteVisit'));
      const visitLink = page.getByTestId('site-visit-link').and(page.locator(`[data-site-id="${site.id}"]`));
      await expect(visitLink).toHaveText(siteName);
      const siteOpen = expected.filter((e) => e.fields.siteId === site.id).map((e) => e.title);
      expect(siteOpen).toHaveLength(5);
      await expect(visitLink.locator('xpath=..').getByTestId('site-visit-open')).toHaveText(m(lang, 'site.group.open', { count: siteOpen.length }));
      await visitLink.click();
      await expect(page.getByTestId('site-page-name')).toHaveText(siteName);
      await expect(page.getByTestId('site-page-count')).toHaveText(m(lang, 'site.page.count', { count: siteOpen.length }));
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
      expect(todayIn(timeZone), 'the run crossed midnight in the workspace time zone; run it again').toBe(today);

      // ==============================================================================================
      // C3: the package stopped as a user stops it, the invariants on the files, the package started again.
      // ==============================================================================================
      await page.goto(`${base}api/health`);
      expect(await pkg.stop(), 'exit code of the stop').toBe(0);
      const instanceDb = openDatabase(path.join(dataDir, INSTANCE_DB_FILE), { readOnly: true });
      try {
        for (const w of list) {
          const db = openDatabase(path.join(dataDir, w.dir, WORKSPACE_DB_FILE), { readOnly: true });
          try {
            const ctx = { kind: 'workspace' as const, db, dataDir, instanceDb, workspaceId: w.id, workspaceDir: w.dir };
            expect(checkInvariants(ctx, INVARIANTS.filter((i) => i.id === 'task-container')), `${w.dir}: task-container`).toEqual({ checked: 1, violations: [] });
            const all = checkInvariants(ctx);
            // The times a waiting-on or done row is compared with, in the message (the system clock moves between two reads of it).
            const times = db.prepare('SELECT id, title, created_at, updated_at, waiting_since, done_at FROM task WHERE waiting_since IS NOT NULL OR done_at IS NOT NULL ORDER BY id').all();
            expect(all.violations, `${w.dir}: invariants; task times ${JSON.stringify(times)}`).toEqual([]);
            expect(all.checked).toBeGreaterThan(20);
            expect((db.prepare('SELECT count(*) FROM task WHERE container_id IS NULL').pluck().get() as number) ?? -1).toBe(0);
          } finally {
            db.close();
          }
        }
      } finally {
        instanceDb.close();
      }
      pkg = await copy.start(dataDir);
      packageLogs.push(pkg.log);
      const again = HealthResponse.parse(await (await pkg.api('/api/health')).json());
      expect(again.build).toBe('production');
      expect(again.invariants.ok).toBe(true);
      expect(again.invariants.checked).toBeGreaterThan(20);
      const day = (await new Reader(pkg, workspace.id).allTasks()).filter((t) => !before.some((b) => b.id === t.id));
      expect(day.map((t) => t.title).sort()).toEqual([...expected.map((e) => e.title), onSiteTitle].sort());
      expect(await pkg.stop(), 'exit code of the second stop').toBe(0);
      pkg = null;

      expect(consoleErrors, 'browser console errors').toEqual([]);
      expect(blocked, 'requests that left 127.0.0.1').toEqual([]);
      const errorLines = packageLogs.flat().filter(isPackageErrorLine).map((l) => l.text);
      expect(errorLines, 'error lines of the package').toEqual([]);
      const seconds = (Date.now() - started) / 1000;
      test.info().annotations.push({ type: 'duration', description: `${seconds.toFixed(1)} s` });
      console.log(`T-018 O10 acceptance day on the package (${lang}), ${today} in ${timeZone}: ${seconds.toFixed(1)} s`);
    } finally {
      const info = test.info();
      if (info.status !== info.expectedStatus) {
        await info.attach('package.log', { body: packageLogs.flat().map((l) => `[${l.stream}] ${l.text}`).join('\n'), contentType: 'text/plain' });
      }
      if (pkg) await pkg.stop().catch(() => undefined);
      copy?.remove();
    }
  });
}
