# Open questions

> **Purpose:** what is not decided, and what the work does meanwhile.
> **Audience:** the owner answers; agents raise and read.
> **Update when:** a question is raised or answered ([FORMATS.md](FORMATS.md) § 2).

## Open

### Q-27 — How is `T-062` C2 judged, when the toggle to the formatted view stays over 1500 ms at the slowdown that reproduced the failure?

- **Asked:** 2026-12-21, by agent, for `T-062`
- **Why it matters:** at 10× Chromium CPU throttling, which reproduced the 1580 ms toggle of `ci` run 50675558164, the change of `T-062` brings the toggle to raw to 930–1198 ms but the toggle to formatted only to 1729–1845 ms. About 460–530 ms of that is Playwright's trace snapshots, which the test measures too (`T-062` L3, L5). The limit of the test is 1500 ms in both directions; the failure on CI was the toggle to raw.
- **Options:** A, C2 is met with the code as it stands; the limit stays at 1500 ms and the next `ci` run is the check / B, more work in a new task (cache `toEditorContent` for the last texts, or measure the toggle inside the page without the trace) / C, a higher limit for the toggle to formatted only
- **Default until answered:** A; the code and the 1500 ms limit stay as merged, and C2 stays open

## Answered

| ID | Question | Answer | Decision | Date |
|---|---|---|---|---|
| Q-01 | What is the app called? | Valmu | `D-016` | 2026-11-12 |
| Q-02 | Is the kanban mode of the Tasks screen part of the MVP? | No. Kanban comes in a later version | `D-031` | 2026-11-13 |
| Q-03 | Which remote repository and CI service does the project use? | GitHub with GitHub Actions | `D-038` | 2026-11-13 |
| Q-06 | Are "call orders" on the People screen part of the MVP? | No | `D-039` | 2026-11-13 |
| Q-04 | Are CI actions and the Docker base image pinned by digest? | No, by version tag | `D-049` | 2026-11-13 |
| Q-05 | Does the app open the browser when it starts at login? | No, only the tray icon | `D-049` | 2026-11-13 |
| Q-07 | Does a line of the journal also become a log entry of a project? | Not in the MVP | `D-049` | 2026-11-13 |
| Q-08 | Which task builds pinning reference notes to an area? | None; not in the MVP | `D-049` | 2026-11-13 |
| Q-09 | Does the task list block a second status click while the first write is in flight? | No change | `D-049` | 2026-11-13 |
| Q-10 | Does a new meeting record the unticked topics of the previous meeting as carried? | No; only `c` records a carry | `D-049` | 2026-11-13 |
| Q-11 | Does `Enter` in the task list leave the key to a focused button? | No change | `D-049` | 2026-11-13 |
| Q-12 | In which version does the app get a layout for phone width? | Not in the MVP; with the PWA of v0.2 | `D-049` | 2026-11-13 |
| Q-13 | Is a collapsed History section inside the item page enough for "History (panel on every item)"? | Yes | `D-060` | 2026-11-14 |
| Q-14 | Do journal pages get the History panel? | No | `D-060` | 2026-11-14 |
| Q-15 | Does the Trash screen offer "view history" (UC28)? | No | `D-060` | 2026-11-14 |
| Q-16 | Are link labels and URLs searchable? | No | `D-060` | 2026-11-14 |
| Q-17 | Are custom field values and links in the Markdown and CSV export? | No | `D-060` | 2026-11-14 |
| Q-18 | Does the grid sort by a custom field column? | No | `D-060` | 2026-11-14 |
| Q-19 | Does a saved view warn when its filter names a deleted custom field? | No | `D-060` | 2026-11-14 |
| Q-20 | Do tasks get a due time, so that a recurring template's time of day reaches its occurrences? | No; the time stays on the template | `D-063` | 2026-11-14 |
| Q-21 | May the verification of an update hash only the attachment files changed since the last full check? | No; it hashes every file | `D-063` | 2026-11-14 |
| Q-22 | Does the print hint tell the user to turn off Chrome's own headers and footers? | No | `D-066` | 2026-11-14 |
| Q-23 | Do journal pages and the meeting series page get a print layout? | No | `D-066` | 2026-11-14 |
| Q-24 | May the Notes and Meetings chips of the tree's type filter change the shell screenshot? | Yes, in the follow-up task `T-040` | `D-066` | 2026-11-14 |
| Q-25 | Which task builds "Create tasks from open action items" on the note and meeting pages? | The new task `T-041` | `D-066` | 2026-11-14 |
| Q-26 | Where is the task editor panel on a wide window, and how wide is it? | Option E of `T-053`: no panel; a centred edit dialog that steps through the list | `D-093` | 2026-12-20 |
| — | The ten questions of the specification draft, and two follow-ups | See the decisions | `D-001`–`D-010` | 2026-11-12 |
