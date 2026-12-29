# Tasks

> **Purpose:** the index of all tasks. One row per file in [`tasks/`](tasks/).
> **Audience:** agents picking a task; the owner checking progress.
> **Update when:** a task is added or its status, priority or blockers change. The table is written by the `generate` command ([`ENVIRONMENT.md`](ENVIRONMENT.md) § Task files); do not edit it by hand.

<!-- tasklint:index:begin -->
| ID | Title | Status | Priority | Spec | Blocked by |
|---|---|---|---|---|---|
| [`T-032`](tasks/T-032.md) | Script the MVP acceptance day as an end-to-end scenario | review | must | § 13, § 12.5 | — |
| [`T-025`](tasks/T-025.md) | Add deadline reminders and the daily summary | todo | should | UC27, § 3.2 | `T-011` |
| [`T-024`](tasks/T-024.md) | Add the asset hierarchy | todo | should | UC10, § 5 | `T-013` |
| [`T-057`](tasks/T-057.md) | Expand the README and add screenshots of the main screens | review | should | — | — |
| [`T-069`](tasks/T-069.md) | Check, change and reset the backup passphrase, and keep the key on Linux | todo | later | § 3.3, § 6, § 12.5 | — |
| [`T-067`](tasks/T-067.md) | Add custom themes and a theme list in the top bar | todo | later | § 5, § 6, § 6.2 | — |
| [`T-066`](tasks/T-066.md) | Add free-text attendees and a location to meetings | todo | later | UC5, UC13, UC31, § 5, § 6 | — |
| [`T-065`](tasks/T-065.md) | Make one task when Line to task is used on the same line in two tabs | todo | later | UC2, UC14 | — |
| [`T-038`](tasks/T-038.md) | Make check faster on the CI runners | todo | later | § 12.8 | — |
| [`T-068`](tasks/T-068.md) | Run Valmu without a console window on Windows, with start at login in the tray menu | review | later | § 3.2, § 12.8 | — |
| [`T-064`](tasks/T-064.md) | Show the site and the waiting person in the cells of the tasks grid | done | should | UC24, § 6 | — |
| [`T-061`](tasks/T-061.md) | Make verify.sh resolve its log path and never print a stale check report | done | later | — | — |
| [`T-060`](tasks/T-060.md) | Document how a user loads and runs the released Docker image | done | should | § 3.2 | — |
| [`T-059`](tasks/T-059.md) | Make the tag rename-after-recolour test reach the case it names | done | should | UC24 | — |
| [`T-058`](tasks/T-058.md) | Show the project or area and the owner in the cells of the tasks grid | done | should | UC24, § 6 | — |
| [`T-041`](tasks/T-041.md) | Create tasks from the open action items of a note or meeting | done | should | UC31, § 6 | — |
| [`T-040`](tasks/T-040.md) | Show the Notes and Meetings chips of the tree's type filter | done | should | UC30 | — |
| [`T-063`](tasks/T-063.md) | Find why the search index rebuild took 32.2 s on the Windows runner | done | should | § 12.2, § 11 | — |
| [`T-062`](tasks/T-062.md) | Find why the 23 kB note took 1580 ms to toggle to raw on the Windows runner | done | should | § 12.5 | — |
| [`T-056`](tasks/T-056.md) | The HTTP crash test kills the server after a fixed wait, not after confirmed writes | done | should | § 12.4 | — |
| [`T-055`](tasks/T-055.md) | The storeUpload unit test waits a fixed 20 ms for the temporary file | done | should | § 12 | — |
| [`T-053`](tasks/T-053.md) | Edit a task in a centred dialog that steps through the list, instead of the side panel | done | later | § 6, UC25 | `Q-26`, `T-042` |
| [`T-051`](tasks/T-051.md) | Tidy three leftovers of the GUI overhaul | done | later | § 6, § 6.1, UC30 | — |
| [`T-050`](tasks/T-050.md) | Close two test gaps: the site visit link check and the changed fields of the tag dialog | done | should | UC6, UC24 | — |
| [`T-049`](tasks/T-049.md) | Find why the single-instance test saw the first log file grow | done | should | § 3 | — |
| [`T-018`](tasks/T-018.md) | Package and release: Windows and Linux packages, Docker image, release routine | done | must | § 3.2, § 12.6, § 12.7, § 12.8 | `T-003` |
| [`T-052`](tasks/T-052.md) | Run the Docker check on the development PC and take Linux screenshots only there | done | should | § 12.8 | — |
| [`T-046`](tasks/T-046.md) | Add icons to item types, tabs and row actions, and make the project header compact | done | must | § 6, § 6.2, UC30 | `T-043`, `T-044`, `T-045` |
| [`T-042`](tasks/T-042.md) | Publish the code as a fresh public repository | done | must | — | — |
| [`T-054`](tasks/T-054.md) | One clock reading per write: waiting_since never before created_at | done | must | § 6 | — |
| [`T-048`](tasks/T-048.md) | Mark only the last breadcrumb part as the current page | done | must | § 6, UC30 | — |
| [`T-047`](tasks/T-047.md) | Rebuild Settings as sections grouped by what a setting applies to | done | should | § 6, § 6.1, § 3.1 | `T-043`, `T-045` |
| [`T-045`](tasks/T-045.md) | Create items in centred dialogs from one New button | done | must | § 6, UC30, UC31, UC25 | `T-043` |
| [`T-044`](tasks/T-044.md) | Add the breadcrumb with back, put the project tab in the address, and keep the parent marked | done | must | § 6, UC30, UC31 | `T-043` |
| [`T-043`](tasks/T-043.md) | Rebuild the shell: top bar, short icon navigation, hidden unbuilt screens and empty states | done | must | § 6, § 6.2, § 6.3, UC30 | — |
| [`T-039`](tasks/T-039.md) | Restore from a backup on the first-start screen | done | should | § 12.4, § 3.1 | — |
| [`T-036`](tasks/T-036.md) | Check attachment files at start by size, and hash them in the background | done | should | § 12.3, § 11 | — |
| [`T-031`](tasks/T-031.md) | Add print layouts for notes, task lists, meeting notes and the project status page | done | should | UC29 | `T-017` |
| [`T-028`](tasks/T-028.md) | Add full-text search with Finnish matching | done | should | § 3.3, § 6, § 9 | `T-015` |
| [`T-027`](tasks/T-027.md) | Add the version history panel with diff and restore | done | should | UC23 | `T-015` |
| [`T-023`](tasks/T-023.md) | Add custom fields and links | done | should | UC33 | `T-010` |
| [`T-022`](tasks/T-022.md) | Add task dependencies, blockers and recurring tasks | done | should | § 7, UC11, § 5 | `T-011` |
| [`T-021`](tasks/T-021.md) | Build the Overview: Next 5, counters, the project table and attention signals | done | should | UC18, UC30, § 7 | `T-011` |
| [`T-020`](tasks/T-020.md) | Add standalone and linked notes and meetings, the type switch and turn into project | done | should | UC31, UC30 | `T-017` |
| [`T-037`](tasks/T-037.md) | Fix the small findings of the acceptance day | done | must | § 13, UC1, UC32 | — |
| [`T-035`](tasks/T-035.md) | Use the rank rewrite when creating and pinning projects, areas and folders | done | should | UC30, § 5 | — |
| [`T-034`](tasks/T-034.md) | Add the UI to move, reorder and delete projects, areas and folders | done | should | UC30, § 6 | — |
| [`T-033`](tasks/T-033.md) | Build the workspace client: first-start screen, switcher and Settings → Workspaces | done | must | § 3.1, UC19, § 6 | — |
| [`T-030`](tasks/T-030.md) | Add the calendar with month and week views | done | should | UC21 | `T-011` |
| [`T-029`](tasks/T-029.md) | Add backups, backup encryption, the Markdown export and the Backups & status screen | done | should | § 3, § 3.3, § 9, § 12.4 | `T-007` |
| [`T-026`](tasks/T-026.md) | Add the Trash screen with restore | done | should | UC28 | `T-011` |
| [`T-019`](tasks/T-019.md) | Add the tasks grid with saved views, bulk edit and tags | done | should | UC24, UC26, § 6 | `T-011` |
| [`T-017`](tasks/T-017.md) | Add meetings, meeting series and the agenda backlog | done | must | UC5, § 5, § 6 | `T-014`, `T-015` |
| [`T-016`](tasks/T-016.md) | Add attachments: pasted images, dropped files, references and the Files tab | done | must | § 3, § 3.2, § 5, UC2 | `T-015` |
| [`T-015`](tasks/T-015.md) | Build the editor and add notes, log entries and the journal | done | must | UC2, UC12, UC14, UC17, § 9 | `T-010` |
| [`T-014`](tasks/T-014.md) | Add people and organizations | done | must | UC13, § 5 | `T-006`, `T-007` |
| [`T-013`](tasks/T-013.md) | Add sites and locations, the site of a task, and grouping and filtering by site | done | must | UC6, UC32 | `T-011` |
| [`T-012`](tasks/T-012.md) | Add quick capture with tokens and pickers, multi-line paste and the command palette | done | must | UC1, UC32, § 6, § 6.2 | `T-011` |
| [`T-011`](tasks/T-011.md) | Add tasks with the editor side panel, one-click edits, subtasks and manual order | done | must | UC25, § 5, § 6 | `T-010` |
| [`T-010`](tasks/T-010.md) | Add projects, areas, the Inbox, folders and pins | done | must | UC30, UC11, § 5 | `T-006`, `T-007` |
| [`T-009`](tasks/T-009.md) | Build the app shell: sidebar, routing, themes, languages and the shortcut map | done | must | § 6, § 6.1, § 6.2, § 6.3 | — |
| [`T-003`](tasks/T-003.md) | Prove the packaged build runs on the work laptop | done | must | § 3.2, § 12.8 | — |
| [`T-008`](tasks/T-008.md) | Add local security, the single-instance lock, live refresh and logs | done | must | § 3, § 3.3 | — |
| [`T-007`](tasks/T-007.md) | Build the instance database, user-defined workspaces and the switcher | done | must | § 3.1, UC19 | `T-004` |
| [`T-006`](tasks/T-006.md) | Build the entity base: common columns, audit log, optimistic locking and soft delete | done | must | § 5, § 3.3, UC23, UC28 | `T-004` |
| [`T-005`](tasks/T-005.md) | Write a lint for task files and generate the task index | done | later | — | — |
| [`T-004`](tasks/T-004.md) | Build the migration runner with update safeguards | done | must | § 12.1, § 12.2, § 12.3, § 3.1 | `T-002` |
| [`T-002`](tasks/T-002.md) | Create the code layout and toolchain, with the agent-run loop | done | must | § 9, § 12.5, § 12.8 | — |
| [`T-001`](tasks/T-001.md) | Choose the app's name and rename everything | done | must | § 15 | — |
<!-- tasklint:index:end -->

`T-006`–`T-037` are the MVP of spec § 13 (v0.1), one task per feature group; `T-043`–`T-046` are the GUI overhaul of `D-074` and `T-047` the Settings overhaul of `D-076`, also in the MVP. `T-038` is CI speed and `T-039` follows `T-029`. `T-032` is the scripted acceptance day.
