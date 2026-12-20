# tasklint

Checks the task files, generates the task index and prints the next free IDs ([`T-005`](../../docs/tasks/T-005.md)).
A standalone tool until the workspace of [`T-002`](../../docs/tasks/T-002.md) exists; then it moves there.

Node.js 22.18 or later runs the TypeScript sources directly (type stripping), so there is no build step.
Dependencies: `yaml` (ISC). Tests use the built-in `node:test` runner.

## Commands

Run from `tools/tasklint/`. The repository root is found from the tool's location; `--root <dir>` overrides it.

| Command | What it does | Exit code |
|---|---|---|
| `npm install` | Installs `yaml` into `tools/tasklint/node_modules` | |
| `npm run lint` | Checks every `docs/tasks/T-###.md` | 0 clean (warnings allowed), 1 any error |
| `npm run generate` | Rewrites the table in `docs/TASKS.md` between `<!-- tasklint:index:begin -->` and `<!-- tasklint:index:end -->`, then writes `docs/viewer-data.js` | 0, or 2 when a marker is missing |
| `npm run generate:check` | Compares that table with the task files, writes nothing, prints the differing rows | 0 up to date, 1 differs |
| `npm run next-id` | Prints the next free `T-###`, `Q-##` and `D-###`, one per line | 0 |
| `npm run viewer` | Writes `docs/viewer-data.js`, the data of the documentation viewer [`docs/viewer.html`](../../docs/viewer.html): every Markdown file, the file list, the last 60 commits, the uncommitted changes, `packages/schema/src/features.ts` and the server files that register a feature's routes. The GitHub link comes from the remote `github`, else `origin`. `--out <file>` writes elsewhere. The file is not tracked | 0 |
| `npm test` | Runs the tool's own tests | 0 all pass |

The same commands work from the repository root as `node tools/tasklint/src/cli.ts <lint | generate [--check] | next-id | viewer>`.

A lint message is `<file>:<line>: <severity> [<rule>] <message>`. The rules are in [`src/rules.ts`](src/rules.ts);
the value sets there are copies of `AGENTS.md` § 5 and change with it.

## Index order

Open tasks first: by priority `must`, `should`, `later`; then by status `in-progress`, `todo`, `review`, `blocked`;
then by ID, newest first. Then closed tasks (`done`, `dropped`): most recently `closed` first, then by ID, newest first.
