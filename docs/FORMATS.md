# Document formats

> **Purpose:** the format of the task files, `STATUS.md`, `OPEN_QUESTIONS.md` and the registers.
> **Audience:** agents. Read § 1 before you edit a task file; §§ 2–3 before you edit `STATUS.md`, `OPEN_QUESTIONS.md` or a register.
> **Update when:** a format rule changes. Record a `D-###` first.

The `lint` command checks the rules of § 1 and of `AGENTS.md` § 5 ([`ENVIRONMENT.md`](ENVIRONMENT.md) § Task files). Its rule list is [`tools/tasklint/src/rules.ts`](../tools/tasklint/src/rules.ts).

## 1. Task files

`docs/tasks/<ID>.md`. [`T-003`](tasks/T-003.md) is a worked example.

```markdown
---
id: T-027
title: "Imperative title, in double quotes"
status: todo                # AGENTS.md § 5
owner: aharjajarvi          # AGENTS.md § 5 People
updated: 2026-11-12         # the day of the last edit
blocked_by: []              # task IDs or Q-## this task cannot START without
priority: must              # must | should | later
spec: ["UC20", "§ 12.1"]    # what in the spec this task implements
files:                      # descriptive label: repo-relative path, which must exist
  Capture parser: packages/core/src/capture.ts
# closed: 2026-11-30        # only when status is done or dropped
---

# `T-027` — Imperative title, in double quotes

## Goal

Why this task exists, in 3–6 lines.

Out of scope: what a reader could expect here, and which task has it instead.

## Open

| ID | Step | For | Who | Needs |
|---|---|---|---|---|
| O1 | The next concrete step | C1 | agent | — |
| Q-14 | The question, for a person to answer | C2 | human | — |

## Acceptance

| ID | Criterion | How to check | State | Evidence |
|---|---|---|---|---|
| C1 | What must be true | What to run or read, and what result passes | open | — |

## Traps

| ID | False pass | Affects | Guard |
|---|---|---|---|
| T1 | How a check can pass while the criterion is not met | C1 | What prevents it |

## Design

What to build and how, as current fact.

## Log

### L1

2026-11-12 · change · agent

Task created.
```

| Part | Rule |
|---|---|
| Frontmatter | Values only, no sentences. `blocked_by` means "cannot start"; a dependency that gates one criterion goes in that Open row's `Needs`. Do not write `blocks`. `title` is in double quotes. Every `files` path exists; leave `files` out while there are none. |
| `spec` | Required. Use cases as `UC##`, sections as `§ n.n`. A tooling task that implements no requirement writes `[]` and says why in *Goal*. |
| Heading | Exactly ``# `<id>` — <title>``. |
| `## Goal` | Required. 3–6 lines, then one last paragraph that starts `Out of scope:`; it may wrap over several lines (`D-021`). |
| `## Open` | Required, and **the only list of remaining work**. Zero rows means the task is ready to close. Row IDs `O1`, `O2`…; a question that gates a criterion is a row whose ID is its `Q-##`, `Who: human`. `For` names at least one criterion. `Needs` is `—` or what the step waits for, with task IDs in backticks. When a step is done, delete its row and log it. |
| `## Acceptance` | Required. Row IDs `C1`, `C2`…. *How to check* is reproducible: it names the [`ENVIRONMENT.md`](ENVIRONMENT.md) section, never a copied command. *Evidence* is `—` or `L#` entries, files, commit hashes. |
| `## Traps` | Optional. `Affects` names criteria. `Guard` is what prevents the false pass. |
| `## Design` | Optional. `###` subsections are allowed here and nowhere else above the Log. |
| `## Log` | Required. One `### L#` entry each, numbered from `L1`, **oldest first, append-only**: once committed, an entry is never edited or deleted. The first line is `<date> · <type> · <author>`; a `correction` adds `· corrects L#`. |
| Everywhere | No `~~`. Above the Log there are no dates and no "Updated …" paragraphs: edit the text so it states current fact, and log what changed. An `O`, `C`, `T` or `L` number is never reused in a file. |

## 2. `STATUS.md` and `OPEN_QUESTIONS.md`

**`STATUS.md`** — these sections, in this order, and no others:

| Section | Content | Rule |
|---|---|---|
| (header) | The header block, then `**Updated:** <date>` | Nothing else on the Updated line |
| `## Summary` | Where the project stands, as current fact | At most five lines of prose |
| `## Do next` | The owner's next steps: questions, decisions, checks on a machine | Table `# \| Task \| Who \| Next step \| Needs`, at most six rows, *Who* is `human` |
| `## Agent queue` | Agent rows that can start now, `must` first | Table `Task \| Row \| Step` |
| `## Known broken` | Verified defects, each with a task | Table `Defect \| Where \| Task`. Work not yet done is not a defect |

At most 6 000 characters. State current fact: no "now", "since", "found", "still".

**`OPEN_QUESTIONS.md`** — an *Open* section with one entry per question, then the *Answered* table:

```markdown
### Q-14 — The question in one line

- **Asked:** 2026-11-12, by agent, for `T-027`
- **Why it matters:** what cannot be decided without it
- **Options:** A … / B …
- **Default until answered:** what the code does meanwhile, or "none, blocks `T-027`"
```

An answered question becomes one row `| Q-14 | Question | Answer | D-### | Date |` in *Answered*, and its entry is removed from *Open*.

## 3. Registers

| File | Format |
|---|---|
| [`TASKS.md`](TASKS.md) | One table `ID \| Title \| Status \| Priority \| Spec \| Blocked by`, one row per task file. Written by the `generate` command, not by hand (`D-021`). *Spec* is the full `spec` list of the frontmatter. Open tasks first: by priority, then by status (`in-progress`, `todo`, `review`, `blocked`), then newest ID first. Then closed tasks, most recently closed first |
| [`DECISIONS.md`](DECISIONS.md) | An index table, then one `### D-### — Title` entry each: a field line `<date> · <status> · <who decided>`, then **Decision**, **Why**, and **Changes** (which documents it edited). Status is `accepted` or `superseded by D-###`. Append-only; a changed decision is a new entry |
| [`CHANGELOG.md`](CHANGELOG.md) | Newest first. `## <date>` headings, one line per change, naming task IDs |
| [`INDEX.md`](INDEX.md) | One table `Document \| What it holds \| Read when` |

Above 1 500 lines, `DECISIONS.md` and `CHANGELOG.md` move their oldest entries to `docs/archive/<NAME>-<range>.md`, and the archive file gets a row in `INDEX.md`.
