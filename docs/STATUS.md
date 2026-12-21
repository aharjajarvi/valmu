# Status

> **Purpose:** where the project stands and what to do next.
> **Audience:** everyone, on every cold start.
> **Update when:** a task changes status ([AGENTS.md](../AGENTS.md) § 6).

**Updated:** 2026-12-21

## Summary

The specification (`UC1`–`UC33`) is complete; the MVP of spec § 13 is tasks `T-006`–`T-037` and the GUI overhaul `T-043`–`T-047` (`D-074`, `D-076`), of which 34 of 37 are `done`: every `must` task except `T-032`.
On `main`, with `ci` run 50604372195 passing every job on Windows, Linux and in Docker on 2026-12-20 (834 unit, 329 API, 176 migration, 255 end-to-end tests): the rebuilt shell with a top bar and a navigation of seven entries with icons (`T-043`), the breadcrumb with back (`T-044`), create dialogs from one "New" button (`T-045`), icons and the compact project header (`T-046`), Settings in sections (`T-047`), workspaces, projects and areas, tasks, quick capture, people, sites, the editor with notes, log and journal, standalone notes and meetings with the type switch, attachments, meetings, the calendar, task dependencies and recurring tasks, the tasks grid with tags and saved views, custom fields and links, search, trash, version history with undo, backups with restore, print layouts, the Overview.
Open `must` task: `T-032` (the day by hand). This repository, `aharjajarvi/valmu`, is the public copy under Apache-2.0 (`D-083`): the owner published it on 2026-12-19, and work continues here. On 2026-12-20 the repository on GitHub was deleted and created again with one commit (`D-091`, `T-042` L31). So no commit hash and no CI run that the docs cite from before that exists here: the commits up to 2026-12-16 are in the earlier repository, the private archive, and `95f2df8`, `c59cc2f`, `4e32ee5` and the `ci` runs 50527461337 and 50529522217 belonged to the repository as first published. `T-042` is `done`: `ci` run 50604372195 passed every job on the one commit of the repository, `cfd2050` (L32). Before that, the first run of the repository as first published failed one Windows job on a time limit of two API tests, and the second passed (L25, L26). Open `should` tasks: `T-024`, `T-025`, `T-040`, `T-041`, `T-057` (the README with screenshots, in `review`: the owner's look is left), `T-058` (empty grid cells, reported), `T-059` (a tag test that misses its case), `T-060` (Docker steps for users), `T-062` (the editor toggle timing failure on the Windows runner). `later`: `T-038` (CI speed), `T-061` (`verify.sh` and a stale report).
The Windows package builds and passes its packaged-build test (30 checks, at `8a05cbd`, `T-018` L71), and the acceptance day of `T-032` runs against it 10 of 10 (at `bbf48b9`, `T-018` L78) and ran on the work laptop; the owner tested the build on Linux (CachyOS, `T-018` L72). The release workflow works: `release` run 50606872237 built the Windows zip, the Linux tarball and the Docker image from the test tag `v0.0.0` after every suite job had passed, and published nothing itself (`T-018` L81); `T-018` is `done`. Those files are attached to the GitHub pre-release of `v0.0.0`, made by hand (`D-092`, `T-018` L82). `T-046` and `T-052` are `done` with the first `ci` run here. The last two `ci` runs took 9 min 49 s and 10 min 13 s (`T-038` L20, L21).
A task is edited in a centred dialog that steps through its list (`T-053` `done`, `D-093`): `npm run check` passed on this PC (`T-053` L4), and the owner tested the Linux package of `75b6d30` (L5). `ci` run 50632009348 passed every job on `3112ed5` and keeps the suite logs of each Windows and Ubuntu job (`T-056` `done`, L6). `storeUpload` opens its temporary file before it reads the body, and its test waits for the reader, not 20 ms (`T-055` `done`; `npm run check` passed on the branch on this PC: 836 unit, 329 API, 176 migration, 258 end-to-end tests). The Overview's site visit link and the tag dialog's changed fields have tests that fail when they break (`T-050` `done`; `npm run check` passed on the merge with `main`: 259 end-to-end tests). The timer key is hidden until its screen is built, the person page has no back link, and the switcher arrow is an icon, with new shell baselines for Windows and from the Docker check image (`T-051` `done`; 838 unit, 261 end-to-end tests). The single-instance test holds the background attachment hash, whose late "attachment hash finished" line grew the first log, and lets the first log grow only by its own lines (`T-049` `done`; no app code changed). The README shows seven screenshots of a made-up English demo workspace, taken again by `npm run screenshots`, a feature list and the install steps of each package (`T-057` `review`). `npm run check` passed on `main` at `73a777e`, with every task of the coordinator run of 2026-12-20 merged: 838 unit, 329 API, 176 migration, 262 end-to-end tests. `ci` run 50675558164 on `0c5c928` passed every job but `e2e (windows-latest)`, where one timing test of the editor toggle took 1580 ms against 1500 (*Known broken*); the new shell baselines of `T-051` passed inside Docker and on Windows. No question is open. Decisions `D-020`–`D-093` record the choices made while building.

## Do next

| # | Task | Who | Next step | Needs |
|---|---|---|---|---|
| 1 | [`T-032`](tasks/T-032.md) O4 | human | Go through the acceptance day by hand in the packaged app; the checklist is in the task file. The zip in `dist/package/` is built from `bbf48b9`; rebuild it with `npm run package` if `main` has changed | — |
| 2 | [`T-038`](tasks/T-038.md) | human | Decide whether CI speed stays `later`: the three `ci` runs that passed after L21 took 13 min 10 s, 12 min 15 s and 13 min 53 s, over the 12 minutes of C1, and the Windows end-to-end job decides every run (`T-038` L23) | — |
| 3 | [`T-057`](tasks/T-057.md) O5 | human | Read the README on GitHub and look at the seven screenshots in `docs/images/`; approve them or say what to change | — |
| 4 | [`T-029`](tasks/T-029.md) | human | Before real data: set the backup target to another disk and store the passphrase outside this PC (`D-050`) | — |

## Agent queue

| Task | Row | Step |
|---|---|---|
| [`T-038`](tasks/T-038.md) | O3 | Shard `e2e (windows-latest)`, the slowest job of every `ci` run (11 to 14 minutes, L23), then log three runs; C1 needs three in a row under 12 minutes. `later`: queued only when the owner names it |
| [`T-062`](tasks/T-062.md) | O1–O3 | The 23 kB note took 1580 ms to toggle to raw on the Windows runner; find where the time went from the run's trace and a throttled reproduction, not a longer limit |
| [`T-041`](tasks/T-041.md) | O1 | Tasks from the open action items of a note or meeting |
| [`T-058`](tasks/T-058.md) | O1–O3 | The tasks grid's "Project or area" and "Owner" cells are reported empty; reproduce, fix, test |
| [`T-059`](tasks/T-059.md) | O1–O3 | The tag rename-after-recolour test passes with its guard broken; make it reach its case or rename it |
| [`T-060`](tasks/T-060.md) | O1–O3 | `ENVIRONMENT.md` § Package gets the user steps to load and run the released Docker image |

The next free workspace migration is 18 and the next instance migration is 4. Migration numbers must be continuous, so one task with a migration runs at a time. On the development PC run one `npm run check` at a time: an agent takes the lock directory `%TEMP%\valmu-check.lock` (created with `mkdir`, removed after the run) before a full check. How to coordinate agents is in [`CLAUDE.md`](../CLAUDE.md) § Subagents.

## Known broken

| Defect | Where | Task |
|---|---|---|
| The Finnish strings added after the owner's review of 2026-11-13 are not reviewed (`T-015`, `T-013`, `T-017`, `T-030`, `T-016`, `T-019`, `T-037`, `T-029`, `T-028`, `T-039`, `T-021`, `T-027`, `T-023`, `T-022`, `T-031`, `T-020`, `T-043`, `T-044`, `T-045`, `T-046`, `T-047`) | `packages/i18n/src/fi.json` | — |
| The test "a 23 kB note toggles without noticeable delay" failed on the Windows runner in `ci` run 50675558164 (`0c5c928`): the toggle to raw took 1580 ms against the limit of 1500 ms. Its first recorded failure; no task of that push touched the editor. A timing defect in the app until shown otherwise (`CLAUDE.md` § Subagents) | [`e2e/notes.spec.ts`](../e2e/notes.spec.ts) line 166 | [`T-062`](tasks/T-062.md) |
