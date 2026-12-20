#!/usr/bin/env bash
# Runs `npm run check` in one checkout while it holds the check lock of the development PC
# (CLAUDE.md § Subagents: one check at a time). Run it in the background; it prints a short summary.
#
# Usage: bash verify.sh <checkout> <log file> [suites]
#   <checkout>  the repository root or an agent's worktree
#   <log file>  where the full output of check goes
#   [suites]    optional, passed as `--suites <suites>` (docs/ENVIRONMENT.md § Check)
# Exit code: the exit code of check; 2 on a usage error; 3 when the lock was not free within 60 minutes.
set -u

if [ $# -lt 2 ]; then
  echo "usage: bash verify.sh <checkout> <log file> [suites]" >&2
  exit 2
fi
checkout=$1
log=$2
suites=${3:-}

tmp=${TEMP:-${TMPDIR:-/tmp}}
if command -v cygpath >/dev/null 2>&1; then tmp=$(cygpath -u "$tmp"); fi
lock="$tmp/valmu-check.lock"

waited=0
until mkdir "$lock" 2>/dev/null; do
  if [ "$waited" -ge 3600 ]; then
    echo "LOCK BUSY for 60 min: $lock, held by: $(cat "$lock/owner" 2>/dev/null || echo unknown)"
    exit 3
  fi
  sleep 15
  waited=$((waited + 15))
done
echo "$checkout, since $(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lock/owner"
trap 'rm -rf "$lock"' EXIT
echo "lock taken after ${waited} s"

cd "$checkout" || exit 2
start=$(date +%s)
if [ -n "$suites" ]; then
  npm run check -- --suites "$suites" > "$log" 2>&1
else
  npm run check > "$log" 2>&1
fi
code=$?
echo "check exit $code after $(( $(date +%s) - start )) s, head $(git rev-parse --short HEAD)"

report="test-results/check-report.json"
if [ -f "$report" ]; then
  node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const s of r.suites ?? []) console.log(`${s.ok ? "ok  " : "FAIL"} ${s.name}: ${s.count} ${s.unit ?? ""}, failed ${s.failed}, skipped ${s.skipped}`);
    for (const f of (r.failures ?? []).slice(0, 20)) console.log(`- ${f.suite} ${f.file}:${f.line} ${f.test} :: ${String(f.message).split("\n")[0].slice(0, 200)}`);
    if ((r.failures ?? []).length > 20) console.log(`... ${r.failures.length - 20} more failures in the report`);
  ' "$report"
else
  echo "no $report; last lines of $log:"
  tail -n 20 "$log"
fi
exit "$code"
