# Environment and commands

> **Purpose:** the one place for build, run and verification commands.
> **Audience:** agents and the owner.
> **Update when:** a command is added or changes. Other documents link here; they do not copy commands.

## Machines

| Machine | Use | Notes |
|---|---|---|
| Owner's own PC (Windows 11) | All development | Node.js is installed here for development only |
| Work laptop (Windows) | Running the packaged work install | Nothing is developed here (spec § 15). Only packaged builds are copied to it |
| Own server (Linux, Docker) | Running the personal install | Behind Traefik and Authelia; the app has its own login (`D-004`, `D-018`) |

## Commands

Run every command from the repository root. The shell can be PowerShell or Bash; the commands are the same.
§ Package has the package, Docker and release commands of [`T-018`](tasks/T-018.md).

### Install

Needs Node.js 22.12 or later and npm. The network is needed here, and in the first `npm run package` of each target (§ Package), and nowhere else.

```
npm ci
npx playwright install --only-shell chromium
```

`npm ci` installs the exact versions in [`package-lock.json`](../package-lock.json). The root [`.npmrc`](../.npmrc)
sets `ignore-scripts=true`, so `better-sqlite3` uses its prebuilt binary and nothing is compiled (`D-024`). The second command
downloads the headless Chromium that the end-to-end suite uses, into `%LOCALAPPDATA%\ms-playwright`
(Linux: `~/.cache/ms-playwright`). Run it again when `@playwright/test` changes version.

To add a dependency: `npm install <name>` for the root tools (`-D`), or `npm install -w @valmu/<workspace> <name>`
for one workspace. Then run `npm run licences`.

### Check

The one command an agent runs after every change and before calling work done (spec § 12.8):

```
npm run check
```

| Property | Value |
|---|---|
| Suites, in order | `typecheck`, `lint`, `licences`, `unit`, `api`, `migration`, `build-web`, `e2e` |
| Exit code | 0 only when every suite passes |
| Summary | Printed at the end: one line per suite with its count, failed and skipped, then each failure with file, line, message and artefact paths |
| Report | `test-results/check-report.json`: `ok`, `suites[]` (`name`, `ok`, `count`, `unit`, `failed`, `skipped`, `log`), `failures[]` (`suite`, `test`, `file`, `line`, `message`, `artefacts[]`) |
| Raw output | `test-results/check/<suite>.log`, and the Vitest and Playwright JSON reports beside them |
| Zero tests | A suite that finds no tests fails. A skipped test fails its suite |
| Isolation | Every suite runs without a display, a person or the network. No `VALMU_` variable of the calling shell reaches a suite |
| Some suites only | `npm run check -- --suites api,migration` runs the named suites in the usual order (`e2e` adds `build-web`); an unknown name exits with code 2. The CI jobs use it (`T-038`) |
| Duration | About 400 seconds on the development PC as of 2026-11-14 (commit `5e9bbe3`) |

`test-results/` is deleted at the start of every run and is not committed.

### Test

Narrower commands, one suite each. Each exits non-zero on failure.

