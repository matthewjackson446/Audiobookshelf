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
copy_db() {
  rm -f "$TMP"/absdatabase.sqlite*
  docker cp "$NAME:/config/absdatabase.sqlite" "$TMP/absdatabase.sqlite"
  for f in absdatabase.sqlite-wal absdatabase.sqlite-shm; do docker cp "$NAME:/config/$f" "$TMP/$f" 2>/dev/null || true; done
}
# Read-only routes first. Then the playback tests, which change the official server's state, on a fresh copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" npx vitest run test/contract --exclude '**/playback.contract.test.ts' --exclude '**/writes.contract.test.ts'
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_PLAYBACK=1 npx vitest run test/contract/playback.contract.test.ts
# Writes create, change and remove their own data on the official server, on another fresh copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_WRITES=1 npx vitest run test/contract/writes.contract.test.ts
# The scanner: both servers scan copies of a corpus built in the official server's container (whose ffprobe and
# ffmpeg ours borrows), on another fresh copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_SCAN=1 npx vitest run test/contract/scan.contract.test.ts
# Podcasts: feeds served in the container and here, episodes downloaded by both, on another fresh copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_PODCASTS=1 npx vitest run test/contract/podcasts.contract.test.ts
# Metadata providers and matching: canned providers in the container (its HTTPS_PROXY) and here, on another copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_METADATA=1 npx vitest run test/contract/metadata.contract.test.ts
# RSS feeds and shares: opened, served, rebuilt and closed on both, on another copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_SHARING=1 npx vitest run test/contract/sharing.contract.test.ts
# Backups and cache purges: created, downloaded, uploaded both ways, and the official server's restored on ours.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_BACKUPS=1 npx vitest run test/contract/backups.contract.test.ts
# Notifications and email: a fake Apprise API and SMTP server in the container and here, on another copy.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_NOTIFICATIONS=1 npx vitest run test/contract/notifications.contract.test.ts
# Tools: M4B encode and metadata embed on a throwaway library in the container and its copy here.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_TOOLS=1 npx vitest run test/contract/tools.contract.test.ts
# Auth settings and the OpenID routes: the official server's settings are put back afterwards. Its auth routes
# allow 40 requests per 10 minutes, so this runs once per window.
copy_db
ABS_DB="$TMP/absdatabase.sqlite" CONTRACT_AUTH=1 npx vitest run test/contract/auth.contract.test.ts
