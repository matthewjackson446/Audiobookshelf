#!/usr/bin/env bash
# Builds and runs the committed HEAD of this repo on a Docker host over SSH (written for Unraid, works on any
# Linux host with Docker Compose). The host needs no GitHub access:
#   $SHELF_APPDATA/shelf-source/<sha>   source snapshot (build context; the three newest are kept)
#   $SHELF_APPDATA/shelf                docker-compose.yml + .env
#
# Usage (from the repo root, in Git Bash or any POSIX shell):  deploy/unraid/deploy.sh
# Settings come from deploy/unraid/deploy.env (copy deploy.env.example; it's gitignored) or the environment.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$HERE/deploy.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$HERE/deploy.env"
  set +a
fi

: "${SHELF_HOST:?Set SHELF_HOST (e.g. root@tower) in deploy/unraid/deploy.env}"
: "${ABS_UPSTREAM:?Set ABS_UPSTREAM (your Audiobookshelf server, as the host sees it) in deploy/unraid/deploy.env}"
SHELF_APPDATA="${SHELF_APPDATA:-/mnt/user/appdata}"
SHELF_PORT="${SHELF_PORT:-13380}"
TZ="${TZ:-UTC}"
# The GitHub repository for the web app's "Get the app" links: this checkout's origin unless set.
if [ -z "${SHELF_RELEASES_REPO+x}" ]; then
  SHELF_RELEASES_REPO=$(git remote get-url origin 2>/dev/null | sed -nE 's#.*github\.com[:/]([^/]+/[^/]+)$#\1#p' | sed 's/\.git$//')
fi
SSH_OPTS=(-o BatchMode=yes)
[ -n "${SHELF_KEY:-}" ] && SSH_OPTS+=(-i "$SHELF_KEY")
ssh_t() { ssh "${SSH_OPTS[@]}" "$SHELF_HOST" "$@"; }

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree has uncommitted changes; only the committed HEAD is deployed." >&2
fi
SHA=$(git rev-parse --short=7 HEAD)
SRC="$SHELF_APPDATA/shelf-source/$SHA"
APP="$SHELF_APPDATA/shelf"

echo "Sending $SHA to $SHELF_HOST:$SRC"
ssh_t "mkdir -p '$SRC' '$APP'"
git archive --format=tar HEAD | ssh_t "tar -x -C '$SRC'"
ssh_t "cp '$SRC/deploy/unraid/docker-compose.yml' '$APP/docker-compose.yml' && printf '%s\n' \
  'SHELF_SRC=$SRC' 'SHELF_VERSION=$SHA' 'SHELF_PORT=$SHELF_PORT' 'ABS_UPSTREAM=$ABS_UPSTREAM' 'TZ=$TZ' 'SHELF_RELEASES_REPO=$SHELF_RELEASES_REPO' > '$APP/.env'"

echo "Building and starting"
ssh_t "cd '$APP' && docker compose up -d --build --remove-orphans && docker compose ps"

ssh_t "cd '$SHELF_APPDATA/shelf-source' && ls -1t | tail -n +4 | xargs -r rm -rf"
echo "Deployed $SHA on port $SHELF_PORT of ${SHELF_HOST#*@}"
