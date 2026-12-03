#!/usr/bin/env bash
# Deploys the committed HEAD of this repo to Tower (Unraid), following the same layout
# as the other apps there:
#   /mnt/user/appdata/shelf-source/<sha>   source snapshot (build context)
#   /mnt/user/appdata/shelf                docker-compose.yml + .env
# Usage (from the repo root, in Git Bash):  deploy/unraid/deploy.sh
# Env: SHELF_HOST (default root@tower), SHELF_KEY (default ~/.ssh/unraid_claude)
set -euo pipefail

HOST="${SHELF_HOST:-root@tower}"
KEY="${SHELF_KEY:-$HOME/.ssh/unraid_claude}"
ssh_t() { ssh -i "$KEY" -o BatchMode=yes "$HOST" "$@"; }

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree has uncommitted changes; only the committed HEAD is deployed." >&2
fi
SHA=$(git rev-parse --short=7 HEAD)
SRC="/mnt/user/appdata/shelf-source/$SHA"
APP=/mnt/user/appdata/shelf

echo "Sending $SHA to $HOST:$SRC"
ssh_t "mkdir -p '$SRC' '$APP'"
git archive --format=tar HEAD | ssh_t "tar -x -C '$SRC'"
ssh_t "cp '$SRC/deploy/unraid/docker-compose.yml' '$APP/docker-compose.yml' && printf 'SHELF_SRC=%s\nSHELF_VERSION=%s\n' '$SRC' '$SHA' > '$APP/.env'"

echo "Building and starting"
ssh_t "cd '$APP' && docker compose up -d --build --remove-orphans && docker compose ps"

# Keep the three newest snapshots.
ssh_t "cd /mnt/user/appdata/shelf-source && ls -1t | tail -n +4 | xargs -r rm -rf"
echo "Deployed $SHA — http://tower:13380 (LAN) / via NPM if configured"
