#!/usr/bin/env bash
# Contract tests against the official server from e2e/start-abs.sh: copies its database out, then runs the
# tests in test/contract with ABS_DB pointing at the copy.
set -euo pipefail
export MSYS_NO_PATHCONV=1
NAME=${ABS_CONTAINER:-shelf-e2e-abs}
mkdir -p .dev/contract
# A relative path: Git Bash on Windows would hand Docker an unusable absolute one.
TMP=.dev/contract
trap 'rm -rf "$TMP"' EXIT
docker cp "$NAME:/config/absdatabase.sqlite" "$TMP/absdatabase.sqlite"
for f in absdatabase.sqlite-wal absdatabase.sqlite-shm; do docker cp "$NAME:/config/$f" "$TMP/$f" 2>/dev/null || true; done
ABS_DB="$TMP/absdatabase.sqlite" npx vitest run test/contract
