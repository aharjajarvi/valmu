# CLAUDE.md

**[AGENTS.md](AGENTS.md) is the operating manual for this repository. Read it in full before doing
anything else.** It defines the repo map, the read order, the ID scheme, the value sets and the
documentation update protocol. This file adds only the parts specific to Claude Code.

## Claude Code specifics

- **Shell is PowerShell (Windows 11).** The Bash tool is also available, but each takes its own
  syntax. `NUL` is not `/dev/null`; PowerShell 5.1 has no `&&` chaining.
- **A Bash tool command over about 7 000 characters fails before it runs**, with
  ``unexpected EOF while looking for matching `''``. The error is the tool's wrapper, not your
  quoting (seen in this repository on 2026-11-12). Write a file with the Write tool, or split the command.
- **`cd` in a Bash command can move the session's working directory.** Use absolute paths or `git -C <path>`.
- **Edit several files with a Node script, not a PowerShell loop.** In PowerShell 5.1 `@(@('a', 'b'))` is
  flattened to `@('a', 'b')`, so a list of one replacement pair becomes two strings, and `$pair[0]`,
  `$pair[1]` are single letters. A script built that way swapped every `t` for `h` in four test files
  (seen on 2026-12-20). A `.mjs` file in the scratchpad, run from the repository root, with a check that
  each text is found once, is safe.
- **Read text files as UTF-8 in PowerShell:** `Get-Content -Encoding UTF8`, or
  `[IO.File]::ReadAllText($p, [Text.UTF8Encoding]::new($false))`. Without it PowerShell 5.1 reads the
  files of this repository (UTF-8 without a byte-order mark) as ANSI: `§` shows as `Â§`, and text
  written back is damaged.
- **Commit with a message file:** write the message with the Write tool and run `git commit -F <file>`.
  A PowerShell here-string piped to `git commit -F -` does not reach git; git reads the message as a
  path (seen on 2026-12-20).
- **Plan before non-trivial edits.** Most work here touches the schema, a migration and a test
  together; changing one without the others is the main failure mode.
- [`.claude/settings.json`](.claude/settings.json) is the shared allow-list. If you want anything
  else in `.claude/`, propose it.

## Subagents

A session that runs several agents uses the `coordinate` skill
([`.claude/skills/coordinate/SKILL.md`](.claude/skills/coordinate/SKILL.md), `D-075`); its procedure follows these rules.

| Rule | Why |
|---|---|
| **One agent, one task, one worktree** (`isolation: worktree`). Brief it with the task file and the Open rows it does | Two agents in one checkout overwrite each other's files and build output |
| **The agent writes code, tests and its own `docs/tasks/<ID>.md`**, and commits on its worktree branch. No push | The task file is the agent's record; nothing else is only its own |
| **The starting session writes everything shared:** `STATUS.md`, `TASKS.md`, `CHANGELOG.md`, `DECISIONS.md`, `OPEN_QUESTIONS.md` and the spec. It assigns every `D-###`, `Q-##` and `T-###` | Two agents conflict in the same lines and take the same next number |
| **An open criterion keeps an Open row** | A criterion with no remaining step looks finished |
| **Check an agent's factual claims** about files and test results before they go into a task file | A wrong claim in a Log entry is permanent |
| **Remove an agent's worktree and branch** once its commits are on `main` | They are not cleaned up by themselves |
| **Run one `npm run check` at a time** on the development PC, and verify an agent's branch only when no other check is running. A run that fails under load is repeated alone | Several at once make tests time out, and the run proves nothing (seen on 2026-11-14) |
| **The agent merges the current `main` into its branch before it is verified** | The check on the branch is then the check of the merge |
| **Only one task with a migration runs at a time**, and its brief names the migration number | Migration numbers must be continuous |
| **A licence text or any quoted fact comes from a file or a fetched original**, never from memory | A notice written from memory had the wrong year and copyright holders (`D-053`) |
| **A test that fails only on the slow CI runner is a timing defect in the app** until shown otherwise; ask for the cause with a delayed server answer, not for a longer limit | Each one investigated was a real defect (`D-046`, `D-051`) |
| **Linux screenshot baselines come only from the Docker check image** (on this PC or a CI run's `new-baselines-docker` artefact) and are looked at before they are committed. (`npm run check:docker`) | The Ubuntu runner's pixels cannot be made on the development PC; the check image's can (`D-082`) |

## Where to start

1. [AGENTS.md](AGENTS.md) — how to work here
2. [docs/STATUS.md](docs/STATUS.md) — what to do next
3. [docs/TASKS.md](docs/TASKS.md) — then only the `docs/tasks/<ID>.md` file for the task you are doing
