# Valmu

A personal work-management app for projects, tasks, notes, meetings and billable hours. It replaces
Joplin and Obsidian.

Valmu is a personal project, made in spare time on the owner's own machines. It runs as a local install on
Windows and Linux, and as a Docker container.

**State:** the MVP of spec § 13 is built; what is open is in [docs/STATUS.md](docs/STATUS.md).

**Download:** the packages of the test build 0.0.0 for Windows, Linux and Docker are on the
[Releases page](https://github.com/aharjajarvi/valmu/releases).

The repository was first published on 2026-12-19 and published again on 2026-12-20 as one commit. The
commit hashes and CI run numbers that the docs cite from before that are not in this repository: the work
up to 2026-12-16 is kept in a private archive.

## Screenshots

The screenshots show a made-up demo workspace of a small engineering consultancy. Every name in it is
invented. `npm run screenshots` takes them again from the current code ([`scripts/screenshots.ts`](scripts/screenshots.ts)).

**Overview:** counters, the next five tasks with the reason for each, what waits on others, and the projects that need attention.

![The Overview screen](docs/images/overview.png)

**Project:** the header with status, progress and status line, and the tasks with their subtasks.

![A project page with its tasks](docs/images/project.png)

**Tasks:** every task in one grid with filters, grouping and saved views.

![The tasks grid with a saved view](docs/images/tasks-grid.png)

**Task editor:** a task opens in a dialog over the list.

![The task editor dialog](docs/images/task-editor.png)

**Note:** one Markdown editor for notes, with tables and links to projects, tasks, people and organizations.

![A note with links](docs/images/note.png)

**Meeting:** the agenda from the backlog of a meeting series, the notes with action items, and decisions.

![A meeting with its agenda and action items](docs/images/meeting.png)

**Calendar:** the tasks of a week by due date, with ISO week numbers.

![The calendar week view](docs/images/calendar-week.png)

## What it does

What the app does is specified in [docs/SPEC.md](docs/SPEC.md); this is a summary of what is built.

| Area | What it does | Spec |
|---|---|---|
| Projects, areas, Inbox | Every task belongs to a project, an area or the Inbox, chosen from a picker, so no task is lost. Folders, pins and attention signals in the sidebar | [§ 2](docs/SPEC.md#2-principles), [UC30](docs/SPEC.md#uc30--folders-item-types-and-what-needs-attention) |
| Tasks | Status, priority, due and start dates, owner, "waiting on" a person or organization, subtasks, manual order, tags, dependencies, recurring tasks | [§ 5](docs/SPEC.md#5-domain-model), [UC24](docs/SPEC.md#uc24--tags), [UC25](docs/SPEC.md#uc25--subtasks-and-manual-ordering) |
| Quick capture | One line in the top bar with short tokens (`#project %tag !1 @owner >waiting on`, a date at the end); several pasted lines give one task each. Command palette with `Ctrl+K` | [UC1](docs/SPEC.md#uc1--quick-capture-on-the-factory-floor), [§ 6](docs/SPEC.md#6-screens) |
| Tasks grid | Sort, filter, group, inline and bulk edit, saved views | [UC26](docs/SPEC.md#uc26--saved-views) |
| Overview | Counters, Next 5 with the reason for each, waiting on others, the project table; the rules are deterministic | [UC18](docs/SPEC.md#uc18--what-next-and-weekly-review), [§ 7](docs/SPEC.md#7-rules-engine-deterministic) |
| Notes and journal | Notes, log entries, reference notes and a daily journal in one editor with a formatted view and a raw Markdown view, and links with `[[` and `@` | [UC2](docs/SPEC.md#uc2--project-commissioning-log), [UC14](docs/SPEC.md#uc14--daily-diary), [UC31](docs/SPEC.md#uc31--notes-and-meetings-standalone-linked-converted) |
| Meetings | Meeting series with an agenda backlog (discussed or carried over), notes and decisions | [UC5](docs/SPEC.md#uc5--recurring-status-meeting-with-the-manager) |
| Calendar | Month and week views of due dates, with ISO week numbers | [UC21](docs/SPEC.md#uc21--calendar-for-deadlines-and-tasks) |
| People and organizations | Contacts, and the tasks each one owns or that wait on them | [UC13](docs/SPEC.md#uc13--contacts-and-call-order) |
| Sites, custom fields | Sites and locations per task; custom fields and links on items | [UC32](docs/SPEC.md#uc32--one-project-across-several-sites), [UC33](docs/SPEC.md#uc33--custom-fields-and-links) |
| Attachments | Pasted and dropped files, or references to files in a synced folder | [§ 3](docs/SPEC.md#3-users-and-deployment) |
| Search | Full-text search over everything, with Finnish word stems | [§ 3.3](docs/SPEC.md#33-data-and-runtime-rules) |
| History and trash | Version history with a diff and restore, undo and redo, and a trash with restore | [UC23](docs/SPEC.md#uc23--version-history-and-diff), [UC28](docs/SPEC.md#uc28--trash) |
| Backups | Encrypted nightly backups with restore, and an export to Markdown and CSV | [§ 3](docs/SPEC.md#3-users-and-deployment) |
| Print | Print and PDF of notes, task lists, meeting notes and project status | [UC29](docs/SPEC.md#uc29--printing-and-pdf) |
| Workspaces | Several workspaces, one database file each, with their own accent colour and feature switches | [§ 3.1](docs/SPEC.md#31-workspaces-contexts) |
| Appearance | Finnish and English, light and dark theme, keyboard shortcuts that can be rebound | [§ 6.1](docs/SPEC.md#61-keyboard-shortcuts), [§ 6.2](docs/SPEC.md#62-appearance-and-language) |

Not built yet, among others: the asset hierarchy, deadline reminders and the daily summary, and tasks from the
action items of a note or meeting (the open tasks in [docs/TASKS.md](docs/TASKS.md)); the app's own login, the
time journal, the importers and the MCP server come with v0.2 ([spec § 13](docs/SPEC.md#13-roadmap)).

## Install

Each package contains its own Node.js runtime and every dependency: installing means unpacking a folder, with
no installer, no administrator rights and no network access ([spec § 3.2](docs/SPEC.md#32-server-platforms)).
The server listens on `127.0.0.1` only. The live data must be on a local disk, never in a synced or network
folder ([spec § 3.2](docs/SPEC.md#32-server-platforms)). The package contents and options are in
[docs/ENVIRONMENT.md § Package](docs/ENVIRONMENT.md#package).

Each release has these files ([`release.yml`](.github/workflows/release.yml)):

| File | What it is |
|---|---|
| `valmu-<version>-win-x64.zip` | The Windows package |
| `valmu-<version>-linux-x64.tar.gz` | The Linux package |
| `valmu-<version>-docker-image.tar.gz` | The Docker image, as `docker save` wrote it |
| `SHA256SUMS-windows`, `SHA256SUMS-linux` | The SHA-256 of each file |

### Windows 10 or 11

1. Unpack `valmu-<version>-win-x64.zip` into a folder of its own.
2. Double-click `start.cmd`. Valmu starts, opens in the browser at `http://127.0.0.1:4870/` and shows an icon in
   the notification area. Starting it again opens the running Valmu. Stop it with the tray icon's "Quit Valmu".
3. To start it at login, run `start.cmd --autostart on` once in that folder (`--autostart off` removes it).

The data is in `%LOCALAPPDATA%\Valmu`. Source: the `README.txt` of the package
([`scripts/package.ts`](scripts/package.ts)) and the Windows launcher table of
[ENVIRONMENT.md § Package](docs/ENVIRONMENT.md#package).

### Linux

Run it in a terminal: unpack the tarball and run `./start.sh` in its folder; Valmu listens on
`http://127.0.0.1:4870/`. Or install it as a systemd user service, as the user who runs Valmu (no root needed):

```
mkdir -p ~/.local/opt/valmu/app
tar -xzf valmu-<version>-linux-x64.tar.gz -C ~/.local/opt/valmu/app
ln -sfn ~/.local/opt/valmu/app/valmu-<version>-linux-x64 ~/.local/opt/valmu/current
mkdir -p ~/.config/systemd/user
cp ~/.local/opt/valmu/current/valmu.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now valmu.service
```

The data is in `~/.local/share/valmu`. The service file also says how to update and roll back. Source:
[`packaging/linux/valmu.service`](packaging/linux/valmu.service).

### Docker

The image runs the Linux package as a non-root user, with its data in the volume `/data`
([`Dockerfile`](Dockerfile)). Until the app has its own login (v0.2), the server binds to `127.0.0.1` inside
the container, so it is reachable only with `--network host`, which needs a Linux host
([`D-023`](docs/DECISIONS.md#d-023--server-defaults-that-protect-data-and-the-network)).

```
docker load -i valmu-<version>-docker-image.tar.gz
docker run -d --name valmu --network host -v valmu-data:/data valmu:<version>
```

Valmu then listens on `http://127.0.0.1:4870/`; `-e VALMU_PORT=<port>` chooses another port. A backup
passphrase is read from the file `/run/secrets/valmu_backup_passphrase` when it exists (a Docker secret,
[ENVIRONMENT.md § Server environment variables](docs/ENVIRONMENT.md#server-environment-variables)). The run
command is the one the packaged-build test uses ([`scripts/package-test.ts`](scripts/package-test.ts)). Deploy an
exact version tag, never `latest` ([spec § 12.7](docs/SPEC.md#127-delivery-and-rollback)).

### First start

The first start asks for the name of the first workspace; more are added in Settings
([spec § 3.1](docs/SPEC.md#31-workspaces-contexts)). The backup encryption and the backup folder are set up in
the section "Backups" of Settings ([spec § 6](docs/SPEC.md#6-screens)).

### From the sources

Needs Node.js 22.12 or later and npm ([ENVIRONMENT.md § Install](docs/ENVIRONMENT.md#install)):

```
npm ci
npm run dev
```

`npm run dev` starts the app on a temporary data directory with generated test data
([ENVIRONMENT.md § Develop](docs/ENVIRONMENT.md#develop)). A build from the sources refuses to start on the real
data directory, so it is for development; use a package for your own data. `npm run package` builds the packages
([ENVIRONMENT.md § Package](docs/ENVIRONMENT.md#package)).

## Documents

| Read this | For |
|---|---|
| [docs/STATUS.md](docs/STATUS.md) | Where the project stands and what is next |
| [docs/SPEC.md](docs/SPEC.md) | What the app does and how it is built |
| [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) | How to install, run, test and package it |
| [docs/TASKS.md](docs/TASKS.md) | The task list |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Why things are the way they are |
| [AGENTS.md](AGENTS.md) | Rules for AI agents working here |

The UI mockup is on a private design canvas; the link and what it settles are in the spec, § 6.3.

## Licence

Copyright 2026 aharjajarvi. Licensed under the Apache License, Version 2.0: see [LICENSE](LICENSE).
Third-party components keep their own licences; each package lists them in `THIRD-PARTY-NOTICES.md`.
