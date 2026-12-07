#!/usr/bin/env bash
# Runs the committed Shelf Server (server/), with the Shelf web app on the same port, next to the official
# Audiobookshelf container, on a copy of its data:
#   $SHELF_APPDATA/shelf-server-source/<sha>   repo snapshot (build context; the three newest are kept)
#   $SHELF_APPDATA/shelf-server                docker-compose.yml, .env, config/, metadata/, seed/
#
# The first run (or RESEED=1) takes an online backup of the official database with sqlite3, copies its metadata
# folder (covers and author images; not its cache, streams, logs or backups), and imports the copy. Later runs only
# rebuild and restart, keeping the trial's own data. The official server and its files are only read.
#
# Podcast auto-download is turned off in the copy: the library is mounted read-only, so downloads could only fail.
#
# Usage (from the repo root):  deploy/unraid/server-trial.sh        RESEED=1 deploy/unraid/server-trial.sh
# Settings come from deploy/unraid/deploy.env (SHELF_HOST, SHELF_KEY, TZ) plus the optional ones below.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$HERE/deploy.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$HERE/deploy.env"
  set +a
fi

: "${SHELF_HOST:?Set SHELF_HOST (e.g. root@tower) in deploy/unraid/deploy.env}"
SHELF_APPDATA="${SHELF_APPDATA:-/mnt/user/appdata}"
SERVER_PORT="${SERVER_PORT:-13379}"
ABS_DATA="${ABS_DATA:-$SHELF_APPDATA/audiobookshelf}"   # the official server's /config (its metadata is in metadata/)
LIBRARY_PATH="${LIBRARY_PATH:-/mnt/user/media}"         # host folder the official container mounts...
LIBRARY_MOUNT="${LIBRARY_MOUNT:-/audiobooks}"           # ...and where it mounts it
TZ="${TZ:-UTC}"
RESEED="${RESEED:-0}"
# GitHub repo for the web app's "Get the app" links: git origin unless set (empty hides them).
if [ -z "${SHELF_RELEASES_REPO+x}" ]; then
  SHELF_RELEASES_REPO=$(git remote get-url origin 2>/dev/null | sed -nE 's#.*github\.com[:/]([^/]+/[^/]+)$#\1#p' | sed 's/\.git$//')
fi
SSH_OPTS=(-o BatchMode=yes)
[ -n "${SHELF_KEY:-}" ] && SSH_OPTS+=(-i "$SHELF_KEY")
ssh_t() { ssh "${SSH_OPTS[@]}" "$SHELF_HOST" "$@"; }

if [ -n "$(git status --porcelain -- server src public index.html package.json)" ]; then
  echo "There are uncommitted changes; only the committed HEAD is deployed." >&2
fi
SHA=$(git rev-parse --short=7 HEAD)
SRC="$SHELF_APPDATA/shelf-server-source/$SHA"
APP="$SHELF_APPDATA/shelf-server"

echo "Sending the server and web app at $SHA to $SHELF_HOST:$SRC"
ssh_t "mkdir -p '$SRC' '$APP/config' '$APP/metadata' '$APP/seed'"
git archive --format=tar HEAD package.json package-lock.json index.html vite.config.ts pwa-assets.config.ts \
  tsconfig.json tsconfig.app.json tsconfig.node.json public src server | ssh_t "tar -x -C '$SRC'"
ssh_t "cat > '$APP/docker-compose.yml'" < "$HERE/server-trial.compose.yml"
ssh_t "printf '%s\n' 'SERVER_SRC=$SRC' 'SERVER_VERSION=$SHA' 'SERVER_PORT=$SERVER_PORT' 'TZ=$TZ' \
  'LIBRARY_PATH=$LIBRARY_PATH' 'LIBRARY_MOUNT=$LIBRARY_MOUNT' 'SHELF_RELEASES_REPO=$SHELF_RELEASES_REPO' > '$APP/.env'"

echo "Building"
ssh_t "cd '$APP' && docker compose build"

if [ "$RESEED" = 1 ] || ! ssh_t "test -f '$APP/config/shelf.sqlite'"; then
  echo "Copying the official server's data"
  ssh_t "set -e
    cd '$APP'
    docker compose down
    rm -rf config/* metadata/* seed/*
    sqlite3 -readonly '$ABS_DATA/absdatabase.sqlite' \".backup seed/absdatabase.sqlite\"
    rsync -a --exclude=/cache --exclude=/streams --exclude=/logs --exclude=/backups --exclude=/tmp '$ABS_DATA/metadata/' metadata/
    docker compose run --rm --no-deps shelf-server node dist/index.js import /seed/absdatabase.sqlite
    sqlite3 config/shelf.sqlite 'UPDATE podcasts SET autoDownloadEpisodes = 0'"
fi

echo "Starting"
ssh_t "cd '$APP' && docker compose up -d --remove-orphans && docker compose ps"
ssh_t "cd '$SHELF_APPDATA/shelf-server-source' && ls -1t | tail -n +4 | xargs -r rm -rf"
echo "Shelf Server $SHA (with the web app) is on port $SERVER_PORT of ${SHELF_HOST#*@}"
