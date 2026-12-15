#!/usr/bin/env bash
# Builds and runs the committed Talevault Server (server/), with the Talevault web app on the same port, on a Docker host
# over SSH (written for Unraid):
#   $SHELF_APPDATA/shelf-server-source/<sha>   repo snapshot (build context; the three newest are kept)
#   $SHELF_APPDATA/$SERVER_NAME                docker-compose.yml, .env, config/, metadata/
#
# A new server starts empty: open it, create the root account, then restore a backup (an official Audiobookshelf
# .audiobookshelf file works) in Administration → Backups. Later runs only rebuild and restart, keeping the data.
#
# Usage (from the repo root):  deploy/unraid/server.sh
# Settings come from deploy/unraid/deploy.env (SHELF_HOST, SHELF_KEY, SHELF_APPDATA, TZ) plus the optional ones below.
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
SERVER_NAME="${SERVER_NAME:-shelf}"                     # container, compose project and data folder name
SERVER_PORT="${SERVER_PORT:-${SHELF_PORT:-13380}}"
LIBRARY_PATH="${LIBRARY_PATH:-/mnt/user/media}"         # host folder the official container mounts...
LIBRARY_MOUNT="${LIBRARY_MOUNT:-/audiobooks}"           # ...and where it mounts it
LIBRARY_MODE="${LIBRARY_MODE:-ro}"                      # rw once no other server uses the library
TZ="${TZ:-UTC}"
# GitHub repo for the web app's "Get the app" links: git origin unless set (empty hides them).
if [ -z "${SHELF_RELEASES_REPO+x}" ]; then
  SHELF_RELEASES_REPO=$(git remote get-url origin 2>/dev/null | sed -nE 's#.*github\.com[:/]([^/]+/[^/]+)$#\1#p' | sed 's/\.git$//')
fi
# Unraid's Docker page shows this icon: the Talevault icon from that repo's main branch, unless set.
if [ -z "${SHELF_ICON:-}" ] && [ -n "$SHELF_RELEASES_REPO" ]; then
  SHELF_ICON="https://raw.githubusercontent.com/$SHELF_RELEASES_REPO/main/public/pwa-512x512.png"
fi
SSH_OPTS=(-o BatchMode=yes)
[ -n "${SHELF_KEY:-}" ] && SSH_OPTS+=(-i "$SHELF_KEY")
ssh_t() { ssh "${SSH_OPTS[@]}" "$SHELF_HOST" "$@"; }

if [ -n "$(git status --porcelain -- server src public index.html package.json)" ]; then
  echo "There are uncommitted changes; only the committed HEAD is deployed." >&2
fi
SHA=$(git rev-parse --short=7 HEAD)
SRC="$SHELF_APPDATA/shelf-server-source/$SHA"
APP="$SHELF_APPDATA/$SERVER_NAME"

echo "Sending the server and web app at $SHA to $SHELF_HOST:$SRC"
ssh_t "mkdir -p '$SRC' '$APP/config' '$APP/metadata'"
git archive --format=tar HEAD package.json package-lock.json index.html vite.config.ts pwa-assets.config.ts \
  tsconfig.json tsconfig.app.json tsconfig.node.json public src server | ssh_t "tar -x -C '$SRC'"
ssh_t "cat > '$APP/docker-compose.yml'" < "$HERE/server.compose.yml"
ssh_t "printf '%s\n' 'SERVER_NAME=$SERVER_NAME' 'SERVER_SRC=$SRC' 'SERVER_VERSION=$SHA' 'SERVER_PORT=$SERVER_PORT' \
  'TZ=$TZ' 'LIBRARY_PATH=$LIBRARY_PATH' 'LIBRARY_MOUNT=$LIBRARY_MOUNT' 'LIBRARY_MODE=$LIBRARY_MODE' \
  'SHELF_RELEASES_REPO=$SHELF_RELEASES_REPO' 'SHELF_ICON=${SHELF_ICON:-}' > '$APP/.env'"

echo "Building and starting"
ssh_t "cd '$APP' && docker compose up -d --build --remove-orphans && docker compose ps"
ssh_t "cd '$SHELF_APPDATA/shelf-server-source' && ls -1t | tail -n +4 | xargs -r rm -rf"
echo "Talevault Server $SHA (with the web app) is $SERVER_NAME on port $SERVER_PORT of ${SHELF_HOST#*@}"
