# Packaging spike (`T-003`)

> **Purpose:** a throwaway build that proves a self-contained Windows folder runs with no Node.js
> installed ([`T-003`](../../docs/tasks/T-003.md), spec § 3.2, § 12.8). Not part of the app.
> **Audience:** agents and the owner.

## Commands

PowerShell, from the repository root. Windows x64 only.

| Step | Command | Result |
|---|---|---|
| Install | `Push-Location spikes/packaging; npm ci; Pop-Location` | `node_modules/` with `better-sqlite3` 13.1.1 from the npm registry. [`.npmrc`](.npmrc) sets `ignore-scripts=true`: the module ships prebuilt binaries, and without it npm runs `node-gyp`, which needs Visual Studio |
| Build | `Push-Location spikes/packaging; npm run build; Pop-Location` | `dist/valmu-spike-win-x64/` and `dist/valmu-spike-win-x64.zip` |
| Smoke test | `Push-Location spikes/packaging; npm run smoke; Pop-Location` | Exit code 0 and `SMOKE TEST PASSED`. `npm run smoke -- --keep` keeps the temporary folder |

## Files

| Path | What it is |
|---|---|
| [`src/server.js`](src/server.js) | One-page HTTP server on `127.0.0.1`. Each `GET /` writes a value to `spike.db`, closes the connection, reads the value back with a new read-only connection and shows it. Port `VALMU_PORT` (default 47831), data folder `VALMU_DATA_DIR` (default: a new folder in `%TEMP%`) |
| [`src/start.cmd`](src/start.cmd) | Launcher: runs `runtime\node.exe app\server.js`. `VALMU_NO_BROWSER=1` stops it opening the browser |
| [`scripts/build.mjs`](scripts/build.mjs) | Builds the folder: copies the `node.exe` that runs the build, the server, and only the runtime files of `better-sqlite3` (`lib/`, `win32-x64.node`, licence). Loads the native module with the copied runtime, then zips the folder with Windows `tar.exe` |
| [`scripts/smoke.mjs`](scripts/smoke.mjs) | The clean-environment check of criterion C1 |

## Package layout

```
valmu-spike-win-x64\
  start.cmd
  README.txt
  runtime\node.exe                       official Node.js binary, signed by the OpenJS Foundation
  app\server.js
  app\node_modules\better-sqlite3\       package.json, LICENSE, lib\, prebuilds\win32-x64.node
```

## What the smoke test checks

| Check | Fails when |
|---|---|
| copy | The package is copied to a new folder in `%TEMP%`, so no development `node_modules` is above it |
| T1 | The clean environment (PATH = Windows system folders only, no `NODE_*` variables) has a `node.exe` on PATH, or `node --version` succeeds in it |
| start | `start.cmd` does not print `LISTENING http://127.0.0.1:<port>/` within 20 seconds |
| page | The page is not HTTP 200, or the value it shows is not the random value the test sent |
| runtime | The page was served by a `node.exe` outside the copied package, or the native module was loaded from outside it |
| loopback | The port answers on a non-loopback IPv4 address of the machine |
| stop | The port still accepts connections after the process tree is stopped |
| T2 | The value is not in the database file when the test opens the file itself |
