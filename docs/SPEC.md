# Valmu — specification (draft 2)

Working title. A personal work-management app for projects, tasks, notes and meetings. It replaces the Joplin + Obsidian setup.
Status: draft, 2026-11-11. Owner: aharjajarvi.

---

## 1. Why

What went wrong with the previous tools (Joplin → Obsidian vault with Tasks/Bases):

| Problem | Root cause | Requirement |
|---|---|---|
| A task ends up in a "black hole" if its project link is mistyped (`[[…`) | Relations are stored as typed text | Relations are **foreign keys chosen from a picker**. An orphan task is impossible. |
| Workflow feels fragile and hacked together | Plugins layer structure on top of Markdown files | Structured data lives in a **database**. Free text stays Markdown. |
| The AI inbox needs careful tagging or asks many questions | The AI has to guess the structure from free text | Capture is **deterministic first** (pickers, short tokens). AI is optional and **always shows a proposal before saving**. |
| Status lists kept by hand drift apart (a project list, a to-do list, a status page) | No single source of truth | Every overview is **generated** from the data. |
| Later needs: Gantt, blockers, spreadsheets, attachments | Out of reach for plain files | A data model designed for them from the start. |

## 2. Principles

1. **Capture in ≤ 5 seconds.** A single input line, available everywhere (`Ctrl+K`).
2. **No orphans.** Every task belongs to a project, an area, or the built-in `Inbox` container. The Overview shows the Inbox count.
3. **Pickers over typing** for relations (project, person, site, asset). Free text for content.
4. **Deterministic first, AI second.** Rules and parsing work without AI. AI suggestions are queued as proposals and accepted or rejected in the UI.
5. **Local-first, host-ready.** Runs on `localhost` on the work laptop. The same code runs in Docker behind a sign-in proxy for the personal instance (section 3).
6. **Multi-user in the model from day 1**, even with a single user: users, roles and memberships exist in the instance database (3.1), and every row records `created_by` and `updated_by`.
7. **Portable data.** Nightly export to Markdown and JSON. Nothing is locked in.
8. **Finnish and English UI, English code.** Both languages are complete and required; every UI string sits behind an i18n key (6.2). Content is written in whatever language the user types and is never translated.
9. **Keyboard-first** on desktop. Mobile-friendly layouts for the site-visit and capture screens (usable on a phone only once hosted, see section 3).
10. **Never hard-delete by accident.** Normal deletion is a soft delete with an audit log, which also provides undo. Permanent removal exists only as a separate, deliberate purge action (3.3).

## 3. Users and deployment