| Suite | Command | One file |
|---|---|---|
| Type check (every workspace and the root scripts) | `npm run typecheck` | — |
| Lint ([Biome](https://biomejs.dev)) | `npm run lint` | `npx biome lint <path>` |
| Licence check (spec § 15) | `npm run licences` | — |
| Unit (Vitest) | `npm run test:unit` | `npm run test:unit -- <path>` |
| API (Vitest, real server processes on isolated instances) | `npm run test:api` | `npm run test:api -- <path>` |
| Migration (Vitest, spec § 12.2: runner, update safeguards, invariants, seed, golden fixtures, interrupted migration) | `npm run test:migration` | `npm run test:migration -- <path>` |
| End-to-end (Playwright, headless Chromium) | `npm run test:e2e` | `npx playwright test <path>` after `npm run build:web` |

Start time with stored attachment files (`T-036`): `npm run timing:attachments -- --gb <n>` (`--file-mb`, default 10; `--keep` keeps the folder). Not part of `check`. It needs the data plus 2 GB free in the system temp folder; take the check lock first. On the development PC (2026-11-14), 10 GB: first `/api/health` after 0.583 s, background hash done after 11.4 s.

PDF of a print layout (`T-031`): `pdfPages(await page.pdf({ preferCSSPageSize: true }))` of `e2e/pdf-text.ts` gives each page's text and size. Reset print emulation with `page.emulateMedia({ media: null })`, not `'screen'`: an emulated `screen` is also the media of `page.pdf()`.

Where tests live:

| Kind | Path |
|---|---|
| Unit | `apps/*/test/unit/`, `packages/*/test/`, `scripts/test/` |
| API | `apps/*/test/api/` |
| Migration | [`apps/server/test/migration/`](../apps/server/test/migration/); golden fixtures in `fixtures/v<version>/` there |
| End-to-end | [`e2e/`](../e2e/); import `test` and `expect` from [`e2e/fixtures.ts`](../e2e/fixtures.ts), never from `@playwright/test`. The task editor is a modal dialog (`D-093`): a test that uses the page behind it closes it first with `closeEditor(page)` of [`e2e/shell-helpers.ts`](../e2e/shell-helpers.ts) |
| Screenshot baselines | `e2e/<spec>.ts-snapshots/`, one set per environment: `-chromium-win32.png` (Windows: the development PC and the GitHub runner) and `-chromium-linux-docker.png` (inside the check image of § Package, on the development PC and in CI). On Linux outside the check image the screenshot tests skip (`D-082`). The Windows shell images are 1280 × 897 as of 2026-11-15 (`T-045`) |

**Screenshot baselines** (spec § 12.8). After a change that alters a screen on purpose, run
`npm run build:web`, then `npx playwright test <spec file> --update-snapshots`, look at the new images,
and commit them with the change; name them in the task's Log. This writes the Windows set only; the Linux
set comes from the check image (below).

The comparison has no tolerance (`threshold: 0` in [`playwright.config.ts`](../playwright.config.ts)): one
changed pixel fails it. Before the image, the test applies [`e2e/screenshot-fonts.css`](../e2e/screenshot-fonts.css)
with `applyScreenshotFonts` of [`e2e/screenshot-fonts.ts`](../e2e/screenshot-fonts.ts). Its rules for the
platform set the fonts to ones that every machine of that platform has: Segoe UI and Consolas on Windows,
Liberation Sans and Liberation Mono on Linux. So the development PC and the GitHub Windows runner draw the
same pixels. On Linux, screenshots are compared only inside the check image of § Package (`D-082`): it
writes `/etc/valmu-check-image`, and there the baseline names end in `-docker`
([`e2e/check-image.ts`](../e2e/check-image.ts)). On Linux outside it the screenshot tests skip with the
reason `D-082: …`; `check` allows that skip there only, and fails on it inside the check image.
The Linux fonts come from the Debian package `fonts-liberation`, which the check image installs
(`npx playwright install --with-deps` also asks for it, with other fonts, as of Playwright 1.65). Two checks in
`e2e/screenshot-fonts.ts` run before an image is compared:

| Check | Fails when |
|---|---|
| `expectScreenshotFonts` (blank page) | A pinned face, regular or bold, is not installed, or text of the family is not drawn with it |
| `expectPageFonts` (the shell itself) | The text of a heading, a navigation entry, body text or monospace text is drawn with another family, or text of weight 600 or more with a regular face. The message lists each element with its `font-family`, `font-weight` and the font Chromium drew it with (`CSS.getPlatformFontsForNode`) |

On Linux, [`e2e/screenshot-fonts-report.sh`](../e2e/screenshot-fonts-report.sh) prints what `fc-match`
gives for the pinned families at each weight, the generic families and `system-ui`; the check image build
runs it. The shell image is as tall as the sidebar's content, so the whole sidebar is
in it; its height therefore changes when the sidebar gets longer.

**Linux baselines from the check image** (`D-082`). A run with a missing baseline writes it, and that
test fails. On the development PC, with Docker Desktop running:

1. Remove the `-chromium-linux-docker.png` files to be made again, and commit (`npm run check:docker`
   builds from `HEAD` and refuses a tree that differs from it).
2. `npm run check:docker` (§ Package). It fails and leaves each written image in
   `test-results/docker/new-baselines/e2e/<spec>.ts-snapshots/`.
3. Look at each image, copy it into `e2e/<spec>.ts-snapshots/`, commit, and name the images in the task's Log.
4. `npm run check:docker` again; it must pass.

A CI run that writes a missing baseline keeps it as the artefact `new-baselines-docker` (Windows:
`new-baselines-windows-latest`): `gh run download <run id> -n new-baselines-docker -D <new empty folder>`.
The failure artefacts of each CI job are kept as `test-results-<os>-<part>` and `test-results-docker-<part>`,
where `<part>` is `static-unit-api`, `migration` or `e2e` (`T-038`).
The suite logs of every Windows and Ubuntu job, passed or failed, are kept for 30 days as `check-logs-<os>-<part>`:
`test-results/check/<suite>.log` and the check report (`T-056`). What a test prints, for example the times of the
HTTP crash test, is only there: `gh run download <run id> -n check-logs-windows-latest-static-unit-api -D <new empty folder>`.
The Docker jobs keep their logs only when they fail.

**Message keys** (spec § 6.2). A user-facing string is a key in both
[`packages/i18n/src/fi.json`](../packages/i18n/src/fi.json) and [`en.json`](../packages/i18n/src/en.json),
used in the code as `t('key')` or `msg('key')`. The `unit` suite fails on a key that the code uses and a
file lacks, and on a key that no code uses ([`packages/i18n/test/keys.test.ts`](../packages/i18n/test/keys.test.ts)).

**Isolated instance.** Tests start the server through `startIsolatedInstance()` of
[`packages/testkit`](../packages/testkit/src/instance.ts): a new temporary data directory
(`<system temp>/valmu-test-*`, removed on stop), a free port, seed data and a fixed clock
(`2026-01-15T09:00:00.000Z` unless the test sets another). The migration suite works on SQLite
files in `<system temp>/valmu-migration-*`, removed after each test.

**Test server bundle** (`T-038`, `D-056`). The API and end-to-end suites bundle the server once per run in
their global setup ([`apps/server/test/api/global-setup.ts`](../apps/server/test/api/global-setup.ts),
[`e2e/global-setup.ts`](../e2e/global-setup.ts)); each test server then starts `node <bundle>`, a development
build of the current sources. Outside those suites (`npm run dev`, a single script) the server starts from
the sources under `tsx`. `startIsolatedInstance` copies a seeded template made once per process for each
seed, clock and workspace count; the copy equals a new seed
([`packages/testkit/test/template.test.ts`](../packages/testkit/test/template.test.ts)).

**Golden fixture.** `npm run fixture` writes the seeded databases of the current app version to
`apps/server/test/migration/fixtures/v<version>/` with their canonical dump `dump.json` and the stored attachment files (`D-099`). It refuses
when that folder exists: a fixture is never regenerated (spec § 12.2). Run it at a release (spec § 12.6 step 3).

| Test kit helper | Use |
|---|---|
| `instance.token`, `instance.api(path, init)` | The per-install token, and `fetch` with the token header set |
| `startIsolatedInstance({ dataDir })` | Restart on an existing data directory; `stop()` leaves it in place |
| `startIsolatedInstance({ env: { VALMU_TEST_ROUTES: '1' } })` | Adds the development-only routes under `/api/test` (an in-memory note that publishes change events) and under `/api/w/<workspace id>/test` (`container` rows through the write path; one route pair per optional feature, behind its feature toggle; the rows made there count as that feature's rows in `GET /api/w/<workspace id>/feature-rows`) |
| `startIsolatedInstance({ env: { VALMU_TEST_ROUTES: '1', VALMU_TEST_ATTACHMENT_HASH: 'manual' } })` | Holds the background hash of the attachment files until `POST /api/test/attachment-hash/start`, which answers when the hash is done (`T-036`) |
| `VALMU_TEST_ROUTES=1` with a fixed clock | `POST /api/test/clock {now}` moves the injected clock (`GET /api/health` `now` shows it); `POST /api/test/recurring/tick` ticks the recurring-task scheduler; `POST /api/test/recurring/run` runs the generator for every workspace now (`T-022`) |
| `waitForAttachmentHash(instance)` | Waits until `GET /api/health` reports `attachmentHash.state` `done` and returns that answer. A test that changes, removes, renames or links a stored attachment file or a workspace's `files` folder while the server runs calls it first; otherwise the background hash can report the change as an error line on a slower machine (`T-036` L8, `D-068`) |
| `lateCloseEvents(page, ms)` (`e2e/shell-helpers.ts`) | Holds the `close` event of every `<dialog>` for `ms` before the page gets it; `delivered()` counts the held events the page has got. Call before `page.goto`. Chromium sends that event with the next animation frame, which comes late on a slow runner (`T-012` L12, `D-070`) |
| `lateAnswers(page, pattern, method, ms)` (`e2e/shell-helpers.ts`) | Holds the browser's copy of each matching answer for `ms` after the server has answered; `answered()` counts the answers the page has received. Reproduces a failure that happens only on the slow CI runners (`T-019` L12, `D-068`) |
| `startIsolatedInstance({ workspaces: 5 })` | Seeds 1 to 5 workspaces (default 2); their names are `WORKSPACE_NAMES` of the test kit |
| `startIsolatedInstance({ empty: true })` | Starts without seed data: the first start of a new install (no workspace) |
| `SEED_ITEMS`, `SEED_FOLDERS` | The names of the seeded projects, areas and folders of each workspace (`T-010`): folders three deep, an empty one and one in the trash, an area that was a project, items in the trash, the owner's pins |
| `SEED_TASKS` | The titles of the seeded tasks of each workspace (`T-011`): tasks in the Inbox, a project and an area, a parent with subtasks in every state and one in the trash, a task in the trash, a task moved from the Inbox to a project; the project in the trash with a task and subtask deleted with it and a task deleted on its own before it (`T-026`) |
| `SEED_PEOPLE`, `SEED_ORGANIZATIONS` | The names of the seeded people and organizations of each workspace (`T-014`): the person of each user ("me" is the owner's), a person with every field and one without an organization, one edited, one in the trash, organizations of every kind and one in the trash. Each task is owned by "me" except one; the `waiting` task waits on a person |
| `SEED_NOTES` | The seeded notes of each workspace (`T-015`): a note with entity links, a mention, raw HTML and a footnote; a reference note in an area; log entries of two dates (one with a code block and a table) and one in the trash; journal pages for 2026-01-14 and 2026-01-15, with their link rows |
| `SEED_SITES`, `SEED_LOCATIONS`, `SEED_SITE_TASKS` | The seeded sites of each workspace (`T-013`): codes `pj` and `kl`, two names with one prefix (`+kivi` is ambiguous), an archived site with an open task, a site in the trash with its location; locations of one site (one archived, one in the trash); the default site of `Energiamittaus`; open tasks of one site in two projects and one task on another site. The new tasks have no owner |
| `SEED_ATTACHMENTS`, `SEED_PNG`, `SEED_PDF` | The seeded attachments of each workspace (`T-016`): a 1×1 PNG (`SEED_PNG`) on the newest log entry of `Covec-linja` and again on the task `Asennus` (one file, two rows), a CSV file on the project, a copy in the trash, and two references of the file root `onedrive` (set to the folder `onedrive` of the data directory, which the seed does not create): `referencePath` (content `SEED_PDF` once a test writes it) and `missingPath` (never there) |
| `SEED_TAGS`, `SEED_VIEWS` | The seeded tags and saved views of each workspace (`T-019`): `kiire` on two tasks and the project `Covec-linja`, `turvallisuus` on two tasks and removed from a third (its link in the trash), a name with a space and `ä` on nothing, a tag in the trash with its link; the five built-in views; a pinned view of Covec-linja with `kiire`, grouped by owner; a view whose filter names the project in the trash; a view in the trash |
| `SEED_RECURRING` | The seeded recurring templates and dependencies of each workspace (`T-022`): two templates with past occurrences in October–December 2025, one live dependency and one removed dependency |
| `SEED_SWITCHED` | A single meeting of the area `Tehdas IT` with an attendee and an open action item, switched to a note (`T-020`); its meeting half is hidden and, being linked, it is not in the tree |
| `SEED_MEETINGS` | The seeded meetings of each workspace (`T-017`): a series with three meetings (2026-01-01, -08, -15) and default attendees; a topic carried over in two meetings and discussed in the third, one discussed in the first, one carried in the newest, a queued one, one in the trash; the newest meeting is linked to the area `Lämmitys` and has notes with an action item turned into a task (no owner) and a decision; a second series without meetings; the series has a default location, the newest meeting a location of its own and a free-text attendee (`T-066`) |
| `SEED_THEME` | The name of the seeded custom theme (`T-067`): it belongs to the second user, who uses it; the owner has none |
| `test.use({ instanceOptions: { workspaces: 5 } })` (end-to-end, [`e2e/fixtures.ts`](../e2e/fixtures.ts)) | The options of `startIsolatedInstance` for the tests of one `describe`; `beforeStart` damages the seed before the start |
| `test.use({ expectedServerErrors: /…/, expectedConsoleErrors: /…/ })` (end-to-end) | One pattern each of the server error lines and browser console errors that a test causes on purpose; any other one still fails the test |
| `openApp(page, instance, path)`, `appReady(page)` ([`e2e/shell-helpers.ts`](../e2e/shell-helpers.ts)) | Opens a path with the seeded workspace that has every feature active, and waits until the shell shows the active workspace |
| `openEventStream(instance)` | Opens `GET /api/events`; `next(match)` waits for a change event |
| `rawRequest({ port, path, headers })` | One request with exactly the given headers, any `Host` included |
| `readLogFiles(dataDir)` | The text of each file in `<dataDir>/logs` |

Every server the test kit starts has `VALMU_BROWSER_OPENER=log`, so no test opens a browser or a file. It also has `VALMU_KEYSTORE=memory` (the backup key is never in a real keystore; a restart empties it) and `VALMU_SCHEDULE=off`; with `VALMU_TEST_ROUTES=1`, `POST /api/test/schedule/tick` runs the nightly jobs that are due at the instance's clock (`T-029`). A file root of a test (`T-016`) is a folder of the instance's own temporary data directory.

**End-to-end failure artefacts.** A failed end-to-end test leaves these files in its folder under
`test-results/e2e/<test>/`; the check report lists them for each failure.

| File | Content |
|---|---|
| `test-failed-1.png` | Screenshot at the failure |
| `trace.zip` | Playwright trace; open with `npx playwright show-trace <path>` |
| `browser-console.log` | Every browser console message and uncaught page error |
| `server.log` | Every line the server wrote, JSON per line |
| `database-dump.json` | The data directory: every file with size and SHA-256, and a canonical dump of every `.db` file (schema, then every row as SQL literals in a fixed order) |

A browser console error, an uncaught page error, a request to any host other than the instance, or a
server `error` log line fails the test even when its assertions pass.

### Develop

```
npm run dev
```

Starts the server on an isolated instance (temporary data directory `<system temp>/valmu-dev-*`, free
port, seed 1, system clock) and the Vite dev server for the client, with hot reload. It prints the app
URL, the health URL and the data directory, and one machine-readable line:

```
VALMU_DEV {"url":"http://127.0.0.1:5173/","apiUrl":"http://127.0.0.1:<port>/","health":"http://127.0.0.1:<port>/api/health","dataDir":"...","seed":1,"clock":"system","mode":"dev"}
```

| Command | What it does |
|---|---|
| `npm run dev` | Server and Vite dev server; open `url` |
| `npm run serve` | Builds the client, then the server alone serves it on one URL (what the packaged app does) |
| `npm run dev -- --clock 2026-01-15T09:00:00Z --seed 2` | Fixed clock and another seed; also works with `serve` |
| `npm run build` | Licence check, type check and client build. Fails on a licence outside the approved list |
| `npm run build:web` | Client build only, into `apps/web/dist/` |

Read the app's state with `GET <apiUrl>api/health`. It returns `status`, `version`, `build`, `schemaVersion`
(`instance`, `workspace`), `dataDir`, `invariants` (`ok`, `checked`, `checkedAt`, `source` `start` or `check`, `checkPath`),
`readOnly` (each database open read-only after a failed update, with the failed step) and `now` (the server's clock).
`POST /api/invariants/check` (with the token) runs every invariant now; health then reports that result.
`POST /api/w/<workspace id>/search/rebuild` (with the token) rebuilds the full-text index of one workspace from its tables
and answers `{ documents, ms }` (`T-028`); the invariant `search-index` says whether the index equals the tables. The index
tables (`search_*`) are derived data: the canonical dump, the content comparison of an update and the backup row counts leave them out.

Every other API request needs the header `x-valmu-token` with the content of `<dataDir>/install-token`, and
the server refuses (403) a `Host` or `Origin` other than its own loopback address and port. In `npm run dev` the
Vite page gets the token and the Vite proxy presents the page's requests with the server's own `Host` and `Origin`.

| File in the data directory | Written by |
|---|---|
| `install-token` | The first start: the per-install token (43 characters, base64url) |
| `logs/valmu-YYYY-MM-DD.log` | The running server: every log line, JSON, a new file per UTC day of the server clock, 14 days kept |
| `<workspace dir>/files/<sha256>` | An upload (`T-016`): each copied attachment file once, named by its SHA-256; `.upload-*.tmp` while it is written (removed at the next start if a stop cut it off) |
| `backup-key.json` | Setting up backup encryption (`T-029`), or a restore on the first-start screen (`T-039`), which takes them from the restored instance backup: the KDF parameters, salt and key check; no secret |
| `backup-key.dpapi` | Windows, `VALMU_KEYSTORE=system`: the backup keys, the one in use and earlier ones, protected by DPAPI for the user |
| `backup-key.local` | Linux, "Remember on this computer" (`T-069`): the backup keys, not encrypted, mode 0600; also `VALMU_KEYSTORE=file` of the tests. In no backup and no export |
| `backup-key.dpapi.unreadable`, `backup-key.local.unreadable` | A key file that could not be read when the passphrase was typed (`T-069`): moved aside, never overwritten |
| `backup.log` | Every backup, export and restore run, JSON lines, IDs only |
| `backups/<workspace id>/`, `backups/instance/` | The default backup targets: `valmu-<id>-<time>.vbak` (encrypted; the newest 30 kept) and `files/<keyed hash>.venc` (each attachment once) |
| `<workspace dir>/pre-restore-<time>.db`, `pre-restore-instance-<time>.db` | A restore: the state before it (the newest 10 kept) |
| `.backup-tmp/`, `.restore-tmp/`, `restore-pending/` | While a backup or restore runs; a restore of the instance database waits in `restore-pending/` for the next start. The first two are removed at every start |
| `first-start-restore/` | A restore from the first-start screen (`T-039`): `state.json` (the step reached, with the unencrypted header fields of the chosen backups; no secret) and `uploads/` (uploaded backup files). Removed when the run ends; the uploads also once every workspace is restored |

A second start on a data directory that a running server holds opens nothing in it: it prints
`{"msg":"already running","url":...}`, opens the browser at that URL and exits with code 0 (code 3 when the
running process gave no URL). The lock is a named pipe (Windows) or a Unix socket that the operating system
releases when the process ends. On Linux the socket is the file `.instance.sock` in the data directory (in the
system temp folder when that path is 100 bytes or longer); it has no content to read.

A restore of the instance database from the first-start screen (`T-039`) restarts the server inside its own process: it closes, then starts again on the same port with the lock held, and prints a second `listening` line. This is the same in `npm run dev`, the tests, the package and Docker.

Stop with Ctrl+C; that removes the temporary data directory. A killed process tree leaves
`<system temp>/valmu-dev-*` behind; delete that folder.

### Server environment variables

| Variable | Default | Meaning |
|---|---|---|
| `VALMU_DATA_DIR` | The real data directory: `%LOCALAPPDATA%\Valmu`, Linux `$XDG_DATA_HOME/valmu` | Data directory |
| `VALMU_PORT` | `4870` | TCP port; `0` picks a free port |
| `VALMU_BIND` | `127.0.0.1` | Bind address. Only `127.0.0.1` and `::1` are accepted until the app has its own login (spec § 3) |
| `VALMU_CLOCK` | System clock | Fixed time, ISO 8601. Development build only |
| `VALMU_WEB_DIR` | None | Folder with the built client to serve |
| `VALMU_ALLOW_REAL_DATA` | Unset | `1` lets a development build start on the real data directory. No test and no script sets it |
| `VALMU_TEST_ROUTES` | Unset | `1` adds the routes under `/api/test` and `/api/w/<workspace id>/test`. Development build only |
| `VALMU_TEST_ATTACHMENT_HASH` | Unset | `manual` holds the background hash of the attachment files until `POST /api/test/attachment-hash/start` (`T-036`). Needs `VALMU_TEST_ROUTES=1`; development build only |
| `VALMU_AUTH` | `none` | `none`: every request acts as the one local user. Any other value is refused; `password` comes with v0.2 (spec § 3) |
| `VALMU_BROWSER_OPENER` | `system` | How a second start opens the browser, and how "Open" opens a referenced file (`T-016`): `system` (the default browser or program) or `log` (a log line with the attachment ID only, the test stand-in) |
| `VALMU_ATTACHMENT_MAX_BYTES` | `104857600` (100 MB) | The largest file an upload may have (spec § 11); a larger one is refused with 413 `file-too-large` |
| `VALMU_STOP_ON_STDIN_END` | Unset | `1`: the server stops cleanly when its stdin closes. The launcher of the package sets it (§ Package) |
| `VALMU_KEYSTORE` | `system` | Where the backup key is kept (`T-029`): `system` (Windows: DPAPI of the user, file `backup-key.dpapi`; Linux: the passphrase file below; else the user's keyring through `secret-tool` of libsecret-tools; while that cannot be used, memory, with a warning in the log, and another attempt before a backup, with a typed passphrase and on "Try again"; `T-018` O12, `T-069`), `memory` (the test stand-in; the test kit and the packaged-build test set it) or `file` (a test stand-in that survives a restart, `backup-key.local`; development build only) |
| `VALMU_BACKUP_DIR` | `<data dir>/backups` | Parent of the default backup targets: `<it>/<workspace id>/` and `<it>/instance/`. A workspace's own backup folder (Settings → Backups & status) replaces its default. The Docker install sets a bind mount (spec § 3) |
| `VALMU_BACKUP_PASSPHRASE_FILE` | `/run/secrets/valmu_backup_passphrase` | Linux and Docker: a file with the backup passphrase (a Docker secret). Used when it exists |
| `VALMU_SCHEDULE` | `on` | `off`: no nightly backup and export (02:00 in each workspace's time zone, first check 1 minute after the start, then every 10 minutes). The test kit sets `off` |
| `VALMU_TEST_BACKUP_FAULT` | Unset | `enospc` or `eacces`: every write to a backup or export folder fails like a full or read-only disk. Development build only |

**A development build refuses to start on the real data directory**, or on any folder inside it, and
exits with code 2. Every run from source is a development build. `npm run dev`, `npm run serve` and the
tests always pass a temporary `VALMU_DATA_DIR`.

### Name check

The pre-push hook of `T-042` C6 refuses a push whose commits add a name of a private list: names that must not be in the repository. The list is a stems file outside the tracked tree, one JavaScript regular expression per line, case-insensitive; it is kept outside the repository, never here. Without it the check prints `name check: did not run` and lets the push through.

| Step | Command | Pass |
|---|---|---|
| Install the hook in a clone (once) | Copy the stems file to `.git/info/name-stems`, then `npm run hooks:install` (sets `core.hooksPath` to [`.githooks`](../.githooks/pre-push)) | `git config core.hooksPath` prints `.githooks` |
| Check the tracked files of the working tree | `npm run name-check` | `name check: passed: <n> patterns, <n> tracked files` |
| Check what some commits add | `npx tsx scripts/name-check.ts range <rev>...` | `name check: passed` |
| The hook itself | `git push`: [`.githooks/pre-push`](../.githooks/pre-push) runs `scripts/name-check.ts pre-push` on the commits the push sends | A finding prints `name check: <commit> <file>:<line>: <text>` and stops the push (exit 1) |

`VALMU_NAME_STEMS=<path>` reads the stems from another file. The logic is in [`scripts/name-check-core.ts`](../scripts/name-check-core.ts) with its unit test in `scripts/test/name-check.test.ts` (invented stems only).

## Starting work

```
git status
git log --oneline -10
```

The remote is `github` (GitHub, `D-038`). Before starting work: `git fetch github`, then `git merge --ff-only github/main`. Only the owner pushes. A push to `main` runs the workflow `ci`; read it with `gh run list` and `gh run view <id> --log-failed`. To start it by hand: `gh workflow run ci --ref main`.

## Package

The package, Docker and release commands of [`T-018`](tasks/T-018.md) (`D-020`, spec § 3.2, § 12.6, § 12.7). From the repository root,
PowerShell or Bash. Output goes to `dist/` (not committed). The throwaway spike of [`T-003`](tasks/T-003.md) keeps its own commands in
[`spikes/packaging/README.md`](../spikes/packaging/README.md).

| Step | Command | Pass |
|---|---|---|
| Build the package of this machine | `npm run package` | `dist/package/valmu-<version>-win-x64/` and `valmu-<version>-win-x64.zip` (on Linux `-linux-x64/` and `.tar.gz`); it prints the sizes, the number of notices and `load check with the bundled runtime: v22.22.0 sqlite …` |
| Build other targets | `npm run package -- --target linux-x64` (also `win-x64`, `linux-arm64`, `all`) | The folder and archive of each target. A package of another platform is not started |
| Packaged-build test (`T-018` C1, C2, C3) | `npm run test:package` | Exit code 0 and `PACKAGED-BUILD TEST PASSED`. `-- --keep` keeps the temporary folder. The check "T-039 first-start restore" drives the package's first-start screen in Playwright's headless Chromium (§ Install) |
| Acceptance day on the package (`T-018` O10, `T-032` F15) | `npm run test:package-acceptance` after `npm run package` | `2 passed`: the scenario of `T-032` in Finnish and English against a copy of the package of this machine, started by its launcher on an empty data directory, on the system clock (the scenario and its config are in [`scripts/package/`](../scripts/package/acceptance-day.spec.ts)). Not in `check`. Failure artefacts in `test-results/package-acceptance/` |
| Files of another platform's package (C2) | `npm run test:package -- --target linux-x64 --files-only` | `PACKAGE FILES CHECK PASSED`: SHA-256 of every file and the notices; the package is not started |
| Docker image (Linux package first) | `docker build --build-arg VERSION=<version> -t valmu:<version> .` | Image `valmu:<version>`. Run in CI (`T-018` L38), and on the development PC on 2026-12-23 with a local base image and without the `# syntax` line (`T-060` L2) |
| Packaged-build test of the image (Linux host) | `npm run test:package -- --docker valmu:<version>` | `PACKAGED-BUILD TEST PASSED`. Passed in CI on 2026-11-13 (`T-018` L38). It ends with the check of the Docker passphrase file (`T-018` O12) |
| Docker passphrase file only (any host with Docker) | `npm run test:package -- --docker valmu:<version> --passphrase-file-only` | `DOCKER PASSPHRASE FILE CHECK PASSED`: the image with a passphrase file at `/run/secrets/valmu_backup_passphrase` sets up the key from it, writes a backup, has the key again after a restart, and has none with another file |
| Every suite in the check image, a Debian container (`T-018` O7, `T-052`) | `npm run check:docker` (`-- --suites <list>` as in § Check) | Exit code 0 and `check: PASS`. See *Docker check* below |
| Real backup keystore (`T-029`, `T-018` O12) | `npm run smoke:keystore` | `KEYSTORE SMOKE TEST PASSED`: on Windows DPAPI protects and unprotects 32 random bytes in a temporary folder; on Linux `secret-tool` stores, reads back and clears them in the keyring of the desktop session (fails with the reason when the keyring cannot be used); `SKIPPED` on Linux without `secret-tool`. Not in `check` |
| Real tray icon (Windows desktop session) | `powershell -NoProfile -ExecutionPolicy Bypass -File dist/package/valmu-<version>-win-x64/app/tray.ps1 -SelfTest` | `TRAY SELF-TEST OK` |

**Docker check** (`npm run check:docker`, [`scripts/docker-check.ts`](../scripts/docker-check.ts), `D-082`).
Needs Docker Desktop running. It is a full check: never run it beside another check.

| Step | What it does |
|---|---|
| Tree | Refuses (exit 2) when the working tree differs from `HEAD`; `-- --allow-dirty` runs anyway. The image is built from `git archive HEAD`: the committed files with LF line ends, as the CI checkout has them, and the committed screenshot baselines only |
| Lock | Takes the check lock `%TEMP%\valmu-check.lock` (a `mkdir`, as `.claude/skills/coordinate/verify.sh` does), waits while another check holds it, and gives up after 60 minutes (exit 3). The lock is removed at the end, on failure and on `Ctrl+C` |
| Build | `docker build -f packaging/docker/check.Dockerfile -t valmu-check -`. The base image is pinned by digest in [`check.Dockerfile`](../packaging/docker/check.Dockerfile); the image sets `LANG=C.UTF-8`, installs the screenshot fonts (§ Test) and writes `/etc/valmu-check-image` |
| Run | `npm run check` in the container `valmu-check-run`; the exit code is that of the check |
| Results | In `test-results/docker/`: `build.log`, `check.log`, `test-results/` of the container (the check report, the logs, the failure artefacts with the screenshots a test failed on), and `new-baselines/` with each baseline the run wrote. A written baseline fails the run (exit 1). The next `npm run check` deletes `test-results/`, this folder too |

CI runs the same image in the `docker-suites` jobs of [`ci.yml`](../.github/workflows/ci.yml), built with
`docker build -f packaging/docker/check.Dockerfile -t valmu-check .` from its checkout.

The first `npm run package` of a target downloads the official Node.js archive and `SHASUMS256.txt` from nodejs.org into
`dist/runtime-cache/`. Every run checks the archive against `SHASUMS256.txt` and against the SHA-256 pinned in
[`packaging/runtime.json`](../packaging/runtime.json); a mismatch stops the build. To change the Node.js version, change the
version and every hash in that file together.

The packaged-build test copies the package to `<system temp>/valmu-pkgtest-*` and starts it in an environment built from nothing: on
Windows `PATH` has only the Windows system folders, on Linux `/usr/bin:/bin`; `LOCALAPPDATA`, `APPDATA`, `HOME` and `XDG_DATA_HOME`
point into the temporary folder, and every start has its own `VALMU_DATA_DIR` there and port 0. It never touches the real data
directory or the real Startup folder.

**Package contents** (`valmu-<version>-<target>/`):

| Path | Content |
|---|---|
| `start.cmd` (Windows), `start.sh` and `valmu.service` (Linux) | Launcher; the systemd user service file says how to install it |
| `runtime/node.exe`, `runtime/node`, `runtime/LICENSE` | The official Node.js runtime and its licence, unchanged |
| `app/server.mjs`, `app/launcher.mjs` | The server and the launcher, each one plain JavaScript file; the build kind is `production` |
| `app/tray.ps1` | The tray icon (Windows PowerShell and Windows Forms) |
| `app/web/` | The built client |
| `app/node_modules/better-sqlite3/` | `lib/`, `package.json`, `LICENSE` and the one prebuilt native module of the target |
| `THIRD-PARTY-NOTICES.md`, `README.txt`, `build-info.json` | Licences of every bundled package and of Node.js; how to start; version, commit and the SHA-256 of every file |

**Windows launcher** (`start.cmd [option]`):

| Option | What it does |
|---|---|
| (none) | Starts Valmu in the background, shows its log lines until the server listens, opens the browser and exits 0, so the window closes. When the start fails, it exits with the code of the server (4 for a crash) and `start.cmd` keeps the window open. A second start opens the running instance and exits 0 |
| `--foreground` | Starts the server in this window; closing the window stops it. The packaged-build tests use it |
| `--console` | Shows the end of the newest log file of the data directory and follows it. Ending it stops nothing |
| `--login` | Starts the same in the background without opening the browser; returns at once and does not wait |
| `--autostart on`, `off`, `status` | Writes, removes or shows `Valmu.cmd` in the user's Startup folder, which runs `start.cmd --login` of this folder at login |
| `--stop` | Ends the server process of the data directory (found through the instance lock) |

**Tray menu** ([`tray.ps1`](../packaging/windows/tray.ps1)):

| Item | What it does |
|---|---|
| Open Valmu (or a double-click on the icon) | Opens the browser |
| Show console | Opens a console window that runs `--console`; closing it does not stop Valmu |
| Start at login | Ticked when the Startup file starts this package folder. A click does `--autostart on` or `off`, and a balloon says the new state |
| Quit Valmu | Stops the server cleanly |

| Launcher variable | Default | Meaning |
|---|---|---|
| `VALMU_TRAY` | `system` on Windows, `none` elsewhere | `system`: the real tray icon. `log`: the test stand-in, a log line; tray commands (`open`, `console`, `autostart on`, `autostart off`, `quit`) are then read from the launcher's stdin. `none`: no tray |
| `VALMU_STARTUP_DIR` | The user's Startup folder | Folder of the start-at-login file. The tests set it to a temporary folder |
| `VALMU_NO_PAUSE` | Unset | `1`: `start.cmd` does not wait for a key after a failed start |

The server variables (§ Server environment variables) apply as well; the launcher sets `VALMU_WEB_DIR` to `app/web` and `VALMU_STOP_ON_STDIN_END=1`.

**Release** (spec § 12.6). On the development PC, with a clean working tree:

| Step | Command | Pass |
|---|---|---|
| Show the steps | `npm run release -- --version <x.y.z> --plan` | The steps and the owner checklist |
| Prepare a release | `npm run release -- --version <x.y.z>` | It checks the tree, the version and the tag; writes the golden fixture and stops if it is missing; runs `npm ci`, `check`, `package` and `test:package`; writes `dist/release/<version>/` (`SHA256SUMS`, `release-notes.md` with every migration and its checksum, `checklist.md`). It tags, pushes and uploads nothing |
| Publish the artefacts of a `release` run as a GitHub release (`D-092`) | `gh run download <run id> -n valmu-windows -n valmu-linux -D <new empty folder>`; in each folder `sha256sum -c SHA256SUMS-<platform>`; then `gh release create v<x.y.z> --verify-tag --title <title> --notes-file <file> <the five files>` (`--prerelease` for a test build) | Each checksum `OK`; `gh release view v<x.y.z> --json assets` lists the five files with the same SHA-256 |

CI: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs every suite and the packaged-build test on Windows and Linux,
every suite in the Debian container, and the image test. [`.github/workflows/release.yml`](../.github/workflows/release.yml)
builds the three artefacts from a tag `v<x.y.z>` only after those jobs pass. `ci.yml` passed every job in run 50604372195
(2026-12-20); `release.yml` built the three artefacts from the test tag `v0.0.0` in run 50606872237 (2026-12-20). The runs and the
fixes are in [`T-018`](tasks/T-018.md) and [`T-042`](tasks/T-042.md). To read a run (read only):
`gh run list --workflow ci`, `gh run view <run id> --log-failed`, `gh run download <run id> -D <new empty folder>`.

### Run the released Docker image

For a user of a release: load and run `valmu-<version>-docker-image.tar.gz`, which [`release.yml`](../.github/workflows/release.yml)
writes with `docker save valmu:<version> | gzip`. No source checkout is needed.

**It needs a Linux host.** The server binds to `127.0.0.1` inside the container until the app has its own login (v0.2,
`D-023`, [`Dockerfile`](../Dockerfile)), so the container must share the host's network (`--network host`), and a published
port (`-p`) does not reach the app. On Docker Desktop the "host" is its Linux virtual machine: see *Docker Desktop* below.

| Step | Command | Pass |
|---|---|---|
| Load the image | `docker load -i valmu-<version>-docker-image.tar.gz` | `Loaded image: valmu:<version>` |
| Run it | `docker run -d --name valmu --network host -v valmu-data:/data valmu:<version>` | Within a minute `docker ps` shows `(healthy)`. On the Linux host the app is at `http://127.0.0.1:4870/` |
| Read the log | `docker logs valmu` | A line with `"msg":"listening"` and the address |
| Stop and remove the container; the data stays in the volume | `docker stop valmu`, then `docker rm valmu` | The next `docker run` with the same `-v valmu-data:/data` opens the same data |

| Option of `docker run`, before the image name | Meaning |
|---|---|
| `-v valmu-data:/data` | The data volume. Without it Docker makes an unnamed volume, and the next container does not use it. `docker volume rm valmu-data` deletes the data |
| `-e VALMU_PORT=<port>` | Another port than `4870` (§ Server environment variables) |
| `-v <absolute path of the file>:/run/secrets/valmu_backup_passphrase:ro` | The backup passphrase from a file (`D-050`). The user of the container (ID 10001) must be able to read the file. Then set up the backup key once in Settings → Backups & status; the app shows no passphrase, because the file has it |

Use the exact version tag, never `latest` (spec § 12.7).

**Docker Desktop.** The steps were run on Windows 11 with Docker Desktop 4.98.0, its settings unchanged, as of 2026-12-23
([`T-060`](tasks/T-060.md) L2). The image loads and becomes healthy, but the app answered only from inside the Docker Desktop
virtual machine, **not from Windows**. On Windows, use the Windows package. The steps were not run by hand on a Linux host;
there, the packaged-build test of CI runs the image with `--network host` and reaches it from the host
([`package-test.ts`](../scripts/package-test.ts), `T-018` L38).

### Backup key on a Linux desktop

The passphrase is typed once when the desktop has a keyring (GNOME Keyring, KWallet) and the program `secret-tool`
(package `libsecret-tools` on Debian and Ubuntu, `libsecret` on Fedora and Arch). Settings → Backups says why the keyring
cannot be used and has "Try again". Without a keyring, use one of these (`T-069`, `D-104`):

| Way | What to do | What is on the disk |
|---|---|---|
| "Remember on this computer" (simplest) | Settings → Backups → Where the key is kept. Or tick it when the app asks for the passphrase | `backup-key.local` in the data directory: the derived keys, not encrypted, mode 0600 |
| A passphrase file for the systemd user service | The commands below, as the user who runs Valmu | The passphrase itself, not encrypted, mode 0600 |

With a passphrase file the app does not change or reset the passphrase and offers no key storage. For an install that has
a key, write its current passphrase into the file. When the file gets another passphrase, Settings → Backups says so and
has "Use the passphrase of the file".

```
mkdir -p ~/.config/valmu ~/.config/systemd/user/valmu.service.d
chmod 700 ~/.config/valmu
(umask 077; read -rsp 'Passphrase: ' p; printf '%s\n' "$p" > ~/.config/valmu/backup-passphrase)
printf '[Service]\nEnvironment=VALMU_BACKUP_PASSPHRASE_FILE=%%h/.config/valmu/backup-passphrase\n' > ~/.config/systemd/user/valmu.service.d/passphrase.conf
systemctl --user daemon-reload
systemctl --user restart valmu.service
```

Pass: Settings → Status shows "Backup key kept in: the passphrase file", and "Back up now" works.

## Task files

The lint and index generator of [`T-005`](tasks/T-005.md) in [`tools/tasklint/`](../tools/tasklint/README.md). Needs Node.js 22.18 or later. From the repository root.

| Step | Command | Pass |
|---|---|---|
| Install | `npm --prefix tools/tasklint ci` | Exit code 0 |
| Lint the task files | `npm --prefix tools/tasklint run lint` | Exit code 0 and `0 errors` |
| Write the table in `TASKS.md` | `npm --prefix tools/tasklint run generate` | Exit code 0; it also writes `docs/viewer-data.js` (`D-069`) |
| Check the table without writing | `npm --prefix tools/tasklint run generate:check` | Exit code 0; exit code 1 lists the rows that differ |
| Write the data of the documentation viewer alone | `npm --prefix tools/tasklint run viewer` | Exit code 0; `docs/viewer-data.js` written; then open `docs/viewer.html` in Edge or Chrome |
| Print the next free `T-###`, `Q-##`, `D-###` | `npm --prefix tools/tasklint run next-id` | Three IDs |
| Run the tool's own tests | `npm --prefix tools/tasklint test` | `# fail 0` |
