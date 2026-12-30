# AGENTS.md — operating manual

> **Purpose:** the single source of behaviour rules for AI agents working in this repository.
> **Audience:** agents. Humans need only [README.md](README.md) and [docs/STATUS.md](docs/STATUS.md).
> **Update when:** a convention changes. Record the change as a `D-###` in [docs/DECISIONS.md](docs/DECISIONS.md) first.

## 1. What this repository is

A personal work-management web app (projects, tasks, notes, meetings, billable hours) that replaces
Joplin and Obsidian. TypeScript end to end, SQLite storage, one database file per workspace. It runs
as a local install on a Windows laptop and as a Docker container behind a sign-in proxy.

The app is named **Valmu** ([`D-016`](docs/DECISIONS.md)): package and repository name `valmu`,
environment variable prefix `VALMU_`. The earlier working title contained an employer brand name; do
not use it anywhere.

| Path | What it is |
|---|---|
| [`docs/SPEC.md`](docs/SPEC.md) | The specification: use cases `UC1`–`UC33`, domain model, screens, rules, architecture, testing, roadmap. **The source of requirements.** |
| [`design/mockups/`](design/mockups/) | Source of the agreed UI mockup (spec § 6.3). A record; it runs only on its design canvas. |
| [`docs/`](docs/) | Project documentation: status, tasks, decisions, questions, formats, commands. |
| [`docs/tasks/`](docs/tasks/) | One file per task, `T-###.md`. |
| [`LICENSE`](LICENSE) | The Apache License 2.0 (spec § 15, [`D-083`](docs/DECISIONS.md)). |
| [`apps/server/`](apps/server/) | `@valmu/server`: the Hono API server. Entry [`src/main.ts`](apps/server/src/main.ts), configuration from `VALMU_*` variables in [`src/config.ts`](apps/server/src/config.ts). Every route is behind the `Host`/`Origin` and token checks of [`src/security.ts`](apps/server/src/security.ts); a change is announced on the change bus of [`src/events.ts`](apps/server/src/events.ts). |
| [`apps/web/`](apps/web/) | `@valmu/web`: the React single-page client, built with Vite into `apps/web/dist/`. |
| [`apps/web/src/workspace/`](apps/web/src/workspace/active.ts) | The active workspace of the client (`T-033`): `useActiveWorkspaceId()` and `useActiveWorkspace()` in [`active.ts`](apps/web/src/workspace/active.ts), the query keys `workspaceQueryKey(id, …)` in [`api.ts`](apps/web/src/workspace/api.ts), the first-start screen, the switcher, the header and Settings → Workspaces. |
| [`packages/schema/`](packages/schema/) | `@valmu/schema`: the shared core. Zod schemas and types used by server and client; the numbered migrations of each database kind in [`src/migrations/`](packages/schema/src/migrations/index.ts) and the Drizzle tables in [`src/tables.ts`](packages/schema/src/tables.ts). |
| [`apps/server/src/db/`](apps/server/src/db/index.ts) | The migration runner, the update safeguards of spec § 12.1, the invariants of spec § 12.3 and the canonical database dump. Its tests and the golden fixtures are in [`apps/server/test/migration/`](apps/server/test/migration/). |
| [`packages/schema/src/core/`](packages/schema/src/core/) | Shared core rules of spec § 3.3: ULIDs, calendar dates, UTC timestamps, the workspace time zone, integer cents and minutes, amount and duration parsing. The seven common columns of spec § 5 are in [`src/columns.ts`](packages/schema/src/columns.ts). |
| [`apps/server/src/entities/`](apps/server/src/entities/write-path.ts) | The one write path for entity rows: create, update, soft delete, restore, with the `version` check and the audit-log row in one transaction (`T-006`). |
| [`apps/web/src/theme/`](apps/web/src/theme/tokens.ts) | The colours of the client: the tokens and the built-in themes, the workspace accent, and custom themes (`T-067`), whose other colours are derived in [`custom.ts`](apps/web/src/theme/custom.ts). The contract and the contrast rule are [`packages/schema/src/theme-api.ts`](packages/schema/src/theme-api.ts), the routes [`apps/server/src/api/themes.ts`](apps/server/src/api/themes.ts), the editor [`CustomThemes.tsx`](apps/web/src/settings/CustomThemes.tsx) |
| [`packages/i18n/`](packages/i18n/) | `@valmu/i18n`: the user-facing strings in [`fi.json`](packages/i18n/src/fi.json) and [`en.json`](packages/i18n/src/en.json), date and number formats, and the key check (spec § 6.2). |
| [`apps/server/src/workspaces/`](apps/server/src/workspaces/routing.ts) | Workspaces (`T-007`): the registry and the open workspace databases, the routing of `/api/w/:workspaceId/` requests (membership first, then the file; the request's `WriteContext`), the workspace settings and the feature toggles. The API contract is [`packages/schema/src/workspace-api.ts`](packages/schema/src/workspace-api.ts); refusals become HTTP answers in [`apps/server/src/api/errors.ts`](apps/server/src/api/errors.ts). |
| [`apps/server/src/containers/`](apps/server/src/containers/routes.ts) | Projects, areas, the Inbox, folders and pins (`T-010`): the workspace-scoped routes. The contract is [`packages/schema/src/container-api.ts`](packages/schema/src/container-api.ts); the client side is [`apps/web/src/containers/`](apps/web/src/containers/data.ts). |
| [`apps/server/src/tasks/`](apps/server/src/tasks/routes.ts) | Tasks and subtasks (`T-011`): the workspace-scoped routes. The contract is [`packages/schema/src/task-api.ts`](packages/schema/src/task-api.ts); the client side (task list, the editor dialog, Inbox screen) is [`apps/web/src/tasks/`](apps/web/src/tasks/TaskList.tsx). Manual order: `rankBetween` and `placeRank` in [`packages/schema/src/core/rank.ts`](packages/schema/src/core/rank.ts). |
| [`apps/server/src/people/`](apps/server/src/people/routes.ts) | People and organizations (`T-014`): the workspace-scoped routes, "me" (the person of a user), the owner and "waiting on" rules of tasks, and the queries "my tasks" and "waiting on others". The contract is [`packages/schema/src/people-api.ts`](packages/schema/src/people-api.ts); the client side (People screen, person and organization pages, the person picker, the Overview lists) is [`apps/web/src/people/`](apps/web/src/people/data.ts). |
| [`apps/server/src/capture/`](apps/server/src/capture/routes.ts) | Quick capture (`T-012`): `POST capture` parses each line again with the shared parser and creates its tasks in one batch, or refuses when the result differs from the chips; `GET find-tasks` for the command palette. The parser is [`packages/schema/src/core/capture.ts`](packages/schema/src/core/capture.ts), the contract [`capture-api.ts`](packages/schema/src/capture-api.ts); the client side (capture line, chips, multi-line paste, command palette) is [`apps/web/src/capture/`](apps/web/src/capture/CaptureLine.tsx). |
| [`apps/server/src/trash/`](apps/server/src/trash/registry.ts) | The trash (`T-026`): the registry of every table with `deleted_at` (how its rows are listed and restored), deleting with what goes along, the routes `GET trash` and `POST trash/:entity/:id/restore`. The contract is [`packages/schema/src/trash-api.ts`](packages/schema/src/trash-api.ts); the client screen is [`apps/web/src/trash/`](apps/web/src/trash/TrashScreen.tsx). |
| [`apps/server/src/notes/`](apps/server/src/notes/routes.ts) | Notes, log entries, reference notes, journal pages and the links of Markdown texts (`T-015`): the workspace-scoped routes, and in [`links.ts`](apps/server/src/notes/links.ts) the link rows that note and task texts keep in step. The contract is [`packages/schema/src/note-api.ts`](packages/schema/src/note-api.ts); the client side (Notes and Log tabs, note page, journal, the task text) is [`apps/web/src/notes/`](apps/web/src/notes/data.ts). |
| [`apps/server/src/sites/`](apps/server/src/sites/routes.ts) | Sites and locations (`T-013`), the optional feature `sites`: the routes under `/api/w/:workspaceId/sites/` (registered with `featureRoutes`), and in [`rules.ts`](apps/server/src/sites/rules.ts) the rules the task, project and capture routes share (which site may be given, the default site of a new task). The contract is [`packages/schema/src/site-api.ts`](packages/schema/src/site-api.ts); the client side (Settings → Sites, the site fields, grouping and filtering a list by site, the site page) is [`apps/web/src/sites/`](apps/web/src/sites/data.ts). |
| [`apps/server/src/meetings/`](apps/server/src/meetings/routes.ts) | Meetings, meeting series, the agenda backlog, the outcome of a topic in a meeting, and decisions (`T-017`), the optional feature `meetings`: the routes under `/api/w/:workspaceId/meetings/` (registered with `featureRoutes`), and in [`rules.ts`](apps/server/src/meetings/rules.ts) the agenda of a meeting and the tick of a topic. The contract is [`packages/schema/src/meeting-api.ts`](packages/schema/src/meeting-api.ts); the client side (Meetings screen, series page, meeting page, "add to next meeting", the meetings of the journal) is [`apps/web/src/meetings/`](apps/web/src/meetings/data.ts). |
| [`apps/server/src/calendar/`](apps/server/src/calendar/routes.ts) | The calendar (`T-030`), core: `GET calendar/tasks?from=&to=`, the live tasks due in a date range. The contract is `CalendarTasksResponse` in [`task-api.ts`](packages/schema/src/task-api.ts); the client side (month and week views, the date logic of the grid) is [`apps/web/src/calendar/`](apps/web/src/calendar/grid.ts). |
| [`apps/server/src/attachments/`](apps/server/src/attachments/routes.ts) | Attachments and file roots (`T-016`), core: the routes under `/api/w/:workspaceId/attachments` and `/file-roots`; in [`store.ts`](apps/server/src/attachments/store.ts) the attachment folder (`<workspace dir>/files/<sha256>`), uploads to a temporary name, and the real-path checks of every read; in [`content-types.ts`](apps/server/src/attachments/content-types.ts) the type table, the first-byte check and the download headers; the file roots of each machine are rows of the instance database ([`roots.ts`](apps/server/src/attachments/roots.ts)). The contract is [`packages/schema/src/attachment-api.ts`](packages/schema/src/attachment-api.ts); the client side (Files tab, file roots, attachments shown in a text) is [`apps/web/src/attachments/`](apps/web/src/attachments/data.ts), and pasting and dropping into the editor is [`apps/web/src/editor/attach.ts`](apps/web/src/editor/attach.ts). The background hash of the stored files after each start is [`background-hash.ts`](apps/server/src/attachments/background-hash.ts) (`T-036`, `D-061`). |
| [`apps/server/src/grid/`](apps/server/src/grid/routes.ts) | The Tasks screen (`T-019`), core: `GET grid/tasks` (every live task for the grid) and `POST tasks/bulk`, the bulk edit, all or nothing with one history version per task. Saved views are in [`apps/server/src/views/`](apps/server/src/views/routes.ts) (the built-in views of each workspace, the warning of a filter that names something deleted); tags and their links in [`apps/server/src/tags/`](apps/server/src/tags/routes.ts) (merge, delete with the links, the tags `%` resolves against). The contracts are [`view-api.ts`](packages/schema/src/view-api.ts) and [`tag-api.ts`](packages/schema/src/tag-api.ts); the client side is [`apps/web/src/grid/`](apps/web/src/grid/TasksScreen.tsx) (AG Grid Community, the view bar, filters, bulk bar; the pure rules of filter, sort and grouping in [`logic.ts`](apps/web/src/grid/logic.ts)) and [`apps/web/src/tags/`](apps/web/src/tags/TagParts.tsx) (chips, the picker, Settings → Tags, the sidebar list). |
| [`apps/server/src/backup/`](apps/server/src/backup/service.ts) | Backups, restore and the export (`T-029`), core: the encrypted file format ([`format.ts`](apps/server/src/backup/format.ts): AES-256-GCM in chunks, scrypt), the backup key and the keystores ([`key.ts`](apps/server/src/backup/key.ts), [`keystore.ts`](apps/server/src/backup/keystore.ts)), the backup and restore jobs ([`service.ts`](apps/server/src/backup/service.ts)), the Markdown and CSV export ([`export.ts`](apps/server/src/backup/export.ts)), the nightly scheduler on the injected clock ([`scheduler.ts`](apps/server/src/backup/scheduler.ts)) and the routes under `/api/backup/` and `/api/w/:workspaceId/backups`. The contract is [`backup-api.ts`](packages/schema/src/backup-api.ts); the client section Settings → Backups & status is [`apps/web/src/backup/`](apps/web/src/backup/BackupSettings.tsx), with the passphrase and key (`T-069`) in [`KeySettings.tsx`](apps/web/src/backup/KeySettings.tsx). |
| [`apps/server/src/search/`](apps/server/src/search/query.ts) | Full-text search (`T-028`), core: the search interface `search()` in [`query.ts`](apps/server/src/search/query.ts) (the user's text is never FTS5 syntax), the Finnish words, Snowball stems and inflection stems in [`finnish.ts`](apps/server/src/search/finnish.ts), the snippets in [`snippet.ts`](apps/server/src/search/snippet.ts), the stems, rebuild and index check in [`maintenance.ts`](apps/server/src/search/maintenance.ts), and the routes `GET search` and `POST search/rebuild`. The index is workspace migration 13: `search_doc`, `search_doc_stem` and three FTS5 tables kept equal to the tables by triggers; the current definitions are [`packages/schema/src/search.ts`](packages/schema/src/search.ts). A migration that rebuilds an indexed table appends `searchTriggerStatements(<table>)`. The contract is [`search-api.ts`](packages/schema/src/search-api.ts); the client side (Search screen, marked snippets) is [`apps/web/src/search/`](apps/web/src/search/SearchScreen.tsx), and the command palette takes tasks and notes from it |
| [`apps/server/src/overview/`](apps/server/src/overview/build.ts) | The Overview and the attention signals (`T-021`), core: `GET overview`, `GET attention` and `GET`/`PATCH attention-settings` (the thresholds, workspace migration 14). [`build.ts`](apps/server/src/overview/build.ts) reads one snapshot per request with a fixed set of queries and runs the rules engine of spec § 7, the pure functions of [`packages/schema/src/core/attention.ts`](packages/schema/src/core/attention.ts) (Next 5, the counter lists, staleness, the priority-1 limit, attention levels, folder roll-ups). The contract is [`overview-api.ts`](packages/schema/src/overview-api.ts); the client side (Overview screen, the sidebar "Needs attention" list, Settings → Overview and attention, the priority-1 warning) is [`apps/web/src/overview/`](apps/web/src/overview/OverviewScreen.tsx), and the tree's marks and roll-up badges are in [`FolderTree.tsx`](apps/web/src/containers/FolderTree.tsx) |
| [`apps/server/src/history/`](apps/server/src/history/routes.ts) | Version history and undo (`T-027`, `D-058`): the versions of an item from the audit log, restore as a new version, and the undo and redo of the last action in a tab. Every entity is listed in `ENTITY_DEFINITIONS` of [`apps/server/src/entities/index.ts`](apps/server/src/entities/index.ts); a new entity adds itself there. The contract is [`history-api.ts`](packages/schema/src/history-api.ts); the client side (History section, diff with jsdiff, `Ctrl+Z` and `Ctrl+Shift+Z`) is [`apps/web/src/history/`](apps/web/src/history/HistoryPanel.tsx) |
| [`apps/server/src/recurring/`](apps/server/src/recurring/generator.ts), [`apps/server/src/dependencies/`](apps/server/src/dependencies/routes.ts) | Recurring task templates with their generator and nightly job, and task dependencies (`T-022`, `D-062`), the optional features `recurring-tasks` and `task-dependencies` (workspace migration 16). The rules are in [`recurrence.ts`](packages/schema/src/core/recurrence.ts), [`holidays.ts`](packages/schema/src/core/holidays.ts) and [`dependencies.ts`](packages/schema/src/core/dependencies.ts) of `packages/schema/src/core/`; the contracts are `recurring-api.ts` and `dependency-api.ts`; the client side is [`apps/web/src/recurring/`](apps/web/src/recurring/RecurringSection.tsx) and [`apps/web/src/dependencies/`](apps/web/src/dependencies/DependencySection.tsx) |
| [`apps/server/src/standalone/`](apps/server/src/standalone/routes.ts) | Standalone and linked notes and meetings, the note ↔ meeting switch and "turn into project" (`T-020`, `D-065`, workspace migration 17): `GET entries`, `POST type-switch`, `POST turn-into-project`, and `POST action-items-to-tasks` (`T-041`), whose line rules are in [`action-items.ts`](packages/schema/src/markdown/action-items.ts). A switched item has a row in `note` and in `meeting` with one ID; the row with `switched_away_at` set is hidden from every list. The contract is [`standalone-api.ts`](packages/schema/src/standalone-api.ts); the client side is [`apps/web/src/standalone/`](apps/web/src/standalone/parts.tsx) |
| [`apps/web/src/print/`](apps/web/src/print/PrintView.tsx) | Print layouts (`T-031`, `D-064`): the "Tulosta / PDF" button and preview (`PrintView.tsx`), the `@page` rules with the header and page numbers in page-margin boxes and the light theme in print media (`page-css.ts`, `print.css`), the layouts (`layouts.tsx`). End-to-end tests read real PDFs with [`e2e/pdf-text.ts`](e2e/pdf-text.ts) |
| [`apps/server/src/custom-fields/`](apps/server/src/custom-fields/routes.ts) | Custom fields and links (`T-023`, `D-059`), the optional feature `custom-fields`: fields, their values on items, and resource links opened by stored ID only (workspace migration 15). The contract is [`custom-field-api.ts`](packages/schema/src/custom-field-api.ts); the client side (Settings → Custom fields, fields and links on item pages) is [`apps/web/src/custom-fields/`](apps/web/src/custom-fields/ItemFields.tsx), and the grid columns are in [`apps/web/src/grid/logic.ts`](apps/web/src/grid/logic.ts) |
| [`packages/schema/src/markdown/`](packages/schema/src/markdown/index.ts) | The Markdown of the editor (`T-015`, spec § 9): parser and serialiser of the document tree that round-trip every text byte for byte (unsupported Markdown becomes a raw block), and the entity-link syntax. Import from `@valmu/schema/markdown`. |
| [`apps/web/src/editor/`](apps/web/src/editor/MarkdownEditor.tsx) | The one editor (`T-015`): the formatted view (TipTap), the raw Markdown view (CodeMirror), the toggle, the `[[` and `@` pickers, link chips, and the read-only rendering of a text. |
| [`packages/testkit/`](packages/testkit/) | `@valmu/testkit`: isolated instance, seed and data dump for tests and the `dev` command (spec § 12.8). Not shipped. |
| [`e2e/`](e2e/) | Playwright end-to-end tests and their fixtures (failure artefacts, console and network guards). |
| [`scripts/`](scripts/) | Repository commands: `check`, `dev`, `typecheck`, the licence check; `package`, `test:package` and `release` with their parts in [`scripts/package/`](scripts/package/archive.ts) (`T-018`). |
| [`packaging/`](packaging/launcher.ts) | What the package contains besides the app (`T-018`): the launcher and tray icon, the Linux start script and systemd user service, the pinned Node.js runtime ([`runtime.json`](packaging/runtime.json)), standard licence texts, and the Dockerfile of the check container. The image itself is built by the root [`Dockerfile`](Dockerfile). |
| [`.github/workflows/`](.github/workflows/ci.yml) | CI: every suite on Windows, Linux and in Docker, and the release artefacts from a tag (`T-018`). A push to `main` and a pull request run `ci`, unless only documentation changed. |
| [`tools/tasklint/`](tools/tasklint/) | Lint for the task files, generator of the task index and of the data of the documentation viewer. Standalone: its own `package.json`, not in the workspaces and not in `check`. |
| [`docs/viewer.html`](docs/viewer.html) | The documentation viewer for people (`D-069`): one static page that only reads. Its data file `docs/viewer-data.js` is written by `tasklint viewer` and is not tracked |
| [`spikes/packaging/`](spikes/packaging/) | Throwaway packaging spike of [`T-003`](docs/tasks/T-003.md). Standalone. |
| [`package.json`](package.json) | npm workspaces and every command; the commands are documented in [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md). |

Every package is TypeScript in strict mode ([`tsconfig.base.json`](tsconfig.base.json)) and is run from
source; there is no compile step except the client build and the bundle that `npm run package` makes for the package. The packages `mcp` and `import` of
spec § 9 are created by the tasks that first need them.

## 2. Read order

Cold start, every time:

1. This file.
2. [`docs/STATUS.md`](docs/STATUS.md) — where the project stands and what to do next.
3. [`docs/TASKS.md`](docs/TASKS.md) — then **only** the `docs/tasks/<ID>.md` file for the task you are
   about to do. One task, one file. Do not read the whole `tasks/` directory.

Then, as the task requires: the spec sections the task cites, [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md)
for commands, [`docs/FORMATS.md`](docs/FORMATS.md) before editing a task file or a register.
[`docs/INDEX.md`](docs/INDEX.md) lists every document and when to read it.

The spec is over 900 lines. Read the sections a task cites, not the whole file.

## 3. Requirements come from the spec

- Every task cites what it implements in its frontmatter `spec` field: a use case (`UC20`) or a
  section (`§ 12.1`). A task that implements nothing in the spec is scope creep or a missing spec entry.
- **A decision that changes a requirement edits the spec in the same commit** as its `D-###`. The spec
  states current fact; the reason for a change is in `DECISIONS.md`.
- Where the mockup and the spec disagree, the spec wins (spec § 6.3).
- Do not add a feature, field or rule that the spec does not have. Propose it as a `Q-##`.

## 4. Identifiers

Never renumbered, never reused. Assign the next free number.

| Prefix | Meaning | Defined in |
|---|---|---|
| `T-###` | Task | [`docs/tasks/T-###.md`](docs/tasks/), indexed in [`docs/TASKS.md`](docs/TASKS.md) |
| `Q-##` | Open question | [`docs/OPEN_QUESTIONS.md`](docs/OPEN_QUESTIONS.md) |
| `D-###` | Decision | [`docs/DECISIONS.md`](docs/DECISIONS.md) |
| `UC##` | Use case | [`docs/SPEC.md`](docs/SPEC.md) § 4 |

A completed task keeps its file and its path. It is the evidence that the work happened.

## 5. Value sets

Exactly these values, lowercase, nothing else.

**Task `status`.** A `blocked_by` entry is *resolved* when it is a `done` task or an answered `Q-##`.

| Value | Meaning | Requires |
|---|---|---|
| `todo` | Ready to start | every `blocked_by` entry resolved |
| `in-progress` | Someone is working on it now | every `blocked_by` entry resolved |
| `blocked` | Cannot start | at least one `blocked_by` entry unresolved |
| `review` | Nothing is left for an agent. What remains is a person's | Open has rows; each is `Who: human` |
| `done` | Every criterion is met or waived | `closed` set; Open empty; every criterion `met` or `waived` |
| `dropped` | Will not be done. The file stays | `closed` set; a `decision` Log entry says why |

**Task `priority`**, required on every open task:

| Value | Meaning |
|---|---|
| `must` | The MVP acceptance test (spec § 13, v0.1) cannot pass without it |
| `should` | In the MVP list of spec § 13, but the acceptance test passes without it |
| `later` | Everything else: v0.2 and after, tool comfort |

A task that a higher-priority task waits on has at least that priority. Only the owner changes a priority.

**Criterion `State`:** `open`, `met` (Evidence cites an `L#` or a file), `failed`, `waived` (a person decided; Evidence cites their `decision` entry).

**Open `Who`:** `agent` or `human`.

**Log entry type:** `probe` (a measurement to learn something), `result` (a check against a criterion),
`change`, `decision`, `blocker`, `correction` (names the entry it corrects).

**People** — `owner`, and a Log author other than `agent`: `aharjajarvi`.

Do not invent `partially-done`, `wip`, `deferred`. If a task is half finished, split it into two.

## 6. Update protocol

Documentation and code land **in the same commit**. A commit that changes behaviour and leaves
`docs/STATUS.md` stale is incomplete.

When you change a task's status, in the same commit:

1. Edit the task's file: `status`, `updated`, `closed` on `done` or `dropped`, the Open and Acceptance
   tables, and a Log entry ([`FORMATS.md`](docs/FORMATS.md) § 1).
2. Regenerate the index: run `generate` ([`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) § Task files). It rewrites the
   table in [`docs/TASKS.md`](docs/TASKS.md) between its markers. Do not edit that table by hand. Run `lint`
   before you commit; it must report 0 errors.
3. Update [`docs/STATUS.md`](docs/STATUS.md): *Summary*, *Do next* and *Known broken* must reflect reality.
4. Add a line to [`docs/CHANGELOG.md`](docs/CHANGELOG.md) naming the task IDs, if anything shipped.
5. Resolve or add any `Q-##` or `D-###` the work touched. An answered question moves to the
   *Answered* table; it is not deleted.

When you make a design choice that a future agent could reasonably reverse, write a `D-###`.
When you are unsure and would otherwise guess, write a `Q-##` and mark the task `blocked` on it.
**Guessing silently is the one thing that makes this documentation set worthless.** A question whose
*Default until answered* is a coded choice does not block: code the default, keep the question open,
and add a `Who: human` Open row "confirm the default of `Q-##`".

Commit only when the owner asks.

## 7. Writing style

**Write plain, concrete English for readers who may not be native speakers:** short sentences,
standard terms instead of invented labels or metaphors, acronyms defined on first use. Name the exact
thing (file, symbol, value, unit) and state the evidence. This overrides matching the style of
existing text.

- **State current fact, not history.** "The migration suite fails on Windows", not "we found that it
  stopped passing". Narrative belongs in `DECISIONS.md` and `CHANGELOG.md`.
- **Tables for anything enumerable.** Prose only for reasoning that cannot be tabulated.
- **Every path repo-relative and linked.**
- **No status adjectives without evidence.** "Builds clean as of 2026-11-12" beats "works well".
- **Do not duplicate.** Put a fact in one document and link to it from the others.
- **User-facing strings** exist in Finnish and English (spec § 6.2). Code, comments and docs are English.

**Length:** no document over about 1 000 lines; split it and add the parts to `docs/INDEX.md`. The spec
and the append-only registers (`DECISIONS.md`, `CHANGELOG.md`) are exempt. A task file with over about
150 lines above its `## Log` should be two tasks.

## 8. Rules with teeth

- **User data is never put at risk.** The update safeguards of spec § 12.1 are requirements, not
  options: snapshot, rehearsal on a copy, atomic migration, verification, automatic restore.
- **A released migration is never edited.** Migrations are forward-only and immutable once a release
  contains them. A fix is a new migration.
- **Every schema change adds a migration test** (spec § 12.2) and, where it adds a rule, an invariant
  (spec § 12.3). A schema change without them is incomplete.
- **The agent closes its own loop** (spec § 12.8, `D-019`). Run the `check` command before you call
  work done, and read the failure artefacts before you ask a person. Every feature arrives with
  automated checks that an agent can run headless; a criterion is `Who: human` only when it is on the
  manual list of spec § 12.8. A check that needs a person, a display, the network or real user data
  is a defect in the check. Never run a development build against the real data directory.
- **A live database never sits in a synced or network folder** (spec § 3), in code defaults, tests or docs.
- **Never commit machine-local state or user data:** databases, backups, attachments, `.env` files,
  logs, build output. See [`.gitignore`](.gitignore). The one exception is the golden fixtures of the migration
  suite in `apps/server/test/migration/fixtures/`, which hold generated seed data only (`D-024`).
- **No dependency with a licence outside MIT, Apache-2.0, BSD or ISC** without a `D-###` (spec § 15).
  Paid features of AG Grid, SVAR Gantt and Univer are not used (spec § 9).
- **Development happens on the owner's own machines and accounts, never on employer equipment**
  (spec § 15). Do not add employer names, data or paths to the repository.
- **Superseded documents move to `docs/archive/`**; they are not deleted. `done` is not superseded.

## 9. Commands

All build, run and verification commands live in [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md).
Do not copy them into other documents.