| Instance | Mode | Auth | DB | Clients |
|---|---|---|---|---|
| **Work** (employer's laptop) | Local, `localhost:PORT`, started at login, Windows (3.2) | Single local user, auto-login | SQLite (WAL) | Desktop browser on the same machine |
| **Personal** (own server) | Linux Docker behind Traefik, HTTPS | Two sign-ins: Authelia at the proxy, then the app's own login (see below) | SQLite (WAL) on a local volume | Desktop + Android (installable PWA) |

- **SQLite in both phases.** A handful of users with optimistic locking doesn't need Postgres, and one file per workspace (3.1) stays simple to back up and move. Postgres is a later option only if concurrent use outgrows it. Note that Drizzle needs separate table definitions per dialect, so it would be a real migration.
- **Two separate installs, no link between them.** The work instance holds only the work workspace. The personal instance holds the sole-proprietorship and private workspaces. They share no data, no sign-in and no switcher entry; customer and private data never sits on the employer's laptop, and employer data never sits on the personal server. Workspaces and the switcher (3.1) work within one instance.
- **Sign-in on the personal instance: two separate sign-ins.** Traefik terminates HTTPS and Authelia authenticates every browser request (forward-auth). That is configured on the server, and the app knows nothing about it. Behind it the app has its own login, a user name and password per `User`. The app does not read identity headers from the proxy (`D-018`).
  - `VALMU_AUTH=password` switches the login on. The app refuses to start when it is bound to anything other than loopback without it. The local work install runs with `VALMU_AUTH=none` (single local user).
  - Passwords are stored as salted scrypt hashes (Node's built-in implementation, no extra dependency) in the instance database. A session is a server-side record behind an `HttpOnly`, `Secure`, `SameSite=Lax` cookie, valid 30 days, listed and revocable in Settings. Failed attempts are rate-limited and logged.
  - First start: no account exists, so the app writes a one-time setup code to the container log, and the first account is created with it. There is no default password.
  - A forgotten password is reset with a command run inside the container. There is no email flow.
  - MCP clients cannot pass Authelia's interactive sign-in, so the MCP endpoint is excluded from forward-auth in Traefik and is protected by the app's own access tokens (8.1).
  - Single sign-on (identity headers from the proxy, or OIDC) is a later option (section 13).
- **Phone gap on the work instance:** it is reachable only on the laptop, and that is accepted. On the factory floor, notes go into Joplin on the phone and are pasted into the app later. To make that quick, pasting several lines into the capture line offers "one task per line", each line parsed for tokens. UC1 and UC6 work on a phone on the personal instance, which is reachable through the proxy.
- **Local security:** the server binds to `127.0.0.1` only, rejects requests whose `Host` or `Origin` is not the app's own, and requires a per-install token. This stops other web pages in the browser from calling the API.
- **The live database never sits in a folder OneDrive syncs**, or any other synced or network folder, because that can corrupt an open SQLite file. It lives in the platform data directory (3.2).
- **Backups:** nightly `VACUUM INTO` copy plus a Markdown/JSON export to a configurable OneDrive folder. Keep the last 30 copies. Copied attachments are backed up to the same target incrementally (by `sha256`); referenced files are not, since they already live in OneDrive.
  - The backup target is a setting per workspace. On the work instance it is a OneDrive folder. On the personal Docker instance it is a **local folder defined in the Docker configuration** (a bind mount, default `/backup`), which the host's own backup routine can then copy elsewhere.
  - **Manual backup and download:** Backups & status has "Back up now" and a **download** button on every backup, so a copy can be taken through the browser without access to the server's file system. A download is the same encrypted file as on disk (3.3), served only to the workspace owner, and logged.
- **Attachments:** a configurable folder (default `files` inside the workspace's data directory). Each file can optionally be a *reference* to an existing OneDrive path, in which case it isn't copied.
- **Multi-user later:**
  - roles `owner` / `editor` / `viewer` per workspace
  - task `owner` refers to a Person; a Person can optionally be linked to a User
  - no real-time collaboration is needed; optimistic locking (`version` column) is enough

### 3.1 Workspaces (contexts)

Contexts are **workspaces, and workspaces are user-defined**. Nothing about them is hard-coded: no fixed names, kinds or count. The first start asks for the name of the first workspace; more are added, renamed, reordered and archived in Settings. A typical setup is `Työ` (employer), `Toiminimi` (own business) and `Henkilökohtainen`, but that is only an example.

Each workspace has these settings, all editable:

| Setting | Purpose |
|---|---|
| Name, accent colour, sort order | Shown in the switcher and header |
| Capture prefix (e.g. `tn:`) | Sends a single capture to this workspace without switching |
| Enabled features | See "Features per workspace" below |
| Data, attachment, backup and export paths | Default to the platform data directory (3.2) |
| Include in combined "Today" view | On/off |
| Priority-1 limit, attention thresholds, default hourly rate and km rate, sites and locations, custom fields | Per workspace |
| Time zone, currency, VAT % | Defaults `Europe/Helsinki`, `EUR`, 25,5 % (3.3) |
| Backup encryption | On/off, default on (3.3) |

The settings are stored **inside the workspace's own database**, so a workspace file carries its configuration when moved to another machine. 

The instance has its own small **instance database** (`<data dir>/instance.db`) holding only what is not workspace content:
- the registry of workspace files to open
- `User` (in local mode exactly one, created at first start), sessions, and `Membership` (user, workspace, role `owner | editor | viewer`)
- per-machine settings: file roots, key bindings, the running timer
- access tokens (8.1), since a request is authenticated before it is routed to a workspace

Rows inside a workspace have no `workspace_id` column, because the file is the workspace. `created_by`, `updated_by` and `Person.user_id` hold user IDs from the instance database; they are checked by the invariants (12.3) since SQLite can't enforce a foreign key across files. A request is authorised against `Membership` first and only then routed to that workspace's file. When a workspace is moved to another instance, unknown user IDs are mapped to local users at registration. The instance database gets the same backup, update safeguards and tests as workspace databases.

- **Switcher** in the top bar and in the command palette (`Ctrl+K` → "vaihda: <name>", or `Alt+Shift+1…9` in sort order; the binding is configurable, and `Ctrl+1…9` is not used because browsers reserve it for their own tabs). The active workspace has its own accent colour and name in the header, so it is always clear where a capture will land.
- **Everything is scoped to the active workspace:** projects, tasks, people, sites, search, saved views, rules and limits. Nothing links across workspaces.
- **One database file per workspace** (`<data dir>/<workspace id>/data.db`, see 3.2), each with its own attachment folder, backup target and export folder. Reasons:
  - employer data is backed up only to the employer's OneDrive; customer and private data never goes there
  - a workspace can be moved or handed over on its own (e.g. from one instance to another)
  - leaving a context means taking or deleting one folder
- **Combined "Today" view** (read-only, optional): overdue and due-today tasks from the workspaces that opted in, each row tagged with its workspace colour. It is the only place workspaces meet. Opening a row switches workspace.
- Capture always goes to the active workspace. A workspace's capture prefix at the start of the line overrides it for a single capture without switching.

**Features per workspace.** Every optional feature can be switched on or off per workspace in Settings, at any time.

| Always on (core) | Optional, toggled per workspace |
|---|---|
| Projects, areas, Inbox, tasks, quick capture, notes and logs, journal, people and organizations, tags, subtasks, saved views, calendar, project templates, search, version history, trash, audit log, backup and export | Meetings and agenda backlog · Issue lists · Sites and site visits · Assets · Schedule / Gantt · Budgets, costs and orders · Investment plan · Ideas backlog · Time journal and billing · Recurring tasks · Task dependencies · Custom fields and links · Sheet blocks · Weekly review and limits · Reminders and daily summary · Calendar feed (ICS) · MCP / AI access (off by default) |

- A disabled feature disappears completely from that workspace: navigation, project tabs, Overview widgets, capture tokens (e.g. `+site`), grid columns and filters, command-palette actions and MCP tools. Its API routes answer "feature disabled".
- **Disabling never deletes data.** Existing rows stay in the database and come back when the feature is re-enabled. Switching off a feature that has data shows the row count and asks for confirmation.
- Every workspace database has the **same full schema** regardless of what is enabled, so there is one migration path and one set of invariants (section 12).
- New workspaces start from a preset (`Minimal`, `Everything`, or copy from an existing workspace). The preset only pre-ticks the boxes.
- Example: time journal and billing on only in the sole-proprietorship workspace; investment plan, Gantt, assets and a "Tavi card" custom field only in the work workspace; a private workspace with core features alone.

### 3.2 Server platforms

The server runs on three supported targets from the same codebase. The client is always a browser.

| Target | How it runs | Data directory (default) | Start | Notifications |
|---|---|---|---|---|
| **Windows** (10/11) | Packaged Node runtime + tray launcher | `%LOCALAPPDATA%\Valmu` | By hand, or at login when the tray menu's "Start at login" is on | Windows toast |
| **Linux desktop** | Same package; optional tray icon | `$XDG_DATA_HOME/valmu` (default `~/.local/share/valmu`) | systemd user service | Desktop notifications (libnotify) |
| **Linux Docker** | Official image, non-root user | `/data` volume | Container restart policy | In-app only |

- **On Windows, Valmu runs without a window** (`D-103`). `start.cmd` closes its console window when Valmu runs, and keeps it open with the error when the start fails. The tray menu opens Valmu, shows a console with the log, turns start at login on and off, and quits. Every function of the launcher that a user needs is in that menu; no command has to be typed.
- The data directory can be overridden with `VALMU_DATA_DIR`; port and bind address with `VALMU_PORT` / `VALMU_BIND`. Docker binds to `0.0.0.0` inside the container; publishing the port beyond loopback requires `VALMU_AUTH=password` (section 3).
- **Storage rule on every platform:** the live databases sit on a local disk. Not in a synced folder (OneDrive, Dropbox, Nextcloud), not on a network share (SMB/NFS), and in Docker on a local volume, because SQLite's locking is unreliable on those.
- **Workspace files are portable** between the three targets: copy the workspace folder, register it, and it opens. Nothing in the database depends on the operating system.
- **Paths:** all file paths are built with the platform's path functions and stored relative to a workspace root. Attachments stored by reference keep a named root (e.g. `onedrive`) plus a relative path; the root's actual location is set per machine, so references survive a move from `C:\Users\…\OneDrive` to `/mnt/onedrive`.
- File names are treated as case-sensitive and written with a safe character set, so a workspace created on Linux also works on Windows.
- Native dependencies (`better-sqlite3`) ship prebuilt for Windows x64 and Linux x64/arm64.
- **No prerequisites.** The Windows and Linux packages contain their own runtime and every dependency. Installing means unpacking a folder: no installer, no administrator rights, no separately installed Node.js, and no network access during install or at run time. The Docker image is equally self-contained. A release that needs anything pre-installed on the machine is a failed release (12.6).

### 3.3 Data and runtime rules

**Dates and time zones**
- Timestamps (`created_at`, `done_at`, audit log, timer start) are stored in UTC.
- Due dates, start dates, schedule dates and time-entry dates are **plain calendar dates** (`YYYY-MM-DD`) with no time zone. They never shift.
- Times of day (reminders, recurrence such as "first working day 10:00", "due today") are interpreted in the **workspace's time zone setting**, never the server's. A Docker container running in UTC behaves the same as the laptop.
- ISO week numbers and Finnish public holidays are computed in the workspace time zone.

**Money and hours**
- Amounts are stored as **integer cents**, durations as **integer minutes**. No floating point.
- One currency per workspace. Rates and amounts are stored **excluding VAT**; the VAT percentage is recorded on each invoice batch (default from the workspace setting), and totals are shown both excluding and including VAT.
- Row amount = minutes × rate / 60, rounded half up to the cent per row. A batch total is the sum of its rounded rows, so the specification always adds up.
- Input accepts decimal comma and point and common duration forms (`2,5h`, `2.5h`, `2h30`, `2:30`). Display uses Finnish formats.

**Permanent removal (purge)**
- Available to the workspace owner, only for items already in the trash, behind a typed confirmation.
- Removes the row, its content in the audit log, its search-index entries, and its copied attachment files. A tombstone remains in the audit log (who, when, entity type; no content).
- A Person referenced by other rows is **anonymised** instead (name replaced, contact details cleared), so history stays intact.
- Backups and pre-update snapshots still contain purged data until they age out (30 copies / 10 snapshots). The purge dialog says so and offers "also delete older backups now".

**Encryption**
- Live databases and attachments are not encrypted by the app. **Full-disk encryption (BitLocker, LUKS) is a stated requirement** for any machine holding them; the first-run screen says so.
- **Backups are encrypted** (AES-256-GCM, key derived from a passphrase) whenever they leave the data directory, which a OneDrive backup target always does. The key is kept in the OS keystore (Windows Credential Manager, libsecret; a secret in Docker), and the recovery passphrase is shown once to be stored in a password manager. Restore asks for it when the keystore has no key.
- **Backup passphrase and key** (`D-104`). The app generates the passphrase, or the user sets their own with at least 12 characters, 6 of them different. The user can check it against the newest backup, change it with the current one, and reset it without the old one after a warning. After a change or reset, new backups are made at once; older backups keep their old passphrase, and the install keeps its old keys to restore them. The user chooses where the key is kept: the system's store (default), a file that only the user can read ("Remember on this computer", Linux), or memory only ("Ask after every start"). When the Linux keyring cannot be used, the app says why and tries again later. Only a user who owns every workspace of the install can use these actions.
- The Markdown/JSON export is plain text by design. It is a per-workspace switch, with a warning when its target is a synced folder.

**Search in Finnish**
- Two indexes behind the search interface:
  - a **trigram** index, so any substring of three or more characters matches. This covers most inflections (`kompressori` finds `kompressorin`), compounds (`mittaus` finds `energianmittaus`) and part numbers (`SD25` finds `SD2500`)
  - a **Finnish Snowball stemmer** applied when indexing and when querying, for forms where the stem changes (`tehdas` / `tehtaan`)
- Ranking: exact word, then stem match, then substring. One- and two-character queries fall back to prefix matching on titles.

**One server, many tabs**
- **Single instance:** the server holds an exclusive lock on the data directory. A second start does not open the databases; it opens the browser at the running instance and exits. The MCP server always goes through the API, never the files.
- **Live refresh:** the server pushes change events (server-sent events) and every open tab refreshes the affected lists. An edit based on an outdated row is rejected by optimistic locking and the tab shows "muuttunut toisaalla" with the current content and the user's unsaved text side by side.

**Offline on the phone (hosted mode)**
- The installed PWA caches the app shell and the last-loaded site-visit checklist.
- Without a connection it still accepts **quick captures and checklist ticks**, stored in an on-device queue with client-generated IDs, and sends them when the connection returns (resending is harmless). A badge shows the number of unsent items.
- Everything else needs a connection. A queued tick on a task that changed meanwhile goes through the normal conflict handling.

## 4. Use cases

The examples are invented: they are about a fictional juice bottler (`D-090`).

### UC1 — Quick capture on the factory floor
> "Koivujärvi: täyttökoneen 2 korkitus pätkii, kysy Tompalta"; "Ylimetsä: kylmävaraston ovi ei sulkeudu kunnolla, tarkista tiiviste"
- One line, saved instantly. Tokens: `#proj` (autocomplete picker; matches the project's capture code or name, UC32), `+Koivujärvi` or `+kj` (site by name or capture code), `!1` (priority), `%kiire` (tag, from a picker), `@Tomppa` (owner), `>Tomppa` (waiting on Tomppa; the owner stays me), Finnish dates (`pe`, `ens viikolla`, `vko 9`, `15.11.`).
- The default project is the page currently open. Otherwise the task goes to `Inbox`.
- The parsed result shows as chips **before** Enter, so there are no surprises.

### UC2 — Project commissioning log
- **Log entries:** dated Markdown blocks per project, shown newest first, with code blocks and pasted screenshots.
- Any line in a log can be turned into a task with one click, keeping a back-link to the entry.
- Optional fields per entry: `site`, and hours as a linked time entry (UC20).

### UC3 — Supplier question list
> Questions for Covec on the bottling line, sent to Enzo Fiore, cc Livia Conti: Q1 `Täyttöventtiilien puhdistusväli` - resolved; Q2 `Korkittimen vaihtoaika eri korkkikokojen välillä` - sent 2026-11-24; Q3 `Linjan nopeus pastöroinnin jälkeen` - waiting; Q4 `Etikettikoneen tahdistus täyttimeen` - blocking; Q5 `Varaosalista ensimmäiselle vuodelle` - not sent; Q6 `Käyttäjäkoulutuksen sisältö` - open.
- **Issue list** entity: a numbered list inside a project or an area, with ID prefix, text, context, status, sent date, answer and resolution date.
- Bulk action: select Q3–Q5 → "mark sent today" → creates or closes the related task.
- **External repo option:** the project links to the Covec git repo. Import is read-only, so the repo remains the source of truth. The app shows a summary count (e.g. "3 not sent, 1 blocking").

### UC4 — Inspection punch list
> Hygiene audit punch list: H1 `Lattiakaivon rikkoutunut ritilä` - remark: "korjattava ennen seuraavaa auditointia", our response: "ritilä tilattu, väliaikainen peitto paikallaan"; H2 `Pesuaineiden merkinnät puutteelliset` - our response: "uudet tarrat tulostettu, kiinnitys Tompalla"; H3 `Käsienpesupisteen saippua tyhjä` - our response: "lisätty tarkastuslistaan".
- The same **issue list** entity as UC3: external ID, finding, response, owner (Person), status, deadline (the next inspection).
- Print to PDF for the inspector (UC29). Excel export is low priority.

### UC5 — Recurring status meeting with the manager
> `Timo viikkokatsaus`: *Puhuttu* Covec-linjan toimitusaikataulu, hygienia-auditoinnin korjaukset, Ylimetsän kylmävarasto; *Ei puhuttu* joulumehun reseptiuudistus, Vannuksen tuotevaihdot, maistelupaneelin uudistus.
- **Meeting series** with an **agenda backlog**:
  - topics are queued between meetings (from anywhere: "add to next Timo meeting")
  - during the meeting each topic is ticked *discussed* or *carried over*
  - carried-over topics move to the next occurrence automatically
  - each meeting keeps its own record of what was discussed and what was carried, so the *Puhuttu / Ei puhuttu* history per date is preserved
- A meeting has an optional **location**, one line of free text (e.g. `Teams`). A series can have a default location, which each new meeting of the series starts with. It is not a site or location of UC32 (`D-101`).
- Topic lines link to projects. Decisions and action items create tasks.
- Other series: `Tuotantopalaveri`, `Laatuseuranta`.

### UC6 — Site visits
> Visit to Vannus: bring the labelling machine spare parts, check the filler seal wear together with Tomppa, ask the shift lead about the product changeover sequence, and take photos of the new crate stacking area.
- **Site** entity: Koivujärvi, Vannus, Ylimetsä as examples; the list is managed per workspace in Settings (UC32). Every task can carry one site (UC32), and can additionally be flagged *needs presence at site*.
- **Visit checklist** screen per site: open on-site tasks across all projects, mobile layout, large tick boxes, quick add.

### UC7 — Investment planning and budget
> Wishes for next year: `Toinen etikettikone Vannukseen`, `Uusi kylmävaraston ovi`, `Mehusäiliöiden lämpötilaseuranta`, `Pesuvaunu kuljettimille`; `Toinen etikettikone Vannukseen` becomes a project.
- **Investment plan** per year: lines with amount, location (UC32), status `wish / planned / approved / rejected`. A line can be promoted to a Project, which carries over `budget_id` and the approved amount.
- **Project budget:** `budget_id`, approved amount, cost lines (actuals), with a total vs budget shown on the project header.

### UC8 — Orders and procurement
> To order for the line installation: 12 pcs `Letkuliittimet` from Esimerkki Konepaja; 4 pcs `Ohjauskaapin liitinrima` from Testi-Sähkö; 2 pcs `Tiivistesarja täyttöventtiilille` from Covec; 30 m `Elintarvikekelpoinen letku` from Esimerkki Konepaja.
- **Order line** entity: item, part number, supplier (Organization), quantity, unit price, status `to order / ordered / delivered`, order date, link to a quote or PDF attachment.
- Ordered or delivered lines can become cost lines (UC7) with one click.

### UC9 — Contractor scheduling (Gantt)
> Contractor schedule: week 3 floor drains, week 4 line foundations (depends on drains), week 6 electrical cabling by Testi-Sähkö, week 8 line delivery from Covec (not confirmed).
- **Schedule items**: phases and milestones per project, with contractor, start/end (also expressible as week numbers), and dependencies (`finish-to-start`, with lag).
- Tasks with a start or due date can optionally appear on the chart.
- Gantt view per project and across projects (filtered by site or contractor). **PDF export** for sharing, since no external access is needed. It uses the app's own print view (UC29), because the Gantt library's own export is a paid feature. PNG export is low priority.
- Week-number display (ISO weeks), because the factory plans in weeks.

### UC10 — PLC / logic change backlog per machine
> Small control logic changes per machine: `Täyttökone`: slow down before the end of the batch; `Korkitin`: add an alarm for missing caps; `Etikettikone`: stop on label roll end; `Pastöroija`: show the hold time on the panel.
- **Asset** entity (machine or line): site → department/hall → asset (Täyttökone, Korkitin, Etikettikone, Pastöroija …).
- Tasks, notes and logs can link to assets. The asset page shows its history and open changes.
- Tasks carry a *Tavi card* custom field (UC33), which renders as a link when the field has a URL template.

### UC11 — Ongoing area of responsibility
> Area `Tehtaan hygienia`. Contacts by role: quality manager, cleaning contractor, maintenance (Tomppa). Recurring duties: weekly check of floor drains, monthly review of the cleaning plan. Open work cards: `Tavi: lattiakaivon ritilän vaihto`, `Tavi: pesuaineiden merkinnät`.
- **Area** entity for ongoing responsibilities: Tehtaan hygienia, Kunnossapito, Raaka-aineet, Pakkausmateriaalit, Kausituotteet.
- **Recurring tasks and reminders** with rules like "2nd Tuesday", "last Thursday", "first working day 10:00".
  - A recurring template generates one ordinary task per occurrence, a configurable number of days ahead. Completing or dropping it doesn't affect the next one, and past occurrences stay as history.
  - Reminders show in the Overview and as a desktop notification (Windows and Linux desktop) while the server runs. There is no email or push in local mode, and Docker shows reminders in-app only.
- **References** such as Tavi card and Tuvo ticket are custom fields; Teams channels, files and folders are links (both UC33).

### UC12 — Instructions and reference
> Folder `Työohjeet` with four notes: `Kuukausipesu`, `Täyttökoneen vaihtotyö`, `Maistelun valmistelu`, `Kylmävaraston tarkastus`. `Kuukausipesu` has a monthly deadline and three steps: close the valves, rinse, document the result.
- **Reference note** type: Markdown with screenshots, searchable, and can be pinned to an area.
- Can be linked to a recurring task, e.g. "Kuukausipesu" task → instruction note.

### UC13 — Contacts and call order
> Who to call when: line stops - maintenance (Tomppa); quality deviation - quality manager; delivery delay - Timo; Covec questions - Enzo Fiore or Livia Conti.
- **Person** (name, organization, role, phone, email, notes) and **Organization** (supplier, contractor, internal team).
- People can be mentioned in Markdown with `@` and are picked as task owners, meeting attendees and contractor contacts.
- A meeting attendee who is not in People can be added as **free text**. The name is shown only in that meeting; it is not in People, in the person pickers or in later meetings of the series. "Add to People" on it creates the person and puts them in its place in that meeting (`D-100`).

### UC14 — Daily diary
> I want one page per day where I can quickly jot what happened on the floor, link the page to a project afterwards, and find a remark again by searching a word.
- **Journal**: one page per day. It shows the free-text diary, today's completed tasks (automatic) and meetings held.
- Lines can be turned into a task or a log entry, keeping a back-link.

### UC15 — Idea and wish backlog
> Idea backlog: `Pakkaus: kierrätettävät kuljetuslavat`, `Täyttö: nopeampi vaihtotyö`, `Laatu: maistelutulosten taulukko`, `Varasto: Ylimetsän hyllypaikkojen merkintä`.
- **Idea** entity: short text, site and location, optional estimate. It never appears in task lists, which prevents the "buried in nice-to-haves" problem.
- An idea can be promoted to a Project or an investment plan line. Projects have statuses `next / active / waiting / done / dropped` (something not yet committed to is an Idea, not a project). There is no limit on the number of active projects; the attention signals (UC30) show which ones need work.

### UC16 — Technical tables and calculations
> A small table with columns `Erä`, `Tuotettu`, `Hävikki`, `Pullot`; the calculation is hävikki / tuotettu as a percentage per batch, which someone keeps in a spreadsheet.
- **Sheet block** inside notes: a spreadsheet grid with formulas, saved in the database, with xlsx import and export. Conversion is done in-house with SheetJS or ExcelJS (values and formulas, not formatting), because Univer's own xlsx exchange is a paid Pro feature.
- Attached `.xlsx` files get an inline preview, read-only in the first version.

### UC17 — Long technical reference with code
> Long technical note on the filler control: the signal list, a SQL query for batch data, a table of devices and addresses, the fault code list, and a short code example of the start sequence.
- The Markdown editor supports code blocks with syntax highlighting, tables and headings. Pasting large text must not lag.
- A toggle switches between the formatted view and the raw Markdown source (section 9).

### UC18 — "What next" and weekly review
- **Overview** dashboard: next 5 (rule-based, explained), overdue and due within 7 days, my tasks, waiting on others, on-site per site, active projects with budget usage, recent meetings, Inbox count, upcoming schedule milestones.
- **Weekly review wizard:**
  - projects past their review date
  - tasks older than 30 days without a due date (keep, lower priority, turn into an idea, or drop)
  - waiting items older than 14 days (nudge)
  - active projects with no next step
  - more than 3 priority-1 tasks per project
  - the result of each step is one click

### UC19 — Switching context
- Work on an employer project during the day, log two hours for a customer in the evening, add a private errand in between. Each lives in its own workspace (section 3.1) and is one shortcut away. Work lists never show private or customer items, and the other way round.

### UC20 — Billable hours journal (sole proprietorship)
- **The point of this feature is one overview of what has not been billed yet.** Everything else is kept as plain as possible: few rules, free text where it will do.
- **Entry kinds:** `hours`, `km` and `expense`.
  - *hours:* duration × hourly rate
  - *km:* kilometres × rate per km
  - *expense:* an amount, entered as is
- **Fields:** date, customer (Organization), project (optional), kind, quantity, rate, description (free text), billable yes/no.
- **Rates:** the workspace has a default hourly rate and a default km rate. A customer or project can override the hourly default. The default is filled in when a row is created and **can be changed on that row**; the value is stored on the row, so later changes to a default never alter old rows. There are no rounding rules, minimum charges or price lists.
- **Entering rows:**
  - a journal grid with one row per entry (date defaults to today, customer/project from pickers, Tab through the cells)
  - a `2,5h` token in quick capture or in a log entry creates an hours entry linked to that log entry
- **Unbilled view:** every billable entry not yet billed, grouped customer → project, with subtotals per kind and a total in € (excl. VAT). Filter by customer and date range (e.g. "last month"). The sidebar shows the unbilled count.
- **Billing:** select rows (or a whole customer group) → "Merkitse laskutetuksi" → the dialog **asks for the invoice number** (required) and the invoice date (default today). One batch covers one customer. This creates an **Invoice batch** that holds the rows and totals, and the rows leave the unbilled view.
- Billed rows are **locked**. Reopening a batch ("peru laskutus") is the only way to edit them, and it is audit-logged.
- The invoice itself is made in the invoicing software; this app only tracks what has been billed.
- **Later, nice to have:** a printable time specification per batch, CSV / xlsx export, and a monthly summary per customer.
- **Timer:**
  - start from a task, a project or the command palette ("aloita ajastin"); one running timer per user
  - the header shows the running timer with customer/project and elapsed time in every workspace; one click stops it
  - stopping opens the new hours entry prefilled (exact duration, project, description from the task) for a quick edit before saving; nothing is rounded automatically
  - the start time is stored, so the timer survives a restart or a closed browser
  - a timer running over 10 hours is flagged, and the stop dialog offers to correct the end time

### UC21 — Calendar for deadlines and tasks
- **Internal calendar:** month, week and agenda views with ISO week numbers. It shows task due dates and start dates, schedule milestones and phases, meetings, upcoming recurring occurrences, issue deadlines and project review dates.
- Everything on it is generated from existing data; the calendar has no entries of its own.
- Delivered in two steps: the MVP shows task due dates in month and week views; the other item types, drag to reschedule and filters follow in v0.2.
- Drag an item to another day to reschedule it. Click an empty day to capture a task with that due date. Filter by project, owner, site and item type.
- **Sync is optional and one-way out:** a read-only ICS feed per workspace (secret URL, feature toggle) that Outlook or a phone calendar can subscribe to. In local mode a cloud calendar can't reach `localhost`, so the feed is practical once hosted; until then a one-off `.ics` export of a selection is available.
- Nothing is read from Outlook, and there is **no email-to-Inbox capture**. Both are out of scope.

### UC22 — Project templates
> *Tavoite*, *Rajaukset*, *Toimittajat*, *Aikataulu*, *Riskit*, *Valmistuminen*
- **Template:** a named starting point for a project: task sections, starter tasks (with due dates relative to the project start, e.g. "+14 d"), note skeletons, issue lists with their ID prefixes, schedule phases, and default status and review interval.
- "Uusi projekti mallista" creates the project with all of it in place. "Tallenna malliksi" turns any existing project's structure (not its content) into a template.
- Templates belong to a workspace, are edited in Settings, and can be exported and imported as a file to copy them between workspaces.
- Tasks get an optional **section** label within their project, used for grouping in the project's task list.

### UC23 — Version history and diff
- **History panel** on every note, log entry, task, meeting, issue item and project: a list of versions, newest first, each with date, user and a one-line summary ("teksti muokattu, määräpäivä muutettu").
- **Diff view:** selecting a version shows what changed against the previous one. Text is shown with additions in green and removals in red, inline or side by side, at word level inside changed lines. Field changes (status, owner, due date, amounts) are listed as old → new.
- **Compare any two versions** of the same item, not only neighbours.
- **Restore a version:** creates a new version with the old content. Nothing is overwritten, and the restore itself appears in the history.
- **Change feed per project and area:** everything that changed since a chosen date or since the last meeting of a series, grouped by item, each row opening its diff. This is also the source for "what changed since the last Timo meeting".
- **What counts as a version:** autosave does not create a version per keystroke. Consecutive edits by the same user to the same item are merged into one version until 10 minutes pass without an edit, the item is closed, or another user edits it. Field changes made through the grid or bulk actions are one version per action.
- Each version stores the **full text** of changed text fields, not a patch, so any version can be shown or compared directly and one damaged row can't break the rest.
- Deleted items keep their history and can be viewed and restored from the trash. A purge (3.3) removes the history content too.

### UC24 — Tags
- **Tags** are free labels per workspace (name, colour) for things the fixed relations don't cover, e.g. `kiire`, `turvallisuus`, `odottaa budjettia`.
- They can be put on tasks, notes, projects, ideas and issue items, with any number per item.
- Tags are **chosen from a picker** (which can create a new one on the spot), never typed as free text inside content, so a typo can't create a near-duplicate. Capture token: `%tag`.
- Filter, group and search by tag everywhere. Settings has rename, recolour, merge two tags, and delete (removes the label, not the items).
- Tags are not used for project, site, asset or person; those stay proper relations.

### UC25 — Subtasks and manual ordering
- **Subtasks:** a task can have subtasks, **one level deep**. A subtask is a full task (own status, owner, due date, tags) that always lives in the same project or area as its parent. Finer detail goes into checkboxes in the task text.
- The parent shows progress (`2/5`). Completing a parent with open subtasks asks: complete all, or leave them open. Deleting a parent moves its subtasks to the trash with it.
- A checkbox line in a task's text can be turned into a subtask with one click.
- In lists, subtasks appear indented under their parent (tree view) or as rows with the parent's title as a prefix (flat view). In Next 5 a subtask counts on its own; a parent whose work is all in subtasks is not listed separately.
- **Manual ordering:** tasks can be dragged into an order (or moved with `Alt+↑/↓`) within a project section, within a parent, and within a kanban column. The order is used when a view is sorted "manual"; any other sort ignores it without losing it. Agenda topics in a meeting backlog are ordered the same way.

### UC26 — Saved views
- A **saved view** stores, for one screen (tasks, calendar, time journal, issue list, people): filters, sort, grouping, visible columns and their widths, and grid / kanban / tree mode.
- Views are named, can be pinned to the sidebar, and can be placed on the Overview as a widget.
- Built-in views ship with every workspace (`Omat tehtävät`, `Odottaa muita`, `Myöhässä`, `Inbox`, `Tällä viikolla`). They can be changed and reset to default.
- A view belongs to the user who made it and can be shared with the workspace (relevant once multi-user).
- Filters referring to a deleted project, tag or person show a warning on the view instead of silently returning nothing.

### UC27 — Deadline reminders and daily summary
- Tasks get an optional **due time** in addition to the due date.
- **Reminders per task:** any number, each either relative ("due day at 08:00", "1 day before", "1 week before") or an exact date and time. A workspace default (e.g. due day 08:00 for priority 1 and 2) is applied to new tasks and can be changed or removed per task.
- **Delivery:** desktop notification (Windows, Linux desktop) plus a bell with a count in the app header. Each reminder can be opened, marked done, or snoozed (1 h, tomorrow, next week).
- Reminders that came due while the server was not running are shown together at the next start, never dropped.
- **Daily summary ("Päivän kooste"):** on working days at a set time (default 07:30) a notification opens a summary page: overdue, due today, due this week, waiting items to nudge, today's meetings and today's reminders. If the notification was missed, the page is offered on the first open of the day.
- The summary is per workspace, or combined across the workspaces that opted into the combined view (3.1).
- In hosted mode reminders reach the phone as push notifications from the installed app. There is no email delivery.

### UC28 — Trash
- Deleting anything moves it to the workspace **trash**. The Trash screen lists items with type, title, original project or area, who deleted it and when; filter by type and search by title.
- **Restore** puts the item back where it was. If its project or area is itself in the trash, the choice is to restore that too or to restore into the Inbox. Restoring a project restores what was deleted with it.
- From the trash an item's content and version history can still be viewed.
- **Purge** (3.3) is available here to the workspace owner, per item or for a selection. Nothing is emptied automatically.

### UC29 — Printing and PDF
- **PDF export is manual:** printable pages have a "Tulosta / PDF" button that opens a print layout, and the user saves it as PDF from the browser's print dialog. There is no server-side PDF generation, so it works identically on Windows, Linux and Docker.
- Print layouts exist for: issue list, time specification and invoice batch, project status page, meeting notes, a note or log, task list (current view), calendar month, and Gantt (landscape, scaled to page width, split across pages when long).
- Layouts are A4, always light theme, with a header (workspace, project, date) and page numbers.
- **Other exports are low priority** (v0.4+): CSV and xlsx of grids and the time specification, Excel issue list, PNG of the Gantt, and extending the nightly export to every entity.

### UC30 — Folders, item types and what needs attention
> 20–30 active projects must stay manageable in the sidebar and on the Overview, with the important ones obvious at a glance.
- **Folders:** each workspace has a folder tree of any depth. Folders only organise; they hold no tasks and no settings. A project, area, standalone note or standalone meeting sits in one folder or at the top level, and can be moved at any time. Folders can be created, renamed, moved, reordered and deleted (a folder must be empty to be deleted).
- **Item types in the tree:** project, area, note and meeting. These are *types*. A *template* (UC22) is something else: starting content for a new item of a type.
- **Type filter** above the tree: All, Projects, Areas, Notes, Meetings, each with a count, plus a name filter. Both open from the filter button of the tree's heading and stay open while a filter is set. Type is shown by an icon that does not rely on colour alone: one icon each for project, area, note, meeting and folder (section 6.2).
- **The tree stays short:** notes and meetings that are linked to a project or area (UC31) are not listed in the "All" view; they appear inside that project. Filtering by Notes or Meetings lists all of them.
- **Attention signals**, computed per project and area by the rules engine (section 7): overdue tasks, a blocking issue item, tasks due today, budget used at or above the warning level, a waiting task past the nudge age, a passed review date, and an active project with no open task ("no next step"). Each signal is shown as text, never as colour only. Thresholds are workspace settings.
- **Where signals show:**
  - a "Needs attention" list at the top of the sidebar: the most urgent projects (default six) with the main reason under each name
  - the tree: flagged projects sort first inside their folder; a folder shows a roll-up badge ("3 late", "2 flagged") so a collapsed folder still reports what is inside
  - the Overview: counters (overdue, due today, waiting, Inbox, projects needing attention) and a project table with three views: needs attention, all by folder, all by urgency
- **Pinned** projects and areas get their own short sidebar section, per user.
- **Changing project ↔ area** is a switch on the item. Tasks, notes, history and links are unchanged; budget and schedule data is kept but hidden while the item is an area.

### UC31 — Notes and meetings: standalone, linked, converted
> A meeting note often comes first, and only later turns out to be a project.
- A **note** or **meeting** either belongs to a project or area, or stands alone in a folder. Standalone is allowed so that a thought or a meeting does not need a project invented for it.
- **Linking:** a standalone note or meeting can be linked to a project or area with a picker, and unlinked again. Once linked it is listed in that project's **Notes and meetings** tab (newest first, with type, date, title and first line), and that tab has "+ Note" and "+ Meeting".
- **Changing type:** note ↔ meeting is a switch on the item. Body, attachments, links and version history are kept under the same ID. Meeting-only fields (attendees, series, agenda outcomes) are kept but hidden while the item is a note.
- **Turn into project:** available on a standalone note or meeting. It creates a project in the same folder, named from the title, and links the original to it. The original is never deleted or rewritten, so the meeting record survives. Open action items in it become tasks in the new project.
- **Action items to tasks:** an unchecked checkbox line (`- [ ]`) in a note or meeting can be turned into a task, one at a time or all at once. The task goes to the linked project (or the Inbox), keeps a `source_ref` back to the note, and the line in the note then shows the task's live status instead of a plain checkbox, which cannot be ticked there while the task is live. An open line whose task exists already (a live task made from the same note or meeting, with the same title and no link in the text) is linked to that task and gets no second one. In a meeting, a single line asks for the owner; all at once gives every task to "me" (`D-098`).
- All of the above are ordinary versioned changes (UC23) and can be undone.

### UC32 — One project across several sites
> Project `Kylmävaraston uusiminen`: floor and drains at Koivujärvi, cooling units at Vannus, and the shelving and loading at Ylimetsä.
- Every task can carry **one site**. It defaults to the project's site when the project has one, and is set with the `+site` token (prefix match, e.g. `+van`) or one click in the task editor.
- Site is a relation, not a tag (UC24): a task has exactly one, so lists can be grouped and filtered by it without a task appearing twice.
- A project's task list can be **grouped by site** with a per-group open count; the Tasks screen and saved views can filter by site.
- **Areas are not sites.** An area stays an ongoing responsibility (UC11). A project spanning sites is one project whose tasks differ by site.
- *Needs presence at site* (UC6) stays a separate flag on the task: the site says where the work belongs, the flag says it can only be done there.
- **Managing sites (Settings → Sites, per workspace):** add, rename, reorder, archive and delete. Each workspace has its own list; nothing is predefined.
  - *Archive* hides a site from pickers, capture and filters for new work, and keeps it on the tasks that already have it. It can be un-archived.
  - *Delete* is allowed only when no task, project or asset uses the site. Otherwise the choice is to archive it or to **merge** it into another site, which moves everything across in one versioned step.
  - Renaming changes the name everywhere at once, since tasks refer to the site by ID.
- **Locations under a site:** each site has an editable list of locations (department or hall, e.g. Raaka-ainevarasto, Mehuntuotanto, Pullotus, Pakkaamo, Kylmävarasto), managed in the same Settings page with the same add, rename, reorder, archive, merge and delete rules. "Department" is not a separate fixed list: projects, investment lines, ideas and assets point to a location.
- **Capture codes:** every site and every project or area can have a short **capture code** set by the user (e.g. `kj` for Koivujärvi, `covec` for the Covec line), so `+kj` and `#covec` always resolve the same way.
  - A code is 1–12 letters or digits, case-insensitive, and unique among sites (or among projects and areas) within the workspace. Settings refuses a duplicate.
  - Resolution order for `+x` and `#x`: exact code match, then a unique name prefix. If a prefix matches several, capture shows them as suggestions and does not guess.
  - A code is optional. New projects get a suggested code from their name, which can be changed or cleared. Changing a code affects only future captures.
  - **Unknown `+xyz`:** the capture chips offer "create site xyz". Nothing is created without that click, so a typo cannot add a near-duplicate. An unknown `#xyz` sends the task to the Inbox with a warning, as before.

### UC33 — Custom fields and links
> Tavi work cards and Tuvo service tickets; a project's folder, its Teams channel, and a supplier's shared list.
- **Custom fields:** a workspace can define its own free-text fields for projects, areas, tasks, notes and meetings (e.g. "Tavi-kortti", "Tuvo", "Tilausnumero"). Settings → Custom fields: add, rename, reorder, archive, delete, and choose which item types a field appears on.
  - A value is plain text. If the field has an optional URL template (`https://…/{value}`), or the value itself is a URL, it renders as a link.
  - Fields with a value show on the item; empty ones sit behind "add field". They can be shown as grid columns, filtered and searched.
  - There are no built-in reference types; Tavi and Tuvo are simply fields the work workspace defines.
- **Links:** a project, area, note or meeting can have **any number of links**, each with a label and a target that is a URL, a file or a folder. They replace the fixed "folder", "Teams" and "repository" fields.
  - A file or folder link stores a named file root plus a relative path (3.2), so it survives a moved OneDrive folder.
  - In local mode, clicking a file or folder link has the server open it with the operating system's default application. In hosted mode the path is shown with a copy button, since a browser cannot open local paths.
  - Linked files are **not** read, imported or indexed. For example, the Covec repository's open-items file is a link on the project, not an issue-list import.
  - Links differ from attachments: an attachment is a file kept (or referenced) as part of an item's content; a link is a pointer to where related material lives.

## 5. Domain model

All tables have: `id` (ULID), `created_at`, `created_by`, `updated_at`, `updated_by`, `version`, `deleted_at`.

```
Instance database:  User (name, password_hash?) ─< Session ;  User ─< Membership (workspace, role) ;  workspace registry ;  ActiveTimer
Each workspace database contains everything below:

Site ─< Location (hall/department) ─< Asset
Site                  name, capture_code? (unique per workspace), rank, archived_at?
Location              site_id, name, rank, archived_at?   (editable per site; replaces every free-text "department")
Project and Area also get: capture_code? (unique among projects and areas in the workspace)
Organization ─< Person (optional user_id → instance User)

Container             id, kind (project|area|inbox)   one row per Project and Area, plus one Inbox row per workspace
                      Tasks, notes, issue lists, order lines and cost lines have a NOT NULL container_id,
                      so "no orphans" is a database constraint. Only exception: journal pages, which belong to a date.

Folder                name, parent_folder_id?, rank   (any depth; organises projects, areas, standalone notes and meetings)
Project and Area also get: folder_id? (null = top level).  Pins are per user: Pin (user_id, entity).
Changing project ↔ area changes Container.kind and keeps the same id.

Project
  name, start_month (YYYY-MM), status, site_id? (default site for its tasks), location_id?, budget_id (P-number),
  budget_amount, review_date, status_line (1–3 lines),
  parent_project_id? (Step 1 → Step 2 chain)
Area
  name, review_date, status_line
Task
  container_id, section?, parent_task_id? (one level), rank (manual order), title, body_md,
  status (todo|doing|waiting|done|dropped),
  priority (1|2|3), owner_person_id?, due_date, due_time?, start_date, site_id? (UC32), needs_presence (bool), asset_id?,
  recurring_template_id?, done_at, source_ref (note/log/meeting id)
RecurringTemplate     container_id, title, body_md, rrule, lead_days, owner_person_id, instruction_note_id?
TaskDependency        task_id → blocks → task_id   (blocked tasks hidden from "next")
WaitingOn             task_id → person/org + since   (who a `waiting` task waits on; the task owner is unchanged.
                      "My tasks" = owner is me and not waiting; "Waiting on others" = status waiting)
CustomField           name, applies_to (set of project|area|task|note|meeting), url_template?, rank, archived_at?
CustomFieldValue      field_id, owner(entity), value (text)
ResourceLink          owner(entity: project|area|note|meeting), label, kind (url|file|folder), target (URL, or file root + relative path), rank
Note                  container_id?, folder_id?, type (note|log|reference|journal), date?, title, body_md
                      (linked: container_id set. Standalone: container_id null, folder_id optional. Log entries always have
                      a container; journal pages belong to a date. Tasks still always have a container.)
Link                  from_entity → to_entity (mentions, back-links; resolved by ID, survives renames)
Meeting               container_id?, folder_id? (same rule as Note), series_id?, date, title, body_md, attendees (Person[]), free-text attendees (names, this meeting only; UC13),
                      location? (free text; UC5)
                      Note ↔ meeting conversion keeps the id, body, attachments, links and history (UC31).
MeetingSeries         name, cadence?, default attendees, default location?
AgendaTopic           series_id, text, container_id?, state (queued|closed)
AgendaTopicOutcome    topic_id, meeting_id, outcome (discussed|carried)   (one row per meeting the topic was on)
Decision              meeting_id, text, container_id?
IssueList             container_id, name, id_prefix (Q|D|E|M|25.)
IssueItem             list_id, ext_id, text, context_md, status, sent_at?, answer_md, resolved_at, due_date?, owner_person_id?
ScheduleItem          project_id, title, kind (phase|milestone), org_id?, start, end, progress
ScheduleDependency    from → to, type (FS|SS|FF), lag_days
InvestmentPlan        year ─< InvestmentLine (title, location_id?, amount, status, project_id?)
CostLine              container_id, text, amount, date, org_id?, order_line_id?
OrderLine             container_id, item, part_no, org_id, qty, unit_price, status, ordered_at, delivered_at
Idea                  text, site_id?, location_id?, estimate?, promoted_to?
Attachment            owner(entity), filename, mime, size, sha256, storage (copy|reference), path
SheetBlock            note_id, grid_json (cells, formulas), xlsx export
AuditLog              entity, entity_id, container_id?, version_no, user_id, token_id?, started_at, at, action (create|update|delete|restore|purge),
                      changes_json (per changed field: old and new value; full text for text fields),
                      summary_code (rendered in the viewer's language)
                      (one row = one version of one item; drives undo, history, diff and the change feed)
Proposal              source (ai|import|rule), target entity, payload_json, base_version?, state (pending|accepted|rejected|stale)
Workspace             name, colour, sort_order, capture_prefix, enabled_features (set), in_combined_view, default_rate, default_km_rate,
                      time_zone, currency, vat_percent, backup_encryption,
                      attachment_path, backup_path, export_path, file_roots (name → path, per machine)
                      (user-defined, any number; one database file per workspace, settings stored in it, see 3.1)
TimeEntry             date, org_id (customer), project_id?, person_id, kind (hours|km|expense),
                      quantity (minutes for hours; tenths of a km for km; 1 for expense),
                      unit_cents (per hour, per km, or the expense amount; prefilled from defaults, editable per row),
                      amount_cents (stored), description, billable (bool), note_id? (source log entry), invoice_batch_id?
                      (unbilled = billable AND invoice_batch_id IS NULL)
InvoiceBatch          org_id, invoice_no (required), invoice_date, total_minutes, total_km_tenths, total_cents, vat_percent
AccessToken           (instance db) name, user_id, workspace, level (read|propose|write), direct_write_tools (set),
                      excluded_features (set), token_hash, expires_at?, last_used_at, revoked_at?
ActiveTimer           (instance db) user_id, workspace, container_id, org_id?, task_id?, started_at, description
Tag                   name, colour
TagLink               tag_id → entity (task|note|project|idea|issue item)
SavedView             name, screen, owner_user_id, shared (bool), pinned (bool), on_overview (bool), sort_order,
                      definition_json (filters, sort, group, columns, mode), builtin_key?
Reminder              task_id, kind (relative|absolute), offset?, at (computed in workspace time zone),
                      state (pending|shown|snoozed|done), snoozed_until?
UserSetting           (instance db) user_id, language (fi|en), theme (system|light|dark), custom_theme_id?, key_bindings_json,
                      summary_time, editor_mode
CustomTheme           (instance db) user_id, name, base (light|dark), background, panel, line, text, secondary_text (#rrggbb)
ProjectTemplate       name, payload_json (sections, starter tasks with relative dates, note skeletons, issue lists, phases)
Project / Organization also get: default_rate?   (cents per hour, excl. VAT)
All money columns are integer cents; all durations integer minutes (3.3).
```

`Note.hours` is replaced by a linked `TimeEntry`, so there is one place where hours live.

## 6. Screens

| Screen | Key elements |
|---|---|
| **Top bar** | Always visible above the content (`D-074`). In this order: the workspace switcher with the workspace's name and accent colour; the capture line; the "New" button (task, project, area, note, meeting, folder), which opens a centred dialog; then icon buttons: search, proposals with their count, the reminder bell, theme, language, shortcut help, Settings. The button of a feature that is off or not built is not shown. |
| **Sidebar** | Main navigation, each entry with an icon: Overview (count of projects that need attention), Inbox (count of open tasks), Tasks with the pinned views under it, Calendar, Meetings, Journal, Time journal (unbilled count), People & organizations. An entry is shown only while its screen is built and its feature is on (`D-074`). "Needs attention" list; pinned items; the section "Projects", whose heading opens the Projects screen: folder tree with name filter, type filter and roll-up badges, and a "+" in the heading and on each folder row that opens the create dialog with that place filled in (UC30); tag list, closed until the user opens it; Trash at the foot. Scrolls on its own. |
| **Breadcrumb** | Above the content of every page (`D-074`): a back button, then the path from the screen to the open item (for a note of a project: Projects › folders › project › Notes and meetings › note). Each part is a link. Back returns to the page and tab the user came from; with no earlier page in the app it opens the part before the last. In the sidebar a project or area stays marked while one of its notes, log entries or meetings is open. |
| **Empty states** | A screen, tab or list with nothing in it says what belongs there and where its items come from, and has its create button where one exists. A screen that is not built in this version has no navigation entry; its address shows that the feature is not in this version (`D-074`). |
| **Capture line** | Always visible, in the top bar. Typing `#` or `%` lists matching projects or tags and `Tab` takes the first; the parsed result is shown as chips before saving. On a project, note or meeting page the project defaults to that item's project. |
| **Task editor** (dialog) | Opens from any task title in a centred dialog over the list, without leaving it; the content keeps its full width (`D-093`). Title, type-to-search project picker, one-click status, priority, due date (today, tomorrow, Fri, Mon, +1 wk, none, or a date) and site, owner, waiting on, tags, subtasks, notes. Editing saves every change at once. Opened from a list, the grid or the calendar, it steps to the previous and next task of that list and shows the position ("3 / 24"); the list marks the open row, and after closing the focus is on the row of the last task shown. A click on the background, `Esc`, `Ctrl+Enter` and ✕ save what is pending and close it; there is no Cancel. While a save error is shown, the background and `Esc` leave it open. A new task (`N`, or "New" in the top bar) is created in a centred dialog with the same fields: `Enter` creates it, with "create and add another" (`D-074`). Priority and status can also be changed with one click in the list row. |
| **Create dialogs** | A project, area, note, meeting or folder is created in a centred dialog, opened from "New" in the top bar or from a "+" of the tree (`D-074`). The dialog takes its defaults from the open page: on a project or area page a new task, note or meeting belongs to that item, and a new project, area or folder goes to that item's folder. |
| **Overview** | Widgets from UC18, each a saved view. Counters, Next 5, waiting on others (longest first), and the project table with attention, by-folder and by-urgency views (UC30). Today's date and ISO week are on the heading line. The heading of the widget "On site, per site" opens the Site visit screen. With reminders on, a second tab holds the Daily summary. |
| **Projects** | Opened from the heading of the sidebar's "Projects" section or `g p`. Every project and area in one list; the folders and their order. When their features are built: a timeline view (the Gantt of all projects) and the tabs Ideas and Investment plan. |
| **Tasks** | Data grid: sort, filter, group (by project, owner, site, asset), inline edit, multi-select bulk edit, saved views. Tag and site filter chips. Kanban toggle (status columns). |
| **Project** | Header (type icon and name; status as a coloured pill with a menu; attention signal; a progress bar of done tasks with the numbers as text; pin and edit as icon buttons; move, change to area and move to trash in a "more" menu; budget used vs approved, P-number, review date, links). The folder path is in the breadcrumb. Tabs, each with an icon; the open tab is part of the address: Overview (status line, next tasks, milestones), Tasks (optionally grouped by site), Notes and meetings, Log, Issues, Schedule (Gantt), Orders & costs, Files. |
| **Note / meeting page** | Folder path, type switch (note ↔ meeting), title, linked project with link and unlink, date, attendees (people or free text, UC13) and location (UC5) for meetings, editor with formatted / Markdown toggle, "turn into project", "create tasks from open action items" (UC31). |
| **Area** | Like Project without approved budget and schedule (issue lists, orders and costs are available). Recurring tasks and reference notes pinned. |
| **Meeting** | Agenda from series backlog (discussed / carry over), notes editor, decisions, action items → tasks with owner picker. |
| **Gantt** | Per project (the Schedule tab of the project) or all projects (the timeline view of the Projects screen); it has no navigation entry. ISO weeks; filter by site or contractor; drag to reschedule; dependency arrows; print to PDF. |
| **Site visit** | Opened from the Overview widget "On site, per site"; it has no navigation entry. Mobile layout; on-site tasks for the chosen site; quick add; mark done. |
| **Journal** | Today page; diary text; auto list of completed tasks and meetings. |
| **Ideas & investments** | Two tabs of the Projects screen. Idea backlog; investment plan per year with totals; promote actions. |
| **People & organizations** | Contacts, call orders, linked tasks and meetings. |
| **Search** | Opened from the top bar or with `/`. Full-text search across everything (titles, Markdown, issue items, attachments' filenames), with type filters. |
| **Command palette** (`Ctrl+K`) | Quick capture, jump to any entity, run actions ("mark Q22–Q31 sent"). |
| **Proposals** | Opened from the top bar. Queue of AI, import and rule suggestions shown as diffs, with accept/reject per item or in bulk. |
| **Trash** | Deleted items with type, title, origin, who and when; restore; view content and history; purge for the owner (UC28). |
| **Daily summary** | The tab "Daily summary" of the Overview screen. Overdue, due today, due this week, waiting to nudge, today's meetings and reminders; per workspace or combined (UC27). Reminder bell in the top bar with snooze. |
| **Print layouts** | "Tulosta / PDF" on printable pages; A4, light theme, header and page numbers (UC29). |
| **History** (panel on every item) | Version list with date, user and summary; inline or side-by-side diff; compare any two versions; restore. Project and area pages add a change feed "since date / since last meeting" (UC23). |
| **Calendar** | Month / week / agenda with ISO weeks; due and start dates, milestones, meetings, recurring occurrences, review dates; drag to reschedule; click a day to capture; ICS export (UC21). |
| **Backups & status** (in Settings) | Two sections of Settings, "Backups" and "Status" (`D-076`). Backups: three status tiles at the top (backup encryption, where the backups are, the last backup); a tile with a warning has the button that fixes it, and the section is marked in the section list while a tile has a warning. List of backups and pre-update snapshots with date, size and verification result. "Back up now"; download any backup; upload a backup file to restore from. Check or change the backup passphrase and choose where the key is kept; resetting the passphrase is a destructive action (3.3, `D-104`). Restore (snapshots the current state first, then verifies) is in the block of destructive actions. Open a backup read-only to copy single items out. Status: app and schema version, database sizes, last backup, last restore check, last invariant check, log folder; a row of a check that is not built is not shown. |
| **Workspace switcher** | Top bar + palette + `Alt+Shift+1…9`; accent colour per workspace; optional combined "Today" view (3.1). |
| **Time journal** | Opens on *Laskuttamatta* (unbilled, grouped customer → project, subtotals, "mark billed" asking for the invoice number). Other tabs: *Kaikki* (entry grid: date, customer, project, kind, quantity, rate, description, billable) and *Laskutuserät* (invoice batches). |
| **Settings** | Opened from the top bar. A list of sections on the left and one section open; each section has its own address, so that another page can link to it (`D-076`). The sections are in three groups, and each group's heading says what its settings apply to. **The active workspace** (the heading shows its name and colour): General (name, colour, capture prefix, time zone, currency, VAT; archive), Features (one row per feature: what it adds, its number of rows, its switch), Sites (add, rename, reorder, archive, merge, delete; capture codes; locations per site), Tags (rename, merge), Custom fields, Overview and attention (priority-1 limit, attention thresholds), Reminders (reminder defaults and summary time), project capture codes. **Personal:** Appearance and language (theme, custom themes, language, i18n), Shortcuts (key bindings). **This installation:** Workspaces (create, reorder, archive; paths; open one to edit its General and Features), File folders (file roots, attachment path), Backups (backup path) and Status, access tokens (create, revoke, level, feature limits, expiry, last used). A section whose feature is off or not built is not listed. A setting is a row: its label and one line of help, then its control. A switch or a choice from a list saves at once and shows that it saved; a group of text fields has one Save button. Destructive actions (restore, archive, delete) are in their own block at the end of a section, each with a sentence on what it replaces or removes. |

### 6.1 Keyboard shortcuts

Rules:
- Every binding is **rebindable per user** in Settings. `?` opens a help overlay generated from the same table, in the UI language.
- **Single-key shortcuts** work only when focus is not in a text field, and can be switched off as a group.
- **While a dialog is open** it gets every key, and no shortcut of the table runs. The one exception is the task editor dialog: in it, save, save and close, close, undo and redo, and its previous and next task run (`D-093`).
- No default uses a key the browser reserves and pages can't override (`Ctrl+N`, `Ctrl+T`, `Ctrl+W`, `Ctrl+Tab`, `Ctrl+1…9`, their `Shift` variants, `F11`, `Alt+F4`). A test checks the defaults against this list and for duplicates.

| Scope | Key | Action |
|---|---|---|
| Global | `Ctrl+K` | Command palette and quick capture |
| | `a` | Focus the capture line (`D-037`) |
| | `/` | Search |
| | `?` | Shortcut help |
| | `Alt+Shift+1…9` | Switch workspace |
| | `Alt+Shift+T` | Start / stop timer |
| | `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo last action |
| | `Esc` | Close dialog or palette |
| Go to (`g` then a key) | `g o` · `g t` · `g c` · `g j` | Overview · Tasks · Calendar · Journal (today) |
| | `g p` · `g m` · `g h` · `g i` | Projects · Meetings · Time journal · Inbox |
| | `g s` · `g r` | Daily summary · Trash |
| Lists and grid | `↑` `↓` or `j` `k` | Move |
| | `Enter` | Open |
| | `F2` or `e` | Edit title in place |
| | `x`, `Shift+↑/↓` | Select, extend selection |
| | `d` | Mark done / not done |
| | `w` | Set waiting (opens person picker) |
| | `1` `2` `3` | Priority |
| | `t` | Due date picker |
| | `m` | Move to project or area |
| | `l` | Tags picker |
| | `s` | Add subtask |
| | `n` | New task (`D-033`) |
| | `Alt+↑/↓` | Move in manual order |
| | `Delete` | Move to trash |
| Editor | `Ctrl+B` `Ctrl+I` and the usual formatting keys | Formatting |
| | `Ctrl+Alt+M` | Toggle formatted / raw Markdown |
| | `Ctrl+Enter` | Save and close |
| | `Ctrl+S` | Save now (browser "save page" is suppressed) |
| | `↑` `↓` or `j` `k` outside a text field; `Alt+PageUp` `Alt+PageDown` | Previous / next task of the list in the task editor (`D-093`) |
| Meeting | `d` / `c` on a topic | Discussed / carried over |

### 6.2 Appearance and language

**Themes: light and dark are both required.**
- The theme follows the operating system by default and can be set per user to light or dark.
- Every component is themed: grid, kanban, calendar, Gantt, editor in both modes, code highlighting, diff colours, charts, dialogs and notifications. No screen may fall back to light.
- Workspace accent colours have a light and a dark variant. Text and controls meet WCAG AA contrast (4.5:1) in both themes; the colour picker refuses combinations that don't.
- Print layouts and PDF are always light. Pasted images are shown unchanged.
- The top bar has one theme button. Its icon shows the setting (follow the system, light, dark, or a custom theme), and it opens the list of choices, like the language button: follow the system, light, dark, then the user's custom themes by name (`D-102`).
- **Custom themes** (`D-102`). A user makes their own themes in Settings → Appearance and language: a name the user types, a base (light or dark) and five colours: background, panels, lines, text and secondary text. The app derives every other colour from them and from the base. A theme whose text or secondary text is below 4.5:1 on its backgrounds is refused; derived colours always meet 4.5:1. The accent stays the workspace's colour. "Follow the system" uses the built-in light and dark themes.

**Icons** (`D-074`).
- One outline icon set: Lucide (`lucide-react`).
- Icons are on the navigation, the top bar, item types, tabs and row actions. A button with a text label in a form or dialog (Save, Cancel) has no icon. An emoji is never used as an icon.
- A button that shows only an icon has an accessible name and a tooltip in the UI language.
- An icon never carries a meaning alone: status, priority and attention are also text, or a pill with text.

**Languages: Finnish and English.**
- The UI language is a per-user setting, defaulting to the browser's language (Finnish if neither matches). It can be switched at any time without a reload losing work. The top bar has one language button that shows the code of the UI language (`FI`, `EN`) and opens the list of choices; no flag is used.
- Every string exists in both languages. A missing key fails the build; nothing falls back to a raw key or the other language.
- Dates and numbers follow the UI language (`15.11.2026` and `1 234,56` in Finnish; `15 Nov 2026` and `1,234.56` in English). In both languages the week starts on Monday and ISO week numbers are shown.
- **Input is language-independent:** the capture parser understands Finnish and English date words (`pe`, `ens viikolla`, `vko 9`, `fri`, `next week`, `wk 9`) and both decimal separators, whatever the UI language.
- Text the app generates and stores (history summaries, built-in view names, notification texts) is stored as a code and rendered in the viewer's language, so switching language also changes existing history rows.
- User content, tag names, workspace names and templates are never translated.
- Adding a third language later means adding one translation file.

### 6.3 UI reference mockup

The agreed UI direction is **"Option A refined"**: left sidebar, always-visible capture line, dense lists, task editor as a side panel. Two earlier directions (a first pass of Option A, and a card-based "Option B") were rejected in its favour and are kept only for comparison.

- **Where:** an interactive mockup on a private design canvas, <https://claude.ai/artifact/FBmioDX6fDxJy8jC79p2wE>, first board. A copy of its source is in [`design/mockups/OptionA2.dc.html`](../design/mockups/OptionA2.dc.html); that file is a record and only runs on the canvas.
- **State recorded:** canvas version 7, 12.11.2026 (version 5 with the app renamed).
- **What it settles:** layout and density; sidebar structure (UC30); capture line with suggestions and chips; the task editor panel and one-click list edits; Overview counters and project table; folder tree with type filter and roll-up badges; note and meeting page, linking and "turn into project" (UC31); tasks grouped and filtered by site (UC32); tags as chips and filters; workspace accent colours in light and dark.
- **Changed after the mockup (`D-074`):** the workspace switcher, the capture line, search, theme, language and Settings are in a top bar; the navigation is short and has icons; every page has a breadcrumb with a back button; items are created in centred dialogs; item types, tabs and row actions have icons. A task is edited in a centred dialog, not in the mockup's side panel (`D-093`). Section 6 states these; the mockup shows the earlier shell.
- **What it does not settle:** calendar, Gantt, meeting series and agenda, journal, trash, history and diff, settings, mobile layouts, Finnish UI strings, and drag-and-drop. Those follow the same visual language but are not drawn.
- **Simplifications in the mockup that are not requirements:** the formatted note view is read-only (the real editor is editable in both modes, section 9); attention thresholds are fixed; all projects, budgets, customers and notes are invented sample data; nothing is saved.
- Where the mockup and this specification disagree, the specification wins, and the difference is corrected in whichever is wrong.

## 7. Rules engine (deterministic)

- **Next 5:** overdue → due ≤ 7 days → priority 1 in active projects → waiting items to nudge (> 14 days) → oldest priority 2. Tasks blocked by an open dependency are excluded. Each result shows its reason.
- **Unblock:** when a blocker is done, the blocked task gets a "now unblocked" badge and is surfaced in Next.
- **Limits:** 3 priority-1 tasks per project. Exceeding it triggers a warning and a review prompt. There is no limit on active projects.
- **Staleness:** a `todo` task older than 30 days without a due date → review wizard. A `waiting` task older than 14 days → nudge.
- **Recurrence:** RRULE (RFC 5545) plus helpers: *n-th weekday of month*, *first working day*, *ISO week N*. Finnish public holidays are taken into account.
- **Review dates:** projects past `review_date` appear in the Overview and the wizard. After a review: active +7 days, waiting +14 days.
- **Attention level per project and area (UC30):** *red* when it has an overdue task or a blocking issue item; *amber* when it has a task due today, budget used ≥ 95 %, a waiting task older than 14 days, a passed review date, or (active projects only) no open task; otherwise quiet. Projects are ranked by level, then number of overdue tasks, then nearest due date. Every level comes with its reasons as text. The percentages and day counts are workspace settings, to be tuned so that only a handful of projects are flagged at a time.

## 8. AI integration (optional layer)

- **MCP server** (stdio for Claude Code and Claude Desktop; HTTP when hosted) exposing **typed tools**:
  - `search`, `get_project`, `list_tasks(filter)`, `next_tasks(n)`
  - `create_task`, `update_task`, `add_log_entry`, `create_meeting`, `add_agenda_topic`
  - `list_issue_items`, `update_issue_status`
- Inputs are validated against the schema; projects and people are referenced by ID or exact name match. **Invalid input fails loudly instead of being guessed.**
- **All AI writes go to the Proposal queue by default.** Direct writes are possible only with a `write`-level access token, for the tools ticked on that token (8.1).
- Planned AI uses:
  - clean up raw meeting notes into decisions and actions (proposals)
  - draft a project `status_line` from recent logs
  - explain the Next 5
  - summarise a week for the Timo meeting (topics with changes since the last meeting)
- No AI in the capture path: capture must work offline and instantly.
- **One workspace per connection.** An MCP connection is bound to a single workspace when it is set up, and only workspaces with the MCP feature enabled can be bound. There are no cross-workspace tools. The feature is **off by default** in every new workspace.
- **The app never sends data to an AI provider itself.** Content leaves only through an MCP client the user has connected. Sending work-workspace content to an AI provider through an MCP client is permitted (`D-008`, section 14), so the feature may be enabled there like in any other workspace.
- **Stale proposals.** Every proposal that changes an existing row records the row's `version` it was based on. If the row has changed since, the proposal becomes `stale` and can't be accepted blindly: the queue shows the current content, the proposed change and what changed in between, with "apply anyway to current", "edit and apply" or "reject". A proposal targeting a deleted row is rejected automatically with a note. Git is not used for this; the `version` column already gives the same protection without a second storage system.

### 8.1 Access tokens

Every MCP connection and every non-browser API client authenticates with an **access token** that the user creates and can remove. Without a valid token there is no MCP or API access at all.

- **Managed in Settings → Access tokens:** create, name, list, revoke. The list shows name, workspace, permission level, created, expires and last used.
- **The secret is shown once** at creation and stored only as a hash. A lost token is replaced, not recovered.
- **Scope: exactly one workspace per token.** Access to two workspaces means two tokens. The workspace must have the MCP / AI access feature enabled; switching the feature off suspends its tokens.
- **Permission level:**

  | Level | Allows |
  |---|---|
  | `read` | Search and read tools only. No writes of any kind, not even proposals. |
  | `propose` | Everything in `read`, plus write tools whose result goes to the Proposal queue. |
  | `write` | Everything in `propose`, plus direct writes for the individual tools ticked on the token (e.g. only `add_log_entry`). |

- **Feature limits per token:** optionally exclude feature areas, e.g. time journal and billing, people and organizations, budgets and orders. Excluded data is invisible to the token in every tool, including search results.
- **Expiry:** optional end date. An expired token stops working and stays in the list until removed.
- **Never more than its creator:** a token's effective rights are the intersection of its own settings and the creating user's role in that workspace. If the user loses access, the token does too.
- **Revoking takes effect immediately,** including for connections already open.
- **Audit:** every change records the token as well as the user, so history shows "via token: Claude Desktop". A token's own page lists what it has read-accessed by tool and count, and what it has changed.
- **Transport:** stdio MCP reads the token from its launch configuration; HTTP uses a bearer header. Tokens are never accepted in URLs. Repeated failed attempts are rate-limited and logged.
- The trusted auto-apply setting from section 8 is now part of the token (`write` level with ticked tools) rather than a global per-tool switch.

## 9. Architecture

**Recommended stack: TypeScript end-to-end.** One language for server, client, MCP server and schema, and it has the strongest component ecosystem for grids, Gantt and spreadsheets.

| Layer | Choice | Notes |
|---|---|---|
| Frontend | React + Vite, TanStack Router (pinned, `D-027`) and Query | Plain SPA (no SSR needed); later installable as a PWA for Android |
| UI kit | shadcn/ui + Tailwind | Tailwind 3 and shadcn components as copied source, to stay within the approved licences (`D-027`) |
| Grid | AG Grid Community (MIT) | Sort, filter, group and inline edit; row grouping needs Enterprise, so do grouping server-side or with TanStack Table |
| Gantt | SVAR React Gantt (MIT core) | PNG/PDF export is PRO-only, so PDF comes from the app's own print layout (UC29). Fallback: Frappe Gantt (MIT). Avoid Bryntum (paid licence) |
| Raw Markdown view | CodeMirror 6 (MIT) | Source side of the editor toggle; Markdown highlighting, same `[[` and `@` pickers |
| Diff | jsdiff (BSD) | Line and word diff of Markdown text for the history view, computed in the browser from two stored versions |
| Markdown editor | TipTap (MIT) + markdown serializer | Paste images → attachment upload; `[[` entity picker; `@` person picker. Limited to a Markdown subset that round-trips exactly (see data format decision) |
| Spreadsheet | Univer (Apache-2.0 core) | xlsx import/export is Pro-only and needs Univer Server, so convert in-house with SheetJS or ExcelJS. Fallback: Jspreadsheet CE (MIT). Avoid Handsontable (paid licence for commercial use) |
| Server | Node + Hono (or Fastify), Zod validation | REST/JSON; the same Zod schemas are shared with client and MCP |
| ORM | Drizzle (SQLite dialect) | |
| DB | SQLite (better-sqlite3, WAL), one file per workspace, also when hosted | FTS5 behind a search interface: trigram index plus Finnish Snowball stemming (3.3) |
| Auth | Local: single user. Hosted: the app's own login with user name and password, session cookie (section 3) | Auth middleware from day 1, so all routes are already user-scoped |
| MCP | `@modelcontextprotocol/sdk` | Separate package that calls the server API |
| Packaging | Windows: packaged runtime + tray launcher. Linux desktop: same package + systemd user service. Linux Docker: official image | All three are supported targets (3.2) |
| Tests | Vitest (unit), Playwright (E2E) | |
| Lint | Biome | ESLint and Vite 8 install packages outside the approved licences (`D-022`); Vite stays at version 7 until that changes |

Repository layout:
```
valmu/
  apps/web          React SPA
  apps/server       Hono API, rules engine, scheduler, backup/export
  packages/schema   Drizzle tables + Zod types (shared)
  packages/testkit  Isolated instance, seed and data dump for tests and the dev command (12.8); not shipped
  packages/mcp      MCP server
  packages/import   Joplin + Obsidian importers
  packages/i18n     fi.json, en.json (complete in both)
  docs/             this spec, ADRs
  LICENSE           Apache License 2.0 (section 15)
  THIRD-PARTY-NOTICES.md   generated at build from the dependency licences
```

**Data format decision:** the database is the source of truth. Note and log bodies are stored as Markdown text, which keeps them portable and AI-friendly. Relations are never stored inside Markdown; `[[links]]` in text are stored as entity IDs and rendered with the current title.

- **Link syntax in stored Markdown:** `[[project:01HX…|Title when written]]`, `@[person:01HX…|Name]`, and `![[sheet:01HX…]]` for an embedded sheet block. The ID is what resolves; the text after `|` is only a fallback for readers outside the app. The export rewrites links to current titles.
- **Round-trip rule:** the editor supports only what serialises to Markdown and back without change: headings, lists, task lists, tables, code blocks, images, links and the entity links above. A test suite round-trips sample notes (including imported ones) to enforce it.

**Editor: formatted view with a raw Markdown toggle.** The same editor is used for notes, log entries, task bodies, meeting notes and journal pages.

- **Formatted view (default):** WYSIWYG. Markdown typing shortcuts convert as you type (`## `, `- `, `- [ ]`, `1. `, `> `, three backticks, `**bold**`). Pasted Markdown text is converted to formatted content; pasted images become attachments. `[[` and `@` open the pickers, and links show as chips with the current title.
- **Raw view:** the stored Markdown in a plain code editor with Markdown highlighting and line numbers. Toggled per note with a toolbar button and a configurable shortcut; the last used mode is remembered per user.
- Both views edit the same text. Switching keeps the cursor near the same place and does not create a version by itself.
- **Entity links in raw view** appear in stored form (`[[project:01HX…|Title]]`). `[[` and `@` open the same pickers there and insert that form. A hand-typed link whose ID doesn't exist is underlined as an error and saved as plain text, never as a broken relation.
- **Markdown the formatted view doesn't support** (raw HTML, footnotes, anything outside the subset) is never dropped or rewritten. On switching back it appears as a "raw block" showing the source as-is, editable in raw view.
- Sheet blocks appear in raw view as their `![[sheet:…]]` reference; the grid itself is edited only in formatted view.

**Export:** nightly folder tree `Projects/<name>/project.md` (YAML front matter + body), plus `tasks.csv`, `meetings/*.md` and `attachments/`, in a structure Obsidian can open as a read-only archive.

The nightly export covers projects, tasks, notes, meetings and attachments. Extending it to every entity (time entries, invoice batches, issue lists, orders, costs, templates) is low priority; the encrypted backup is the complete copy, and the database is an open format (SQLite).

**Git:** the source code lives in a git repository, and releases are built from tags (12.7). Optionally, the export folder can itself be a local git repository that the nightly export commits to. That gives a line-by-line history of every note and task outside the app, at no cost to the data model. The database remains the source of truth; the git history is a readable second record, not something the app reads back.

## 10. Import and migration

1. **Obsidian vault** (the existing work vault):
   - `Projects/*` → Project
   - `Tasks/*` → Task (front matter maps directly)
   - `Meetings/*` → Meeting
   - `_attachments` → Attachment
2. **Joplin export** (Markdown files, images in `_resources/`):
   - **Folder → status:** `Arkisto` → done, `Tulevat` → Project `next` or Idea, `Jatkuvat` → Area, `Ei toteutettu` → dropped.
   - **Embedded `# Palaverit` sections** → separate Meeting entities.
   - **Growing series notes** (`Timo viikkokatsaus`, `Tuotantopalaveri`) → MeetingSeries + one Meeting per dated heading.
   - **`- [ ]`, bold action items, and *TODO / Testattava / Tilattava* sections** → Task proposals.
   - **Dated `___` blocks** in project notes → Log entries.
   - **`# Kulut` / `# Tilaus` lists with € amounts** → CostLine / OrderLine proposals.
   - **Detection:**
     - **Project numbers** → `budget_id`
     - **Tavi references** → the "Tavi card" custom field
3. **Everything imports as Proposals.** It's reviewed one project at a time with keep / archive / drop for each item, which keeps outdated information out.

## 11. Non-functional requirements

- Capture → saved in < 200 ms locally. Page loads < 300 ms with 10 000 tasks and 5 000 notes.
- **Speed of use:** adding a task with project, priority and due date, or opening a task and changing two fields, takes a practised user 5–10 seconds, by capture line or by the task editor. Both paths are timed in the end-to-end tests with a scripted keyboard sequence, and a change that adds a step to either is treated as a regression.
- The sidebar and Overview stay usable with 30 active projects in one workspace: no more than one click to reach any project that needs attention.
- Works fully offline in local mode.
- Every change goes to the audit log; per-item version history with diff and restore (UC23); undo of the last action.
- Backups are tested by an automatic restore check weekly.
- Accessibility: full keyboard navigation; visible focus; WCAG AA contrast in both light and dark themes.
- **Logs:** `<data dir>/logs`, one JSON line per event, rotated daily, 14 days kept. Docker logs to stdout. Logs never contain note or task content, only IDs.
- **Attachments:** 100 MB per file by default (configurable). Identical files are stored once (by `sha256`). Images get thumbnails; originals are never recompressed.
- **Audit log size:** each version stores the full text of changed text fields (UC23), compressed. Merging autosaves into one version keeps the count low. Settings shows the size per workspace. Entries older than 24 months can be compacted on request (who, when and which fields are kept; old content is dropped). Nothing is compacted automatically.
- **Restore** is available in the UI (Backups & status), not only as an automatic step.
- Security (local): loopback only, `Host`/`Origin` check and per-install token (section 3).
- Security (hosted): HTTPS terminated by Traefik, first sign-in by Authelia, second sign-in by the app's own login (hashed passwords, revocable sessions, rate-limited attempts), per-workspace authorisation on every query, attachment downloads authorised, no secrets in logs.

## 12. Testing and update safety

The goal that outranks all others: **an update never damages or loses user data.** Tests alone can't guarantee that, so the plan has two halves: safeguards built into the updater (12.1), and tests that prove the safeguards and the migrations work (12.2–12.3).

### 12.1 Update safeguards (product behaviour)

Applied to each workspace database separately, every time the app starts with a newer schema version.

1. **Version check.** The schema version is stored in the database. An app that is older than the database refuses to open it and writes nothing (no downgrades).
2. **Snapshot first.** `VACUUM INTO` a `pre-update-<from>-<to>-<timestamp>.db` copy next to the database, verified with `PRAGMA integrity_check`. No snapshot, no migration. Keep the last 10.
3. **Rehearsal on a copy.** The migrations run first on a second copy. Only if the rehearsal passes the checks in step 5 does the real database get migrated.
4. **Atomic migration.** All pending migrations run in one transaction with foreign keys handled per the SQLite table-rebuild procedure. A failure rolls everything back, leaving the old version intact.
5. **Verification after migrating**, before the app accepts any writes:
   - `PRAGMA integrity_check` and `PRAGMA foreign_key_check` return clean
   - row counts per table match the counts before, except where the migration declares a change
   - a content hash over every column the migration did not declare as changed is identical before and after
   - the data invariants (12.3) hold
   - the full-text index is rebuilt and its row count matches the source tables
6. **Automatic restore.** If step 5 fails, the snapshot is restored, the workspace opens read-only on the old data, and the error is shown with the log path. Other workspaces are unaffected.
7. **Migrations are forward-only and immutable.** A released migration file is never edited; CI checks the checksums of released migrations. Corrections are new migrations.
8. Column or table removals are done in two releases: stop using it first, drop it a release later. The snapshot from step 2 means even a drop is recoverable.

### 12.2 Migration tests (run on every commit)

- **Seed generator.** A deterministic script fills a database with every entity type and the awkward cases: `åäö` and emoji, a 23 kB note, empty and null optional fields, soft-deleted rows, tasks in all three container kinds, dependencies, recurring templates with past occurrences, agenda topics carried across several meetings, billed and unbilled time entries with invoice batches, attachments in both storage modes, entity links in Markdown, sheet blocks, audit-log rows.
- **Golden fixture per release.** At each release the seeded database is committed as `fixtures/v<version>.db` together with a canonical JSON dump of its logical content and the stored attachment files it names. Fixtures are never regenerated.
- **Upgrade from every release.** For each fixture: migrate to the current version, then run the full verification from 12.1 step 5. Every past version must upgrade cleanly, both in one jump and release by release.
- **Content comparison.** The migrated database is dumped to canonical JSON and compared to the fixture's dump. Each migration lists the differences it is expected to cause; anything else fails the test.
- **Schema equivalence.** The schema of the oldest fixture migrated to head must be identical to the schema of a freshly created database. This catches drift between the migrations and the table definitions.
- **Interrupted migration.** The process is killed at every statement boundary of each migration (fault injection). After restart the database must be exactly the old version or exactly the new one, and it must pass verification.
- **Failed verification path.** A deliberately broken migration (drops rows) must trigger the automatic restore and leave the data byte-identical to the snapshot.
- **Idempotence and downgrade guard.** Running the migrator twice changes nothing. An older build pointed at a newer database refuses to start and leaves the file untouched (hash unchanged).
- **Multiple workspaces.** Three workspace files where one fails to migrate: the other two upgrade, the failed one is restored and read-only.
- **Size.** The same suite on a generated database with 10 000 tasks, 5 000 notes and 2 000 attachments, with a time limit, so a slow migration is noticed before it runs on real data.

### 12.3 Data invariants

One shared module, used by the migration tests, by the updater (12.1 step 5), and by a nightly health check in the running app that reports to the Overview.

- every task, note (except journal), issue list, order line and cost line has an existing container
- no foreign key points to a missing row
- every entity link inside Markdown (`[[type:id|…]]`) resolves to a row (live or soft-deleted)
- for every invoice batch, hours and amount equal the sum of its time entries; billed entries have a batch; the unbilled view equals "billable and no batch"
- every copied attachment has a file whose `sha256` matches; every referenced attachment path is reported if missing
- a subtask's parent exists, is in the same container, and is not itself a subtask
- every tag link points to an existing tag and item; every reminder points to an existing task
- at most one Inbox container per workspace; every meeting outcome row points to a topic and a meeting of the same series
- full-text index row count equals the indexed tables

### 12.4 Backup, restore and durability tests

- **Backup under load:** take the nightly backup while a script writes continuously; the copy must pass `integrity_check` and the invariants.
- **Restore:** restore a backup into an empty install; canonical dump equals the dump taken at backup time; attachments present and hash-verified.
- **Crash during writes:** kill the server mid-write in a loop (several hundred iterations); after each restart `integrity_check` is clean, the invariants hold, and every write the API acknowledged is present.
- **Export:** the Markdown/JSON export of the seeded database is read back by a parser and compared with the canonical dump (titles, bodies, relations, amounts, hours).
- The weekly automatic restore check (section 11) runs the same restore routine against the real backups.

### 12.5 Other development tests

| Level | Tool | What it covers |
|---|---|---|
| Unit | Vitest | Capture parser (tokens, Finnish dates such as `pe`, `ens viikolla`, `vko 9`, `15.11.`, with a fixed clock, year change and week 53). Recurrence (n-th weekday, first working day, public holidays, daylight-saving changes). Next 5 ordering and reasons. Limits and staleness. Rate defaults and amount calculation per entry kind in time entries. |
| Property-based | fast-check, or the repository's own seeded generator (`D-037`) | Markdown → editor → Markdown returns the same text for generated documents within the supported subset. Parser never throws on arbitrary input. |
| API / integration | Vitest against a real temporary SQLite file | Every endpoint with valid and invalid input. Optimistic locking conflict. Soft delete and undo. Audit log written for every change. Billed rows reject edits. Workspace isolation: a request in one workspace can never read or write another. Loopback, `Host`/`Origin` and token checks. |
| MCP | Vitest | Invalid input fails with an error and writes nothing. Writes land in the Proposal queue unless auto-apply is set. |
| Sign-in (v0.2) | Vitest + Playwright | With `VALMU_AUTH=password`: no session → every route except login answers 401; wrong password, unknown user and a used setup code are refused with the same message; attempts are rate-limited; a revoked or expired session stops working at once. The app refuses to start on a non-loopback address with `VALMU_AUTH=none`. Identity headers such as `Remote-User` are ignored. No password or session secret in the database in plain text, in logs or in backups (marker scan). |
| Access tokens | Vitest | No token, wrong token, expired and revoked token are all refused. A `read` token fails every write tool and creates no proposal. A `propose` token can't write directly. A `write` token writes directly only with its ticked tools. A token for one workspace can't reach another by any tool or parameter. Excluded features don't appear in any tool result or in search. Revoking cuts an open connection. The secret is not in the database, logs or backups (marker scan). Changes carry the token in the audit log. |
| End-to-end | Playwright | The MVP acceptance day as one scripted scenario. Keyboard-only run of capture and task grid. Workspace switch shows no data from the other workspace. Mark rows billed and check the unbilled view. |
| Update end-to-end | Playwright | Start the previous release on its fixture, make changes through the UI, stop, start the new build on the same files, and check that the UI shows the same data, including the changes. |
| Feature toggles | Vitest + Playwright | For each optional feature: disabled → no navigation entry, tab, widget, capture token or MCP tool, and its routes answer "feature disabled". Disable with data, re-enable → data unchanged (canonical dump equal). Invariants and migrations pass with any combination of toggles. |
| Workspaces | Vitest + Playwright | Create, rename, reorder and archive workspaces; no name or count is assumed anywhere (suite runs with 1 and with 5 workspaces with arbitrary names, including `åäö` and spaces). |
| Platforms | CI matrix | All suites, including migrations and crash tests, run on Windows, Linux, and inside the Docker image. A workspace folder created on each platform is opened on the other two and passes verification. Path handling: spaces, `åäö`, long paths, case differences, relocated file roots. |
| Dates and money | Vitest | Server time zone set to UTC, Helsinki and Los Angeles gives identical due lists, recurrences and week numbers. Daylight-saving days. Row and batch totals in cents for awkward durations and rates; batch total always equals the sum of rows. Duration and decimal-comma parsing. |
| Search | Vitest | A fixed list of Finnish word pairs (inflections, consonant gradation, compounds, part numbers) that must find each other, and pairs that must not. |
| Purge | Vitest | After a purge the content is absent from the row, audit log, search index and attachment store (file scan for a marker string); the tombstone exists; a referenced Person is anonymised; invariants hold. |
| Timer | Vitest + Playwright | Survives a server restart; one per user; stop creates one entry with the right minutes; over-10-hour flag. |
| Single instance / tabs | Integration | A second server process exits without touching the files. A change in one tab appears in another. A stale edit is rejected and nothing is lost. |
| Offline queue (v0.4) | Playwright | Capture and tick offline, reconnect: each item arrives exactly once, also when the send is repeated. |
| Backup encryption | Vitest | An encrypted backup restores with the passphrase and fails cleanly without it; no plain-text marker string in the backup file. After a change or reset of the passphrase, new backups open with the new one only and old backups with the old one. |
| Editor toggle | Vitest + Playwright | Formatted → raw → formatted leaves the stored text byte-identical for the sample notes and for generated documents. Unsupported Markdown survives as a raw block. A hand-typed link with an unknown ID is not saved as a relation. Picker in raw view inserts the stored link form. Toggling alone creates no version. A 23 kB note toggles without noticeable delay. |
| Version history | Vitest + Playwright | Autosaves within the merge window give one version; a pause, close or another user starts a new one. Replaying the history reproduces every stored version exactly. Restore creates a new version equal to the chosen one and leaves older ones untouched. Diff of known text pairs (including `åäö`, tables, code blocks) matches expected output. History survives a migration (part of the golden fixtures). Purge removes history content. |
| Tags, subtasks, ordering | Vitest + Playwright | Merge two tags keeps every link once. A subtask can't get a subtask or leave its parent's container. Parent completion prompt. Manual order survives re-sorting, moving between sections and a migration; many reorders in one spot still give a stable order. |
| Saved views | Vitest + Playwright | A view reproduces the same rows after reload. Built-in views reset to default. A filter on a deleted project, tag or person shows the warning. |
| Reminders and summary | Vitest | Fixed clock: relative reminders fire at the right local time across daylight-saving changes and with the server in another time zone. Reminders due while the server was stopped appear at start, once. Snooze. Summary content matches the data; working days and holidays respected. |
| Trash | Vitest + Playwright | Restore returns an item to its place with history intact. Restoring into a deleted project offers the two choices. Restoring a project restores what was deleted with it and nothing else. |
| Print layouts | Playwright | Each layout renders in print media at A4 without clipped columns, in light theme even when the app is dark; the Gantt splits across pages. |
| Themes | Playwright + the repository's own contrast and colour audit (`D-027`) | Screenshot comparison of every main screen in light and dark. Automated contrast check in both. No element with a hard-coded colour. |
| Languages | Vitest + Playwright | Every key present in `fi` and `en`; no unused keys. The acceptance scenario runs in both languages. Long strings don't break layouts. Capture parses Finnish and English date words under either UI language. History summaries change language with the viewer. |
| Shortcuts | Vitest + Playwright | No default binding is browser-reserved or duplicated. Single-key shortcuts don't fire while typing. A rebound key works and the help overlay shows it. |
| Importers (v0.2) | Vitest | A small sample vault and Joplin export with the known patterns; result is proposals only, and importing twice creates no duplicates. |

### 12.6 Release routine

1. All suites green, including the upgrade from every fixture and the packaged-build smoke test (12.8).
2. Run the new build against a **copy of the real workspace databases** and read the verification report.
3. Commit the new golden fixture and record the checksums of the new migrations.
4. Install. The updater repeats snapshot, rehearsal and verification on the live files (12.1).
5. The owner goes through the confirmation checklist of 12.8. It confirms the result; it is not where defects are expected to be found.
6. Keep the previous build installable until the new one has run for a week.

### 12.7 Delivery and rollback

- **Source and versions:** git repository, semantic versioning. A release is a git tag; CI builds every artefact from the tag and runs all suites on the three platforms first.
- **Artefacts:** Windows zip with launcher (a folder with the unmodified `node.exe`, the app as plain JavaScript and the prebuilt native SQLite module, `D-020`), Linux tarball, Docker image tagged with the exact version (deployments pin a version, never `latest`). Each release has a changelog that lists its migrations.
- **Installing is manual.** There is no auto-update and the app does not call out to check for one. Each version is unpacked into its own folder (`app/<version>`), and the launcher or service points at the current one. The previous version stays on disk.
- **Rollback** = point the launcher back to the previous folder (or the previous image tag) **and** restore the pre-update snapshot from Backups & status, because an older build won't open a newer database. Changes made after the update are lost in a rollback; the restore dialog states the snapshot's time.
- The update end-to-end test (12.5) also covers this path: update, roll back, verify the data equals the snapshot.

### 12.8 Agent-run development loop

Development is done mostly by AI agents. An agent must be able to change the code, run the app, see the result, find the cause of a failure and fix it **without a person in the loop**. Manual testing by the owner confirms that the result is what was wanted; it is not a step that finds whether the code works (`D-019`).

| Requirement | What it means |
|---|---|
| One command checks everything | A single `check` command runs type check, lint, licence check, unit, API, migration and end-to-end suites headless. Exit code 0 means pass. It prints a short summary and writes a machine-readable report (JSON) with every failed test and the path of its artefacts. Narrower commands exist per suite and per test file. |
| No person, display or network needed | Every suite runs in a plain terminal. Browsers run headless. No test calls the internet, a real OneDrive, a real proxy, a real keystore or a real notification service. |
| Isolated instance | Tests and the agent's own trial runs start the app with a temporary data directory, a free port and seeded data. A development build refuses to start on the real data directory unless `VALMU_ALLOW_REAL_DATA=1` is set, and no test sets it. |
| Deterministic | Seed data comes from the seed generator (12.2) with a fixed seed. The clock is injected; tests set it. No fixed-time waits: tests wait for a state. A test that fails one run in many is a defect with its own task, not something to re-run. |
| Readable failures | A failed end-to-end test leaves a screenshot, a Playwright trace, the browser console, the server log and a canonical dump of the database in `test-results/`. An uncaught browser error or a server error log line fails the test even when the assertions pass. |
| The UI can be driven and read | Every interactive element is reachable by role and accessible name, or by a stable `data-testid`. The same property serves keyboard and screen-reader use (section 11). Screens have screenshot baselines in light and dark (12.5); a change to a baseline is committed with the change that caused it and named in the task's Log. |
| The running app can be inspected | `GET /api/health` reports version, schema version, data directory and whether the invariants hold. A `dev` command starts server and client with seed data and prints the URL, so an agent can open the page in a browser tool, click through a flow and read console and network. |
| Operating-system parts have stand-ins | Notifications, the tray launcher, the keystore, file roots (OneDrive) and the clock sit behind interfaces. Tests use a fake of each: a temporary folder as the OneDrive root, an in-memory keystore, a recording notifier. The real implementations get a thin smoke test on their own platform. |
| The packaged build is tested by a script | A script builds the package, starts it in an environment with no Node.js on the path (container on Linux, a clean environment on Windows), opens the app over HTTP, writes and reads one item, and stops it. Rollback (12.7) is covered the same way. |
| Requirements map to checks | Each use case in section 4 and each rule in sections 7 and 12.3 has at least one automated test that names it in its title (for example `UC12`, or the text of the invariant). A task criterion's *How to check* is a command, unless the row is marked for the owner. An agent does not mark a criterion met without running that check in the same session. |
| Speed | The unit and API suites finish in under 2 minutes and the full `check` in under 15 minutes on the development PC, so that an agent can run it after every change. |

**What stays manual** is a fixed, short list. Everything else has an automated check.

| Manual confirmation | Why it cannot be automated here | Automated stand-in |
|---|---|---|
| The packaged build starts on the work laptop | The laptop's security software and policies are not reproducible | Packaged-build smoke test in a clean environment |
| Look and feel: the screens are pleasant and clear | A judgement | Screenshot baselines, contrast check |
| The 5–10 second add and edit (section 11) feels right in real use | Depends on a practised person | Scripted keyboard sequences with a step count |
| Referenced files open from the real OneDrive folder | Needs the owner's account | Temporary folder as the file root |
| Sign-in through the real Traefik and Authelia | Needs the owner's server | Sign-in suite against the app alone |
| Install on the phone, notifications on the real device | Needs the device | Playwright with a phone viewport; recording notifier |
| A printed page looks right on paper | Needs a printer | Print-media rendering test (12.5) |

Each release produces this list as an **owner confirmation checklist** with the items that the release touches (12.6). A defect found during confirmation gets a test that would have caught it before it is fixed.

## 13. Roadmap

**MVP (v0.1) — replaces the Obsidian vault for daily work**
- Projects, Areas, Inbox container, Tasks (grid with saved views, inline edit, bulk edit), Sites
- Task dependencies and blockers; recurring tasks
- Custom fields and links (UC33)
- Quick capture with tokens and pickers; pasting several lines gives one task per line; command palette
- Notes and Log entries (formatted editor with raw Markdown toggle, `[[` and `@` pickers), Journal
- Attachments: copy mode (pasted images, dropped files) and by reference to OneDrive paths; Files tab
- Asset hierarchy (UC10)
- Meetings + MeetingSeries + agenda backlog (UC5)
- Overview with rule-based Next 5 and site widgets
- Folder tree with type filter, pins, attention signals and roll-up badges; Overview project table (UC30)
- Task editor dialog and one-click list edits (section 6)
- Top bar, short navigation with icons, breadcrumb with back, create dialogs, empty states and icons (section 6, `D-074`)
- Settings in sections, grouped by what a setting applies to (section 6, `D-076`)
- Standalone and linked notes and meetings, note ↔ meeting and project ↔ area switches, turn into project, action items to tasks (UC31)
- Site per task, grouping and filtering by site, editable locations under sites (UC32)
- Tags, subtasks (one level), manual ordering, saved views with the built-in set (UC24–UC26)
- Deadline reminders and daily summary (UC27)
- Trash screen with restore (UC28)
- Print to PDF for notes, task lists, meeting notes and project status (UC29)
- Light and dark theme; Finnish and English; shortcut map with help overlay and rebinding (6.1, 6.2)
- Basic calendar: month and week views with ISO week numbers showing task due dates; click a task to open it (UC21)
- People and Organizations
- Full-text search; audit log; nightly backup and Markdown export
- Version history panel with diff against the previous version and restore (UC23)
- No importer yet: active projects and open tasks are entered by hand; the vault stays as a read-only archive until v0.2
- Update safeguards and migration test suite (12.1–12.3) from the first release: snapshot, rehearsal, verification, automatic restore, seed generator, first golden fixture
- User-defined workspaces: one database per workspace, switcher, accent colour, feature toggles (3.1). Cheap now, painful to retrofit.
- Runs on Windows and Linux desktop, with the Docker image built and tested in CI from the start (3.2)
- Agent-run development loop (12.8) from the first commit of code
- Foundations from 3.3: instance database, date/time and money rules, Finnish search, single-instance lock, live refresh between tabs, encrypted backups, logs, Backups & status screen
- **Acceptance:** a day of work (capture 10 tasks, run a Timo meeting with carried-over topics, log a commissioning day with screenshots, prepare a Koivujärvi visit list) without opening Obsidian, and no task can end up without a container.

**v0.2**
- Issue lists (UC3, UC4) with bulk status and print to PDF
- Proposal queue, then the Obsidian and Joplin importers (both import as Proposals)
- MCP server with user-managed access tokens (8.1)
- Time journal: hours, km and expense entries, unbilled view, invoice batches with invoice number, and the timer (UC20); combined "Today" view
- The app's own login for the personal Docker instance (user name and password, behind Authelia), with the installable PWA for the phone (section 3) and a layout for phone width (`D-049`)
- Calendar extended: agenda view, start dates, milestones, meetings, recurring occurrences, issue deadlines and review dates; drag to reschedule; click a day to capture; filters; `.ics` export (UC21)
- Project templates and task sections (UC22)
- Purge action and Person anonymisation (3.3)
- Version history extended: compare any two versions, change feed per project and area (UC23)

**v0.3**
- Schedule items + Gantt with print to PDF (UC9)
- Budgets, cost lines, order lines, investment plan (UC7, UC8)
- Ideas backlog with promote flows (UC15)
- Weekly review wizard

**v0.4+**
- Sheet blocks and xlsx import/export (UC16)
- ICS calendar feed and the offline capture queue on the phone
- Push notifications for reminders on the phone
- Low-priority exports: CSV / xlsx of grids and the time specification, Excel issue list, PNG of the Gantt, nightly export extended to every entity
- Time journal extras: printable time specification, monthly summary (UC20)
- Optional single sign-on (identity headers from the proxy, or OIDC), and multi-user roles
- AI meeting cleanup and status-line drafting
- Kanban mode of the Tasks screen and of saved views (`D-031`)
- Call orders on the People & organizations screen (`D-039`)
- A journal line that is also a log entry of a project; reference notes pinned to an area (`D-049`)
- Opening a backup read-only to copy single items out; a switch for backup encryption; the weekly automatic restore check (`D-050`)

## 14. Decisions and open questions

Decisions and open questions are kept outside this document, so that it states only current fact:

- [DECISIONS.md](DECISIONS.md): every decision with its reason. `D-001`–`D-010` answer the ten questions of the earlier drafts and their two follow-ups.
- [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md): what is still open. At present nothing is open.

## 15. Ownership and licence

- **Owner:** aharjajarvi, privately. The app is made in spare time with the owner's own equipment and resources, and all rights to the code, design and this specification belong to the owner.
- To keep that unambiguous, development (code, builds, AI-assisted work) happens on the owner's own time, machines and accounts, never on employer equipment or during working hours. Using the finished app at work is use of a privately owned tool and transfers no rights.
- **User data belongs to whoever entered it.** Content in the work workspace is the employer's information; the app's ownership gives no claim to it, and the one-file-per-workspace design lets it be handed over or removed cleanly.
- **`LICENSE`:** the Apache License, Version 2.0, the text from apache.org unchanged (`D-083`). The copyright line, with the owner's name, is in `README.md`.
- **`THIRD-PARTY-NOTICES.md`:** generated at build time from the licences of all bundled dependencies (MIT, Apache-2.0, BSD) and shipped with every release. The build fails if a dependency with a licence outside the approved list is added. The list is exactly MIT, Apache-2.0, ISC, BSD-2-Clause and BSD-3-Clause, and it covers development dependencies too (`D-022`).
- Before anyone else uses a hosted instance, the terms of that use (who operates it, who may access it, support, what happens to the data when it ends) are written down separately.
