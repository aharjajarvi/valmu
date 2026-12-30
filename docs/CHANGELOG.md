# Changelog

> **Purpose:** what changed, newest first, by task ID.
> **Audience:** anyone asking "what happened since".
> **Update when:** something ships ([AGENTS.md](../AGENTS.md) § 6).
> **Length rule:** exempt — append-only register ([FORMATS.md](FORMATS.md) § 3).

## 2026-12-30

- Users make their own colour themes in Settings → Appearance and language (`T-067` `done`, `D-102`): a name, a light or dark base and five colours. The app derives the other colours and refuses a theme with unreadable text. The theme button of the top bar opens a list with the custom themes in it. Instance migration 4. Not in the released 0.0.1.
- A meeting can have attendees who are not in People, typed as free text and shown only in that meeting, with "Add to People" (`T-066` `done`, `D-100`). A meeting has a location, and a series a default one (`D-101`). Both are in print, export and History. Workspace migration 18. Not in the released 0.0.1.

## 2026-12-29

- Settings → Backups can check the backup passphrase against the newest backups, set one of your own (at least 12 characters, 6 different), change it and reset it (`T-069`, `D-104`). New backups are made at once, and the install keeps its old keys for the old backups. The user chooses where the key is kept; on Linux "Remember on this computer" is new. The Linux keyring is tried again after a failure, a locked one is recognised, and Settings says what to do. A changed Docker passphrase file can be used from Settings. Not in the released 0.0.1.
- On Windows `start.cmd` runs Valmu without a console window (`T-068`, `D-103`): the window closes when Valmu runs and stays open when the start fails. The tray menu has "Show console" (follows the log) and "Start at login". `--foreground` keeps Valmu in the window. Start at login also works from a folder with letters such as "ä" in its path; before, the Startup file did nothing there. Not in the released 0.0.1.

## 2026-12-28

- `Q-30` answered (`D-102`) and new task `T-067` (`later`): custom themes with a typed name and five base colours, and a theme button that opens a list like the language button; spec § 5, § 6 and § 6.2. No code changed.
- New task `T-066` (`later`): meeting attendees as free text, shown only in that meeting, with "Add to People" afterwards (`D-100`), and a free-text location of a meeting with a default per series (`D-101`); spec UC5, UC13, § 5 and § 6. No code changed.

## 2026-12-23

