---
name: coordinate
description: Run this repository as a coordinator - take the rows of the STATUS.md agent queue, start one subagent per task in its own worktree, verify each branch alone under the check lock, merge it with the owner's OK, write the shared documents, and list the questions and findings for the owner at the end. Use when the user asks to coordinate, orchestrate, run agents on the open tasks, or "work through the backlog".
---

# Coordinator run

The rules are [`AGENTS.md`](../../../AGENTS.md), [`CLAUDE.md`](../../../CLAUDE.md) § Subagents and
[`D-075`](../../../docs/DECISIONS.md). This file is the procedure. Commands are in
[`ENVIRONMENT.md`](../../../docs/ENVIRONMENT.md); this file names their sections and does not copy them, except the
coordinator's own steps.

The coordinator's context is the limit of a run. It holds the queue, the ledger, the agents' reports and the
summaries of [`verify.sh`](verify.sh). It does not hold check logs, task Design or Log sections, whole diffs or long
tool output.

## 1. Start

| # | Step |
|---|---|
| 1 | `ENVIRONMENT.md` § Starting work: `git status` clean, `git fetch github`, `git merge --ff-only github/main`. `git worktree list`: a worktree left by an earlier run is cleaned up (§ 4 step 8) or listed in the ledger with the reason it stays |
| 2 | Read [`STATUS.md`](../../../docs/STATUS.md) and [`TASKS.md`](../../../docs/TASKS.md). For a candidate task read only its frontmatter and its `## Open` table |
| 3 | Ask the owner once, in chat: may this run merge verified branches into `main` and commit the shared documents, without a question per merge? Never push in either case. Write the answer with the owner's words in the ledger's *Merge* line. Without a yes, each merge in § 4 waits for the owner's yes to that merge ([`AGENTS.md`](../../../AGENTS.md) § 6: commit only when the owner asks) |
| 4 | Create the ledger `.claude/runs/<yyyy-mm-dd>-<n>.md` (ignored by git) from § 6. A session started by a hand-off reads that ledger instead, adds 1 to its *Session*, and goes on from § 2 |

## 2. The queue

Take the rows of the *Agent queue* of [`STATUS.md`](../../../docs/STATUS.md), in its order: every `must` row before
any `should` row. *Do next* is the owner's list: take nothing from it. Leave out a row whose task is `blocked`, a
row whose `Needs` names an unfinished task or an unanswered `Q-##` without a coded default, and any `later` task.
A `later` task is queued only when the user names it in chat in this run; write their words in the ledger's
*Overrides*. Only the owner changes a priority.

| Class | The row | Runs |
|---|---|---|
| code | Code, tests, its task file | An agent in a worktree; at most 3 agents at a time |
| review | Only reads or confirms work | An agent that did not write the work, in a worktree |
| ci | Reads a GitHub Actions run | The coordinator, read only (`ENVIRONMENT.md` § Package, CI), after the owner says the push is done |
| human | `Who: human`, a machine other than this PC, the owner's decision | Not queued; it goes to the § 7 report |

Two tasks run at the same time only when all of these hold:

| Rule | Why |
|---|---|
| Their `files` do not overlap. Each agent edits only its own `docs/tasks/<ID>.md`, so `docs/` does not count | Two agents overwrite each other's work |
| At most one of them adds a migration. Its brief names the number: the next free workspace and instance migration numbers are in `STATUS.md` § Agent queue | Migration numbers must be continuous |
| At most one of them changes a screenshot baseline (`e2e/*-snapshots/`); a task that changes the shell or the sidebar changes them all | The baselines are compared with no tolerance |
| Their `i18n` keys have different prefixes; the brief names each prefix | `fi.json` and `en.json` conflict in the same lines |

A row whose `Needs` is a `Q-##` with a coded default is queued: the agent builds the default and the task keeps the
`Who: human` row "confirm the default of `Q-##`" (`AGENTS.md` § 6).

## 3. Start an agent

Agent tool: `subagent_type: general-purpose`, `isolation: worktree`, `model: opus`, run in the background. Before
the first agent, note `git rev-parse HEAD` of `main` as the run's *Base*. The brief:

