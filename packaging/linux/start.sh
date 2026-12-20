#!/bin/sh
# Valmu start script for Linux (T-018): runs the server of this folder with the bundled runtime.
# The systemd user service (valmu.service) and the Docker image start it; it also runs in a terminal.
# A second start on the same data directory opens the browser at the running instance and exits 0.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
: "${VALMU_WEB_DIR:=$HERE/app/web}"
export VALMU_WEB_DIR
exec "$HERE/runtime/node" "$HERE/app/server.mjs" "$@"