- Valmu 0.0.1 is released on GitHub with the Windows zip, the Linux tarball and the Docker image, the artefacts of `release` run 51347616342 (`T-018` L84). It is not marked as a pre-release.
- Version 0.0.1: every `package.json` has it, and the golden fixture `v0.0.1` is added (instance schema 3, workspace schema 17). A golden fixture now holds the stored attachment files too (`D-099`, `T-018` L83). No migration since 0.0.0; the app does not change.
- `ci` run 51321732264 on `82d5de3` passed every job in 12:16 (`T-038` L29). The shell screenshot tests passed on Windows and in the Docker check image with the filter chips, so `T-040` is `done` (L6). No code changed.
- `Q-29` answered (`D-098`): the three choices of "action items to tasks" stay as built, spec UC31 states them, and `T-041` is `done`. No code changed.
- The "Site" cells of the tasks grid show the site and the "Waiting" cells the person waited on, also when the names load while the grid draws (`T-064` `done`): the cause and the fix are those of `T-058`.
- After an action item becomes a task, the notice always takes the keyboard focus; before, a frame that came before the notice was drawn lost it (`T-041` L6).
- New tasks from the coordinator run of 2026-12-23: `T-064` (`should`, the grid's "Site" cells can stay empty, "Waiting" to be tested) and `T-065` (`later`, "Line → task" in two tabs can make two tasks, from reading the code). No code changed.
- `verify.sh` of the coordinate skill accepts a relative log path, never prints the report of an earlier run, and exits 1 when a stopped check wrote no report (`T-061` `done`).
- Open action items of a note or meeting become tasks, one at a time or all at once (`T-041`, in `review`): the task goes to the linked project or the Inbox, the line gets a link to it and shows its live status, and the whole action is one undoable write. No migration. "Turn into project" uses the same rules. Three choices wait for the owner (`Q-29`).
- `ENVIRONMENT.md` § Package says how a user loads and runs the released Docker image, and the README links it (`T-060` `done`). On Docker Desktop for Windows with its settings unchanged the app is not reachable from Windows; the section says so.
- The tag rename-after-recolour test reaches the case it names and fails when either of its two guards is broken (`T-059` `done`). The app is unchanged.
- The tasks grid shows the project or area and the owner of each task (`T-058` `done`): AG Grid ignores a new column definition for a cell that React has not mounted yet, so names that loaded in that gap never showed. Both columns now use a cell renderer, and three end-to-end tests with different answer orders guard it. The "Site" column has the same defect (*Known broken*).
- The tree's type filter shows Notes and Meetings, each with a count (`T-040`); Meetings is there only while the feature `meetings` is on. The shell screenshots did not change. Open: the first `ci` run with it (O3).

## 2026-12-22

- `ci` run 51057180020 on `7d70040`, the first with `D-097`, passed every job in 13:32. On Windows the search index rebuild took 3.8 s, the API test of 1 000 reorders 12.3 s and the editor toggle test 2.9 s (`T-063` L17, `T-038` L28). No code changed.
- `T-063` is `done` (`D-097`): until the performance work, the tests enforce the spec's speed targets with five times slack (`TIME_SLACK` in the test kit; the search rebuild 30 s at 150 s, a search and the editor toggle 1 500 ms at 7 500 ms), and every other test, hook and Playwright timeout is at least four times the slowest of the last five `ci` runs (the API tests 30 s → 180 s). The owner: "go with longer timeouts since this is early build and performance tuning should only come later". The spec, the app and the backup's timing-equality check are unchanged.
- `ci` run 51046740746 on `86493c4`, the first with `D-096`: the Windows migration job used `D:\a\_temp`, the search rebuild's commit took 1.1 s instead of 4.3 to 20 s, and the job 211 s instead of 291 to 425 s (`T-063` L15, run 1 of 3). The run failed `static-unit-api (windows-latest)`: the API test of 1 000 reorders timed out at 30 s, after 15.8 to 26.5 s in earlier runs (`T-038` L27, *Known broken*). No code changed.
- `Q-28` answered (`D-096`): the Windows migration job of `ci` sets `TEMP` and `TMP` to the runner's temp folder, so the migration suite's database files are no longer in the user's temp folder, and `search-size.test.ts` prints the folder it used. The next three `ci` runs judge whether the search rebuild's commit waits less (`T-063` O5). The app and the limits are unchanged.
- `ci` run 51031170502 on `9d7becb` passed every job in 12:23 (`T-038` L26). `D-095` took effect on the Windows runner, but the search index rebuild's commit still waited 20.0 s on file writes with 0.2 s of CPU time; the rebuild took 22.4 s (`T-063` L13). `Q-28` asks the owner for the next step. No code changed.
- The search index rebuild holds its transaction in a larger page cache and gives the connection its own back afterwards (`T-063` O3, `D-095`): its index parts no longer spill to the WAL before the commit, and on this PC it makes 33 % fewer write calls and takes 1.5 s instead of 1.7 s. `synchronous` and the limits of the test are unchanged; the next `ci` runs on Windows judge it.
- `ci` run 51017114943 on `7b2e591` passed every job in 12:50 (`T-038` L25). It printed the parts of the search index rebuild: on the Windows runner the commit waited 4.3 s on file writes with 125 ms of CPU, and every other part computed as fast as on Ubuntu; the rebuild took 5.5 s, against 23.5 to 32.2 s in earlier runs (`T-063` L7). `T-063` goes on with the commit. No code changed.
- `T-063` is in progress: the search index rebuild took 24.9, 23.5 and 32.2 s on the Windows runner in the three `ci` runs that kept their logs, against 1.9 to 3.2 s on Ubuntu and 1.7 s on this PC, where every part only computes (L2, L3). `rebuildSearchIndex` reports the wall time, CPU time and file reads and writes of each part, and `search-size.test.ts` prints them, so the next `ci` run shows which part is slow on Windows (L4). The limits are unchanged.
- New task `T-063` (`should`): find why the search index rebuild took 32.2 s on the Windows runner in `ci` run 50992222523, from the times the test prints in earlier runs and a measurement, before any change to its 30 s limit. No code changed.
- `T-062` is `done`: `ci` run 50992222523 on `2a71930` passed `e2e (windows-latest)`, the editor toggle test included (L9). The run failed `migration (windows-latest)` instead: the search index rebuild test took 32.2 s against its 30 s limit (*Known broken*, task proposed; `T-038` L24). No code changed.
- `Q-27` answered (`D-094`): the editor toggle test keeps its 1500 ms limit in both directions, `T-062` C2 is met, and the next `ci` run on Windows is its check (`T-062` O4). No code changed.

## 2026-12-21

- `T-062` is in progress: the 1580 ms of the failed toggle went into the click's own work on the page, not the server (L2). The click no longer parses the whole note to find the cursor's block, the formatted view is not drawn again as it goes, it loads its text once instead of at every render, and the code-block highlighter keeps its last results. At the 10× slowdown that reproduced the failure, the toggle to raw takes 930–1198 ms instead of 1370–1694; to formatted, 1729–1845 instead of 2041–2379 (L3, L4). The test's 1500 ms limit is unchanged. Open: `Q-27` (how C2 is judged) and the next `ci` run.
- New task `T-062` (`should`): find why the 23 kB note took 1580 ms to toggle to raw on the Windows runner in `ci` run 50675558164, from the run's trace and a reproduction on this PC, before any change to the test's 1500 ms limit. No code changed.
- `ci` run 50675558164, the first after the coordinator run of 2026-12-20 was pushed, passed every job but `e2e (windows-latest)`: the test "a 23 kB note toggles without noticeable delay" took 1580 ms against its 1500 ms limit (*Known broken* in `STATUS.md`). `T-038` L23 logs it and the four `ci` runs before it: none counts toward C1, and the Windows end-to-end job is the slowest in each. No code changed.

## 2026-12-20

- New tasks from the findings of the coordinator run of 2026-12-20: `T-058` (`should`, the tasks grid's "Project or area" and "Owner" cells reported empty), `T-059` (`should`, the tag rename-after-recolour test passes with its guard broken), `T-060` (`should`, user steps to load and run the released Docker image) and `T-061` (`later`, `verify.sh` prints a stale check report after a relative log path). No code changed.
- `T-057` is in `review`: `README.md` shows seven screenshots of the main screens in `docs/images/`, a feature list and the install steps of the Windows zip, the Linux tarball, the Docker image and the sources. `npm run screenshots` starts an empty instance with a fixed clock, creates a made-up English demo workspace through the app and takes the screenshots again; `--check` compares them pixel by pixel with a small tolerance, because Chromium does not draw rounded corners alike on every page load (L10). The owner's look after the push is left (O5).
- `T-049` is `done`: the first log file of the single-instance test grew by the line "attachment hash finished" of the background hash (`T-036`), written after `listening`. The test now holds the hash with `VALMU_TEST_ATTACHMENT_HASH=manual`, releases it between its snapshots, and lets each log file grow only by lines the first instance printed (L2–L5). No app code changed.
- `T-051` is `done`: `global.timer` is hidden while the time screen is not built, as the "go to" keys of unbuilt screens are (`D-077`); the person and organization pages have no back link (the breadcrumb has back) and the key `person.back` is removed; the workspace switcher's arrow is a `lucide-react` icon. The four shell baselines are new: Windows from this PC, Linux from the Docker check image, each looked at.
- `T-050` is `done`: with `sites` off the Overview has no site visit link, and with `sites` on it has one; the test checks both instead of a navigation entry that no longer exists. A new test holds the tag write answers and checks that the edit dialog sends only the fields changed since it opened (L2–L5). No app code changed.
- `T-055` is `done`: `storeUpload` waits until its temporary file is open before it reads the body. The test failed under load because the file was opened late, and an upload that failed before the open could leave a `.upload-*.tmp` file until the next start; neither happens now. The test waits for the reader of the body instead of a fixed 20 ms, and a new test covers a body that fails before the open (L2–L4).
- New task `T-057` (`should`): the README gets screenshots of the main screens, taken by a script from a made-up English demo workspace, a feature list and the install steps of each package. No code changed.
- `T-056` is `done`: `ci` run 50632009348 passed every job and kept the suite logs as `check-logs-<os>-<part>`. On the Windows runner the HTTP crash test's first write after a start is answered in 31 to 58 ms (L6). No code changed.
- New task `T-056`: the HTTP crash test of `durability.test.ts` failed on the Windows runner in `ci` run 50622579811 (`expected 5 to be greater than 10`). It killed the server after a fixed 150 to 350 ms; it now kills each round once the round has its own confirmed writes, two rounds send their writes 300 ms late, and each round prints its times. No app code changed.
- `T-053` is `done`: the owner tested the Linux package built from `75b6d30` (L5). `CLAUDE.md` gets three PowerShell notes; the end-to-end tests close the editor dialog with one helper, `closeEditor`; spec § 6.1 says which shortcuts run while a dialog is open. No app code changed.
- A task is edited in a centred dialog instead of the side panel, and the content column always has the full width (`T-053`, `D-093`, `Q-26` answered). The dialog steps to the previous and next task of the list, the grid or the calendar day (`j` `k` `↑` `↓` outside text fields, `Alt+PageUp` `Alt+PageDown`, two buttons) and shows the position. A click on the background, `Esc`, `Ctrl+Enter` and ✕ save and close; a save error keeps it open. Inside the dialog the shortcut table runs save, close, undo and redo. `T-053` is in `review`: the owner's look on the wide screen is left.
- The test build 0.0.0 is a GitHub pre-release with the Windows zip, the Linux tarball and the Docker image attached, made by hand from the artefacts of `release` run 50606872237 (`D-092`). `README.md` links to the Releases page. No code changed.
- `T-018` is `done`: `release` run 50606872237 built the Windows zip, the Linux tarball and the Docker image from the test tag `v0.0.0` after every suite job had passed. Nothing is published. No code changed.
- `ci` run 50604372195 passed every job on `cfd2050`, the one commit of the repository created again (`T-042` L32). No code changed.
- The repository on GitHub is deleted and created again with one commit (`D-091`, `T-042` L31): the commit hashes and CI runs cited before this entry do not exist in it. The app does not change.
- `ci` can be started by hand (`workflow_dispatch`), because the push that replaced the history started no run (`T-042` L30). The app does not change.
- The history of `main` is one commit again (`D-091`, `T-042` L29): the commit hashes cited before this entry are not in it. A comment of `ci.yml` is corrected. The app does not change.
- The owner is named `aharjajarvi` in the copyright line of `README.md` and in the spec (header, § 15), not by the full name (`D-091`). No code changed.
- `T-042`: the repository on GitHub has a description and topics. `README.md` points to `docs/ENVIRONMENT.md` and says that the history before 2026-12-19 is in a private archive; `AGENTS.md` § 1 and `STATUS.md` describe CI as it runs now. No code changed.

## 2026-12-19

- `T-042` is `done`: `ci` run 50529522217 of the public repository passed every job on `c59cc2f`. `T-018` O5, the test tag, waits for nothing. No code changed.
- `T-042` O7, O8: the code is public at `aharjajarvi/valmu` with one commit, and work continues there. Its first `ci` run, 50527461337, passed 11 of 12 jobs. The two tests of `container-ranks.test.ts` ran into the 30 s limit on the Windows runner and now have a limit of 120 s. The app does not change.
- `T-046` and `T-052` are `done`: in that run the shell screenshot tests passed inside Docker with the baselines made on the development PC, and the Ubuntu job skipped them (`D-082`).
- `T-018` O5: the test tag waits for a `ci` run that passes every job (`T-042` O13).

## 2026-12-16

- `T-042` O11: the public copy is built again from `public-base` and passes `check`, `check:docker`, the name check and gitleaks. What is left is the owner's push (O7).
- `T-042`: every example in the spec, the mockup, the seed and the test samples is invented (`D-090`). The app does not change.
- `T-042` O9: `release` keeps uploading its packages as workflow artefacts in the public repository (`D-089`). No code changed.
- `T-042` O10: the copy is rebuilt from `public-base` with the name check; it passes `check`, `check:docker`, the name scan, gitleaks and a test push. What is left is the owner's: O9 and the push (O7).
- `T-042` O6: the pre-push hook `.githooks/pre-push` and `npm run name-check` refuse a commit that adds a name of the private stems file (`npm run hooks:install`; `ENVIRONMENT.md` § Name check).
- `T-042` O5: the tag `public-base`; the one-commit copy passes `npm run check`, `npm run check:docker`, the name scan and a gitleaks scan.
- `T-042` O4: new `-linux-docker` shell baselines from the check image; `npm run check:docker` passes.

## 2026-12-15

- `T-042` O3, O4: the sample content is prepared for publication; the licence is Apache-2.0 (`LICENSE`, every `package.json`, spec § 15, `README.md`, `D-083`); new Windows shell baselines. The Linux baselines are not yet retaken.

## 2026-12-13

- `T-042` starts: it does not wait for the hand run of `T-032` O4 (`D-088`). Who can download the workflow artefacts of a public repository is checked (`T-042` L10). No code changed.

## 2026-11-16

- New task `T-055` (`should`): the `storeUpload` unit test waits a fixed 20 ms for the temporary file and failed twice under load. No code changed.
- `T-018` O10: the acceptance day of `T-032` passes 10 of 10 against the packaged app on the system clock (`npm run test:package-acceptance`, L78).
- `T-054`: every time one write stores comes from one clock reading (`D-087`), so `waiting_since` and `done_at` are no longer 1 ms before `created_at` or `updated_at` on the system clock; tested with a clock that moves on each reading.
- New task `T-054` (`must`): one clock reading per write, so `waiting_since` is never before `created_at`; `T-018` O10 waits for it. No code changed.
- `T-018` O11, O12: AG Grid 36.3.0 (`D-086`); the backup key on a Linux desktop in the keyring through `secret-tool` (`D-085`), and the Docker passphrase file has its own packaged-build check; C4 met. O10: the acceptance day runs against the packaged app (`npm run test:package-acceptance`) and fails 6 of 10 on a `waiting_since` defect, so O10 stays open.
- `T-048`: only the last breadcrumb part of an item page has `aria-current="page"`; the parent parts are plain links (`breadcrumb.tsx`), checked on pages of three to six parts.
- New task `T-053` (`later`, after `T-042`) and question `Q-26`: the task editor panel on a wide window; finding F17 of the acceptance day (`T-032`). No code changed.
- `T-042` is `must` and waits only for the open `must` tasks, not for the `should` tasks (`D-084`).
- The public copy does not wait for a CI run of the private repository: the rows of `T-018`, `T-046` and `T-052` that need a run are done with the first runs of the public repository (`D-084`). No code changed.

## 2026-11-15

- The public copy is decided: Apache-2.0, the documentation goes along, work continues in the public repository (`D-083`); the plan of `T-042` is revised. No code changed.
- `npm run check:docker` runs every suite in the Debian check image on the development PC under the check lock; the image is pinned by digest; Linux screenshots are compared only in it, with new `-linux-docker` shell baselines made here, and the Ubuntu set is removed (`T-052` O2–O4, `D-082`). A CI run (O5) is still needed.
- Linux screenshots are to be taken only in the Docker check image, whose baselines may be made on the development PC; until `T-052` O4 is on `main` they still come from CI (`D-082`). No code changed.
- New task `T-052` (`should`): run the Docker check on the development PC, and a proposal for the owner to take Linux screenshots only in the check image. No code changed.
- New tasks from the findings of the GUI overhaul run: `T-048` (`must`, only the last breadcrumb part is the current page), `T-049` (`should`, the single-instance test under load), `T-050` (`should`, two test gaps), `T-051` (`later`, three leftovers of the overhaul). No code changed.
- Settings is a list of sections in three groups (the active workspace, personal, this installation), each with its own address; one setting row and save rule; one row form with a "more" menu for tags, sites, custom fields and workspaces; status tiles on Backups; theme, language, shortcut rebinding and file folders moved in; links into Settings from feature-off pages, the Files tab, the `?` overlay and the command palette (`T-047`, `D-081`).
- Each item type has one icon everywhere it is shown; the tabs of a project or area have icons; row actions are icon buttons with a tooltip; the project and area header is compact, with a status pill, a "more" menu and a progress bar of done tasks; a test finds no button without an accessible name on any screen (`T-046` O1–O6, `D-080`). New Windows shell baselines; `T-046` O8 and O9 wait for a push. `T-047` no longer waits for `T-046` (owner, 2026-11-15).
- Items are created in centred dialogs from one "New" button in the top bar and from a "+" in the tree; the form under the tree is gone; `n` opens the new-task dialog; the side panel is 440 px wide beside a content column of at most 1 200 px (`T-045`, `D-079`). New Windows shell baselines.
- A breadcrumb with a back button is above every page; the tab of a project or area is in the address; the sidebar keeps the parent of an open item marked; the browser tab shows the page's name (`T-044`, `D-078`). New Windows shell baselines.
- The shell is rebuilt (`T-043`, `D-074`, `D-077`): a top bar with the workspace switcher, capture line, search, theme, language, shortcut help and Settings; a navigation of seven entries with `lucide-react` icons and two counts; no entry or "go to" key for a screen that is not built, and its address says so; one empty-state component on every screen and tab; date and ISO week on the Overview heading. New Windows shell baselines; the Linux and Docker ones are stale until CI makes new ones (`T-046` O8).
- New `coordinate` skill for a session that runs several agents, with `verify.sh`, which runs `check` under the check lock (`D-075`). No app code changed.
- Settings overhaul decided: a list of sections in three groups (the active workspace, personal, this installation), one address per section, one row form and one save rule, status tiles on Backups (`D-076`). Spec § 6 rows "Settings" and "Backups & status" and § 13 say so. New task `T-047`, priority `should`, after `T-043`, `T-045` and `T-046`. No code changed.
- GUI overhaul decided and put in the MVP: a top bar, a navigation of seven entries with icons, a breadcrumb with back, create dialogs, empty states and icons (`D-074`). Spec UC30, § 6, § 6.2, § 6.3 and § 13 say so. New tasks `T-043`–`T-046`; `T-032` O4 and `T-040` O1 wait for them. No code changed.
- New task `T-042`: a public copy of the code, after the MVP and only with the owner's OK (`D-073`).
- CI no longer runs for a push that changes only documentation (`D-072`).
- The release workflow installs the headless browser that the packaged-build test needs; the first release run (test tag `v0.0.0`, run 43694210100) failed without it (`T-018`).
- CI run 43690754854 passed every job on Windows, Linux and in Docker for the first time; the Linux package and the Docker image pass their packaged-build tests (`T-018`).

## 2026-11-14

- `j`, `k`, `↓` and `↑` pressed right after opening the Inbox, a task list, the Tasks grid, the trash or a site's page, before its rows arrived, are no longer lost; they are applied when the rows arrive (CI runs 43641062306, 43570984275) (`T-014`, `D-071`).
- A dialog opened again right after closing (the palette: `Enter` on a project, then `Ctrl+K`; or `Esc` then `Ctrl+K`) is no longer closed by the late close event of the earlier one (CI run 43636866463) (`T-012`, `D-070`).
- `tasklint generate` also writes the data of the documentation viewer, so the viewer follows every task change (`D-069`).
- Documentation viewer `docs/viewer.html` with release progress per version of spec § 13 and feature progress per use case; `tasklint generate` and `npm --prefix tools/tasklint run viewer` write its untracked data file (`D-069`).
- Fixes of CI run 43630581068: the writes of one task, tag, custom field or saved view are chained, so a second key or click before the first answer is no longer refused as a conflict; a Settings row's save closes only its own form; API tests wait for the background attachment hash before they change stored files (`T-019`, `T-036`, `D-068`).
- CI run 43630581068: 15 min 18 s, run 3 of 3; `T-038` C1 (12 minutes) is not met (`T-018`, `T-038`).
- Print layouts: a table wider than A4 steps down (smaller text, then headings that break, then every cell) until it fits; fixes the 12-column grid in Finnish and with wide system fonts (CI run 43621040754) (`T-031`, `D-067`).
- CI run 43621040754: 16 min 30 s; the Linux screenshot tests pass with the committed baselines (`T-018`, `T-038`).
- Print layouts: "Tulosta / PDF" on notes and log entries, a project's log, task lists, meeting notes, the project status page and the tasks grid; A4, always light, header and page numbers on each page; checked on a real PDF of headless Chromium (`T-031`, `D-064`).
- Standalone and linked notes and meetings: notes and single meetings in a folder of the tree, link and unlink, the note ↔ meeting switch that keeps the ID, and "turn into project" (workspace migration 17) (`T-020`, `D-065`).
- Questions `Q-22`–`Q-25` answered; new tasks `T-040` (Notes and Meetings chips of the tree) and `T-041` (tasks from open action items) (`D-066`).
- Task dependencies and recurring tasks: "Blocked by" in the task editor with a cycle check, blocked tasks left out of Next 5 and a "now unblocked" badge; recurring templates on projects and areas (RRULE, n-th weekday, first working day, ISO week, Finnish days off) and a generator that creates each occurrence once and catches up after downtime (workspace migration 16) (`T-022`, `D-062`).
- Faster start with many attachments: the start checks file sizes only and hashes the files in the background, reported in `/api/health`; 10 GB of files: first answer 0.58 s instead of 10.5 s. Updates still hash every file (`T-036`, `D-061`).
- Questions `Q-20` and `Q-21` answered with their defaults (`D-063`).
- CI run 43600635276: 15 min 47 s with the parallel jobs (57 min before); every suite passes on Windows. Linux screenshot baselines from that run, for the Ubuntu runner and the Docker check image (`T-018`, `T-038`).
- Custom fields and links: Settings → Custom fields, values on projects, areas, tasks, notes and meetings, URL templates, links to URLs, files and folders opened by stored ID only, grid columns and filters, values in search (workspace migration 15) (`T-023`, `D-059`).
- Version history: the History section on task, note, log entry, project and meeting pages, inline and side-by-side diff, restore as a new version, `Ctrl+Z` and `Ctrl+Shift+Z` for the last action in the tab (`T-027`, `D-058`).
- Faster tests: test servers start from a bundle and copy a seeded template; `check` takes about 400 s instead of 635 s on the development PC; `npm run check -- --suites`; CI split into parallel parts, not yet run (`T-038`, `D-056`, `D-057`).
- Questions `Q-13`–`Q-19` answered with their defaults (`D-060`).
- `CLAUDE.md` § Subagents: six rules for coordinating agents (one check at a time, merge `main` before verification, one migration at a time, facts from files, CI timing failures, Linux baselines).
- The Overview: counters, Next 5 with reasons, the project table, attention signals in the sidebar and the tree, thresholds in Settings (workspace migration 14) (`T-021`, `D-055`).
- After a restore on an empty install the backup key is set up from the entered passphrase (`T-039`, `D-054`).
- CI run 43570984275: every suite passes on Linux and inside Docker. The Linux screenshot baselines are removed again because the sidebar changed.
- Linux screenshot baselines from CI run 43567241008, for the Ubuntu runner and for the Docker check image (`T-018`).
- Full-text search: the Search screen and the palette over one index with Finnish stems (workspace migration 13) (`T-028`, `D-053`).
- Restore from a backup on the first-start screen of an empty install (`T-039`, `D-052`).
- Fixed: `Tab` right after an arrow key lost the focus in the calendar; Rename right after a save closed the form in Settings → Tags. Screenshot fonts are applied to the page and checked on real elements (`T-018`, `D-051`); not yet re-run in CI.

## 2026-11-13

- Backups of every database and of the attachment files, encrypted with AES-256-GCM; restore with a snapshot and verification; the Markdown export; Settings → Backups & status; the nightly schedule; `/api/health` shows the read-only state and when the invariants were checked (workspace migration 12) (`T-029`, `D-050`). New task `T-039`.
- CI run 43493103472: the Windows job and the Docker image job pass; on Linux only the two screenshot tests fail. `T-016` done (its tests pass on Linux). The font check of the screenshot tests accepts the installed fonts on Linux.
- Questions `Q-04`, `Q-05`, `Q-07`–`Q-12` answered with their defaults (`D-049`).
- Eight findings of the acceptance day fixed: code prefix in the pickers, done in place on a site's list, the page's site in capture, focus in a new log entry, fast topic entry, names of pasted images (`T-037`, `D-048`).
- Tasks screen with the grid, bulk edit, saved views and tags; `%tag` in capture (workspace migration 11) (`T-019`, `D-047`).
- Fixed: a downloaded attachment stayed open on the server and blocked moving its folder; fast ticks in a meeting could undo themselves on screen. Linux screenshot fonts and the Docker locale for CI, not yet re-run (`T-018`, `D-046`). New task `T-038`.
- The MVP acceptance day as one scripted end-to-end scenario in Finnish and English; 16 findings recorded, one fixed (keys typed right after `Tab` in the capture picker) (`T-032`, `Q-12`). New task `T-037` for eight findings.
- Attachments: workspace migration 10 and instance migration 3, storage by hash, paste and drop in the editor, references into named file roots, the Files tab, attachments in the trash (`T-016`, `D-045`). New task `T-036`.
- Calendar with month and week views of task due dates (`T-030`, `D-044`, `Q-11`). Fixed: calendar dates showed one day late in time zones at UTC+13 and more.
- Meetings: workspace migration 9, meeting series with the agenda backlog, the meeting page with `d` and `c` on topics, notes, attendees and decisions, action items as tasks, meetings in the trash, the palette and the journal (`T-017`, `D-043`, `Q-10`).
- Sites and locations: workspace migration 8, Settings → Sites, the site of a task and "needs presence", the default site of a project, grouping and filtering by site, the list of one site's open tasks, `+site` in capture; a capture code needs a letter (`T-013`, `D-042`). `T-012` done.
- Fixed: a development build could start inside the real data directory when a parent folder was reached through a short name or a link. Fixes for the eight failures of the first CI run, not yet re-run in CI; screenshot baselines per environment (`T-018`, `D-041`, `Q-09`).
- Editor with formatted and raw Markdown views, entity links and the person picker; notes, log entries and the journal (workspace migration 7); "line → task"; notes in the trash and the command palette (`T-015`, `D-040`, `Q-07`, `Q-08`). `T-026` done.
- Remote on GitHub with CI on GitHub Actions (`D-038`); call orders not in the MVP (`D-039`); Finnish strings reviewed, `T-009` done; no old data needs a fix (`T-026` O9).
- Quick capture: the token and date parser, the capture line with chips and pickers, multi-line paste, the command palette on `Ctrl+K` (`T-012`, `D-037`).
- The package ran on the work laptop (`T-018` C6). Fixed: the command window stayed open after start at login.
- Trash and restore: the Trash screen, restore with the choice for an item whose parent is in the trash, a project delete takes its tasks along, the trash registry, the invariant `trash-containers` (`T-026`, `D-036`).
- People and organizations: workspace migration 6, the "me" person, the People screen, task owner and "waiting on" in the editor and with `w`, the lists "My tasks" and "Waiting on others" (`T-014`, `D-035`, `Q-06`).
- Creating a project, area or folder and pinning rewrite the ranks of the list when no rank fits (`T-035`, extends `D-033`).
- Packaging: `npm run package` for Windows x64, Linux x64 and Linux arm64, the packaged-build test, the Windows launcher with tray icon and start at login, the release command; Dockerfile, systemd service file and CI workflows written and not yet run (`T-018`, `D-034`, `Q-03`–`Q-05`).
- Tasks and subtasks: workspace migration 5, two invariants, the task API, the task list on the Inbox screen and on project and area pages, the editor side panel, the "changed elsewhere" dialog, the 10 000-task size test, the rank rewrite (`T-011`, `D-033`). New task `T-035`.
- Projects screen: reorder and move projects, areas and folders with the mouse or the keyboard; move a project or area to the trash from its page (`T-034`, `D-032`).
- The packaged spike ran on the work laptop with no prompt; `T-003` is done and `T-018` can start. `Q-02` answered: no kanban mode in the MVP (`D-031`).
- Projects, areas, the Inbox, folders and pins: workspace migration 4, four invariants, the API, the sidebar tree with filters and pins, the Projects screen, project and area pages (`T-010`, `D-030`). New task `T-034` for the UI to move, reorder and delete.
- Workspace client: first-start screen, switcher with `Alt+Shift+1…9`, workspace header, Settings → Workspaces, feature toggles with a row count, accent colour per workspace, user settings stored on the server (`T-033`, `D-029`).

## 2026-11-12

- Specification completed: use cases `UC1`–`UC33`, all draft questions decided (`D-001`–`D-014`).
- UI mockup "Option A refined" recorded as the UI reference (`D-012`).
- Repository organisation set up: `AGENTS.md`, `CLAUDE.md`, `docs/` registers and formats, tasks `T-001`–`T-005` (`D-015`).
- App named Valmu; old working title removed from the spec, licence, README, agent rules and mockup; spec moved to `docs/SPEC.md` (`T-001`, `D-016`).
- Workspaces on the server: local user, user settings, workspace settings, membership check before a workspace file, routes under `/api/w/:workspaceId/`, feature toggles, registration of a copied workspace (`T-007`, `D-028`). The client part is the new task `T-033`.
- App shell: sidebar, capture-line and side-panel slots, 17 empty routes, `packages/i18n` with the key check, light and dark theme tokens with a contrast audit, the shortcut map with rebinding (`T-009`, `D-027`).
- Local runtime: `Host`/`Origin` check, install token, single-instance lock taken before any database, change events over server-sent events, daily log files without user content (`T-008`, `D-026`).
- Entity base: common columns, `container` and `audit_log` (workspace migration 2), the audit-logged write path with optimistic locking and version merging, date, money and duration rules, three invariants (`T-006`, `D-025`).
- Migration runner with snapshot, rehearsal, atomic apply, verification and automatic restore; invariant checker; seed generator; first golden fixture; the `migration` suite in `check` (`T-004`, `D-024`).
- MVP of spec § 13 split into tasks `T-006`–`T-032`; question `Q-02` raised (kanban mode); `tasklint` accepts use-case IDs with one digit.
- Code layout and toolchain: `apps/server`, `apps/web`, `packages/schema`, `packages/testkit`; the `check` command with a JSON report, isolated test instances, end-to-end failure artefacts, `GET /api/health`, the `dev` command, the licence check (`T-002`, `D-022`, `D-023`).
- `tools/tasklint`: lint for task files, generator of the `TASKS.md` index, next free IDs; three format rules made exact (`T-005`, `D-021`).
- Packaging spike in `spikes/packaging/`: a zip folder with its own Node.js runtime and `better-sqlite3`, and a scripted clean-environment smoke test that passes; Windows package format decided (`T-003`, `D-020`).
- MVP scope widened (`D-017`); sign-in on the personal install changed to Authelia plus the app's own login (`D-018`); agent-run development loop added as spec § 12.8 (`D-019`). Employer name removed from three example sentences of the spec.