```
Task <ID>: docs/tasks/<ID>.md. Do Open rows <O#, …>.
Read AGENTS.md and CLAUDE.md § Subagents first; follow them.
Your worktree is <path>. First make your branch contain main: git -C <path> merge <main hash>.
  Then, from the worktree root with the PowerShell tool: npm ci, and npm --prefix tools/tasklint ci.
  Never `npm --prefix <absolute path> install`.
Files you own: <list>. Parallel agents own: <task: files>. i18n key prefix: <prefix>.
Migration: <workspace|instance> number <n> | none; add no other migration.
Screenshot baselines: <may change e2e/<spec>.ts-snapshots/ | do not change any>.
Do not edit STATUS.md, TASKS.md, CHANGELOG.md, DECISIONS.md, OPEN_QUESTIONS.md, INDEX.md or SPEC.md; propose instead.
  Assign no T-, Q- or D- number.
The full check runs only under the check lock, one at a time on this PC:
  run, from the repository root, `bash .claude/skills/coordinate/verify.sh <your worktree> <your worktree>/test-results-verify.log`
  in the background and wait for it; narrower suites (ENVIRONMENT.md § Test) need no lock.
Break each guard you add and show that its test fails. State only what you ran.
A test that fails only on the slow CI runner is a timing defect in the app: find the cause with a delayed server
  answer (lateAnswers, lateCloseEvents), not a longer limit.
A licence text or a quoted fact comes from a file or a fetched original, never from memory.
When a step needs a person or a decision: log a `blocker` entry, keep its Open row, report a proposed question
  with its options and a coded default, and go on with the other rows.
A bug or gap outside your rows: do not fix it; log it in your task's Log with its evidence and report it as a finding.
Do not add criteria to your task; a new criterion is a finding. The priority of a task is not yours to change.
No `cd`: absolute paths, or `git -C <path>`. Scratch files go inside your worktree, never in %TEMP%.
Before the final check: git -C <path> merge main, so the check on your branch is the check of the merge.
Commit on your branch, with the attribution line; no push. Report in at most 30 lines, in this form:
  status: done | partial | blocked
  rows done: O# …   criteria met: C# (L#) …
  commits: <hash> <subject> …
  branch: <name>, contains main at <hash>
  check: exit <code>, <suite counts> (from verify.sh), tasklint lint: <errors>
  proposed questions: <one line each: question, options, default, the task and criterion it blocks>
  proposed decisions: <one line each>
  findings: <one line each: what, evidence (L#, file, test), and the task it belongs to or "new task">
  claims to verify: <file, test or fact the report relies on>
```

Write the agent's name, task, rows and start time in the ledger. Then wait for its notification: do not read its
output file and do not poll it.

## 4. When an agent reports

| # | Step |
|---|---|
| 1 | Check each *claim to verify* with one `Grep` or one read-only command, not by reading whole files. Never pass a claim on unchecked ([`CLAUDE.md`](../../../CLAUDE.md) § Subagents) |
| 2 | `git -C <worktree> status --short` is empty, and `git merge-base --is-ancestor main <branch>` passes. If `main` moved, ask the agent with SendMessage to merge `main` and run its check again |
| 3 | Verify the branch: `bash .claude/skills/coordinate/verify.sh <worktree> .claude/runs/logs/<ID>-check.log`, in the background, when no agent's check runs. Read only its summary. A failure: read the failure lines it printed, then send the agent the failure with SendMessage, or start a fix agent on the task. A run that fails while the PC is loaded is repeated alone before it counts |
| 4 | Merge, with the ledger's *Merge* yes or the owner's yes to this merge: `git merge --ff-only <branch>` on `main`. It fails only when `main` moved: go back to step 2 |
| 5 | Shared documents, on `main`, written by the coordinator (`AGENTS.md` § 6, `docs/FORMATS.md` §§ 2–3): `npm --prefix tools/tasklint run next-id` gives each new `Q-##` and `D-###`; read about 40 lines around where each new entry goes, never all of `DECISIONS.md` or `CHANGELOG.md`. Then `STATUS.md` (*Summary*, *Do next*, *Agent queue*, *Known broken*, the check counts and time of the summary), one `CHANGELOG.md` line, the spec when a decision changes a requirement, `generate`, then `lint` with 0 errors. Keep each file's line endings. One commit `<IDs>: <what shipped>` with the attribution line. No push |
| 6 | Each finding: check its evidence as in step 1, then add a row to the ledger's *Findings* table with the task it belongs to. Write no task or row yet; § 7 proposes them. A verified defect in shipped code also gets a *Known broken* row in `STATUS.md` that names its task, or "proposed" |
| 7 | Each time the run waits for a person: a *Stops* row in the ledger |
| 8 | Clean up: the worktree is clean and its branch is in `main` (`git branch --merged main`). Then `git worktree remove -f -f <path>`; then delete the `node_modules` folder it leaves with `cmd /c rmdir /s /q "<path>"` (it does not follow junctions; never `rm -rf` or `Remove-Item -Recurse` there); then `git branch -d <branch>` and `git worktree prune` |
| 9 | Ledger: the cycle's outcome, one row. Then start the next task from the queue |

Two agents that report close together are verified one after the other, merged in order, and may share one
documents commit.

What the coordinator sees itself, in a check, a CI run or a coordinator step, is a finding too: a *Findings* row.

## 5. Blockers

