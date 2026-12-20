# Document index

> **Purpose:** every document and when to read it.
> **Update when:** a document is added, split, moved or archived.

| Document | What it holds | Read when |
|---|---|---|
| [`../AGENTS.md`](../AGENTS.md) | Rules for agents: read order, IDs, value sets, update protocol, style | Every cold start |
| [`../CLAUDE.md`](../CLAUDE.md) | Claude Code specifics and subagent rules | Every cold start in Claude Code |
| [`../README.md`](../README.md) | What the project is, for a person | First visit |
| [`STATUS.md`](STATUS.md) | Where the project stands, the owner's next steps, the agent queue | Every cold start |
| [`TASKS.md`](TASKS.md) | Index of all tasks | Picking a task |
| [`tasks/`](tasks/) | One file per task | Only the task you are doing |
| [`SPEC.md`](SPEC.md) | The specification. **Length rule:** exempt — one normative document | The sections a task cites |
| [`DECISIONS.md`](DECISIONS.md) | Decisions `D-###` with reasons. **Length rule:** exempt | Before reversing or questioning a choice |
| [`OPEN_QUESTIONS.md`](OPEN_QUESTIONS.md) | Open and answered questions `Q-##` | When a task is blocked on one, or you would otherwise guess |
| [`FORMATS.md`](FORMATS.md) | Format of task files, `STATUS.md` and the registers | Before editing any of them |
| [`ENVIRONMENT.md`](ENVIRONMENT.md) | Build, run and test commands | Before running anything |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed, by date. **Length rule:** exempt | Catching up |
| [`../design/mockups/`](../design/mockups/) | Source of the UI mockup (spec § 6.3) | UI work, together with the canvas link in the spec |
| [`../LICENSE`](../LICENSE) | The Apache License 2.0 | Adding a dependency or sharing the code |
| [`viewer.html`](viewer.html) | Documentation viewer: every document with its links, search, task board, agent queue, open rows, questions, decisions, recent commits, link check, release progress per version of spec § 13 and feature progress per use case, spec section and optional feature. Reads `viewer-data.js` (untracked, written by `tasklint generate` and `tasklint viewer`) or a folder picked in Edge or Chrome (`D-069`) | Browsing the documentation or checking progress |
