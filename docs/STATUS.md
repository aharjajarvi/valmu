# Status

> **Purpose:** where the project stands and what to do next.
> **Audience:** everyone, on every cold start.
> **Update when:** a task changes status ([AGENTS.md](../AGENTS.md) § 6).

**Updated:** 2026-12-30

## Summary

The specification (`UC1`–`UC33`) is complete; the MVP of spec § 13 is tasks `T-006`–`T-037` and the GUI overhaul `T-043`–`T-047` (`D-074`, `D-076`), of which 34 of 37 are `done`: every `must` task except `T-032`.
On `main`, with `ci` run 50604372195 passing every job on Windows, Linux and in Docker on 2026-12-20 (834 unit, 329 API, 176 migration, 255 end-to-end tests): the rebuilt shell with a top bar and a navigation of seven entries with icons (`T-043`), the breadcrumb with back (`T-044`), create dialogs from one "New" button (`T-045`), icons and the compact project header (`T-046`), Settings in sections (`T-047`), workspaces, projects and areas, tasks, quick capture, people, sites, the editor with notes, log and journal, standalone notes and meetings with the type switch, attachments, meetings, the calendar, task dependencies and recurring tasks, the tasks grid with tags and saved views, custom fields and links, search, trash, version history with undo, backups with restore, print layouts, the Overview.
Open `must` task: `T-032` (the day by hand). This repository, `aharjajarvi/valmu`, is the public copy under Apache-2.0 (`D-083`), created again with one commit on 2026-12-20 (`D-091`): the commits and CI runs the docs cite from before that are in the private archive (`T-042` L31, L32). Open `should` tasks: `T-024`, `T-025`, `T-057` (README, in `review`). `later`: `T-038` (CI speed), `T-065` (duplicate task from two tabs), `T-068` (start without a console window, in `review`). The backup passphrase can be checked, chosen, changed and reset, and Linux can remember the key (`T-069`, `D-104`); users make custom themes (`T-067`), and meetings have free-text attendees and a location (`T-066`). None is in 0.0.1.
The Windows package builds and passes its packaged-build test (30 checks, at `8a05cbd`, `T-018` L71), and the acceptance day of `T-032` runs against it 10 of 10 (at `bbf48b9`, `T-018` L78) and ran on the work laptop; the owner tested the build on Linux (CachyOS, `T-018` L72). `release` run 50606872237 built the Windows zip, the Linux tarball and the Docker image from the test tag `v0.0.0`; they are attached to its GitHub release, made by hand (`T-018` `done`, L81, L82, `D-092`). Version 0.0.1 is the latest GitHub release since 2026-12-23: the same five files, built by `release` run 51347616342 from the tag `v0.0.1` on `217881f`, every job passed (`T-018` L84).
Done on 2026-12-20: the task dialog (`T-053`, `D-093`), the suite logs of CI (`T-056`), and from the coordinator run `T-055`, `T-050`, `T-051` and `T-049`; the README with screenshots is in `review` (`T-057`). The editor toggle is cheaper and its test passes on the Windows runner (`T-062` `done`, `D-094`); the tests enforce the spec's speed targets with five times slack until the performance work (`D-097`); `ci` run 51057180020 on `7d70040` passed every job. Done on 2026-12-23: the tasks grid shows the project or area, owner, site and waiting person of each task (`T-058`, `T-064`), the tree's type filter has Notes and Meetings (`T-040`), open action items become tasks (`T-041`), a tag test reaches its case (`T-059`), Docker steps for users (`T-060`), `verify.sh` prints only its own run's report (`T-061`); the full check on this PC passed (857 unit, 335 API, 180 migration, 283 end-to-end tests, `T-064` L3), and `ci` run 51321732264 on `82d5de3` passed every job. Decisions `D-020`–`D-099` record the choices made while building.

## Do next

| # | Task | Who | Next step | Needs |
|---|---|---|---|---|
| 1 | [`T-032`](tasks/T-032.md) O4 | human | Go through the acceptance day by hand in the packaged app; the checklist is in the task file. Use `valmu-0.0.1-win-x64.zip` of the GitHub release, or build a newer one with `npm run package` if `main` has changed | — |
| 2 | [`T-038`](tasks/T-038.md) | human | Decide whether CI speed stays `later`: every `ci` run that passed after L21 took over the 12 minutes of C1 (12:15 to 13:53, `T-038` L23) | — |
| 3 | [`T-057`](tasks/T-057.md) O5 | human | Read the README on GitHub and look at the seven screenshots in `docs/images/`; approve them or say what to change | — |
| 4 | [`T-068`](tasks/T-068.md) O2 | human | Try the tray menu of a package built from `main`, and sign in to Windows once with "Start at login" on | — |
| 5 | [`T-029`](tasks/T-029.md) | human | Before real data: set the backup target to another disk and store the passphrase outside this PC (`D-050`) | — |

## Agent queue

| Task | Row | Step |
|---|---|---|
| [`T-038`](tasks/T-038.md) | O3 | Shard `e2e (windows-latest)`, the slowest job of every `ci` run (L23), then log three runs; `later`, queued only when the owner names it |

The next free workspace migration is 19 and the next instance migration is 5. Migration numbers must be continuous, so one task with a migration runs at a time. On the development PC run one `npm run check` at a time: an agent takes the lock directory `%TEMP%\valmu-check.lock` (created with `mkdir`, removed after the run) before a full check. How to coordinate agents is in [`CLAUDE.md`](../CLAUDE.md) § Subagents.

## Known broken

| Defect | Where | Task |
|---|---|---|
| The test "a priority key, then `d`, then `2` and `3`" failed once in a full run with `Fetch response has been disposed`, and passed 15 of 15 when repeated (`T-069` L6) | `e2e/tasks.spec.ts`, `lateAnswers` in `e2e/shell-helpers.ts` | — |
| The Finnish strings added after the owner's review of 2026-11-13 are not reviewed (`T-015`, `T-013`, `T-017`, `T-030`, `T-016`, `T-019`, `T-037`, `T-029`, `T-028`, `T-039`, `T-021`, `T-027`, `T-023`, `T-022`, `T-031`, `T-020`, `T-043`, `T-044`, `T-045`, `T-046`, `T-047`, `T-041`, `T-069`, `T-066`, `T-067`) | `packages/i18n/src/fi.json` | — |