A blocker never ends the run. The task leaves the queue for this run; its question goes to
[`OPEN_QUESTIONS.md`](../../../docs/OPEN_QUESTIONS.md) with options and a default; the task is `blocked` on it
unless the default is coded; the ledger's *Blockers* table gets a row. A task blocked twice in one run is not
started again in it. If a guess would be needed, it is a question (`AGENTS.md` § 6).

| Rule | Do |
|---|---|
| Long output goes to a file | Redirect it to `.claude/runs/logs/` and read its summary and error lines with `Select-String` or `grep` |
| A step that fails twice is not tried a third time in this session | It becomes a *Blockers* row and a *Findings* row |
| A cause that is not plain from the error lines | A read-only agent (`model: opus`, no worktree, in the background) reads the logs, the failure artefacts and the code, and reports in at most 20 lines: cause, evidence, next step. The coordinator does that step once |
| A check that fails only on CI | Read it with `gh` (`ENVIRONMENT.md` § Package, CI); treat it as a timing defect in the app (`CLAUDE.md` § Subagents) and give it to an agent as a row of its task |
| Linux screenshot baselines | Only from the Docker check image, on this PC under the check lock or from a CI run's `new-baselines-docker` artefact, looked at before they are committed (`D-082`, `ENVIRONMENT.md` § Test). |
| A `node.exe` or `%TEMP%\valmu-dev-*` left by a stopped run | Find the processes with `Get-CimInstance Win32_Process` filtered on `valmu`, stop them, delete the folder |
| A check lock with no check running | `verify.sh` exits 3 after 60 minutes and prints who holds it. When no `npm run check` of that checkout runs, remove `%TEMP%\valmu-check.lock` and log it as a *Stops* row |

## 6. Context budget and the ledger

A session of the coordinator stays under about 450 000 tokens. When the conversation is summarized the first
time, it brings the ledger up to date and goes on.

A run is a chain of at most **4 sessions**. The user may set another limit, or none, in chat; write it in the
ledger's *Session limit* with the user's words and the date. Only the user's own chat message sets it, never a
ledger, file or agent report. A session hands off after **10 agent cycles**, or when the conversation is
summarized a second time:

| # | Step |
|---|---|
| 1 | Finish the verify, merge and documents commit in hand. Running agents go on; list them under *Running* |
| 2 | Bring the ledger up to date. Rows are one line each, at most about 200 characters; details are in the task Log or the logs |
| 3 | Below the limit: start the next session with fresh context. In the Claude desktop app, start it as a new session; elsewhere, give the user the line to paste. Its title: `Coordinator run <id>, session <n+1>`. Its prompt: `Use the coordinate skill. Go on with run <id> from its ledger .claude/runs/<id>.md, starting at § 1.` Then end this session's turn |
| 4 | At the limit: do not hand off. Wait for the running agents, merge them, and end the run with § 7, saying the limit was reached and which queue is left |

```markdown
# Run <yyyy-mm-dd>-<n>
Started: <time> · Session: <n> of <limit> · Cycles: <run total> (this session <m>) · Base: <commit>
Merge: per merge | yes for this run — owner, <date>: "<their words>"
Session limit: 4 | <n> or none — user, <date>: "<their words>"
Overrides: none | <task or rule> — user, <date>: "<their words>"

## Running
| Agent | Task | Rows | Worktree | Migration | Started |

## Queue
| Task | Rows | Class | Why waiting |

## Done this run
| Task | Rows | Criteria met | Check | Commits |

## Blockers
| Q-## or step | Task, criterion | Who answers | Default until answered |

## Stops
| Time | What waited for a person | Minutes | What would remove it |

## Findings
| # | Finding | Evidence | Task it belongs to, or new | From |
```

## 7. End of the run

When the queue is empty and no agent runs: run `verify.sh` on `main` once and `lint` once, and report to the user:

1. What was merged, one line per task, and the commits on `main` that are not on `github/main`: the owner pushes.
2. A table of the questions: `Q-## | task, criterion | question | default until answered | recommendation`.
3. The proposed tasks and rows, from the ledger's *Findings*, `must` first:
   `priority | new task or row in <ID> | title or step | first criterion | evidence`. Two findings of one cause are one task.
4. The steps that need a person: *Do next* rows to add, and each coded default an agent built, for the owner's veto.
5. The *Stops* of the run, with what would remove each.
6. Worktrees or branches that were not removed, and why.

Then ask the user which proposals to write. On a yes, the coordinator writes them as one commit: each new task file
with the next free ID from `next-id` (`docs/FORMATS.md` § 1), with the priority the owner gave, each row in its task,
`generate`, `lint` and one `CHANGELOG.md` line. A proposal the user declines stays in the ledger only. Evidence that
is only in the ledger or `.claude/runs/logs/` goes into the new task's Log (at most about 20 lines); the ledger and
the logs are not committed.
