#!/usr/bin/env bash
# Starts a disposable Audiobookshelf server with a generated test library, for local testing and CI.
#   e2e/start-abs.sh            start (or restart) container "shelf-e2e-abs" on port 13378
#   e2e/start-abs.sh stop       remove it
# Writes e2e/.abs.json (gitignored) with the URL, a random root password and the library ids.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows: don't rewrite container paths
NAME=shelf-e2e-abs
PORT=${ABS_PORT:-13378}
IMAGE=${ABS_IMAGE:-advplyr/audiobookshelf:2.38.0}

docker rm -f "$NAME" >/dev/null 2>&1 || true
[ "${1:-}" = stop ] && exit 0

# feeds.shelf.test is the container itself, let past the SSRF filter: the podcast and metadata contract tests serve
# feeds and images there. HTTPS_PROXY sends metadata provider lookups (Audible, Google Books, ...) to the canned
# providers the metadata contract test runs on port 8098; with nothing there they simply fail, as offline.
docker run -d --name "$NAME" -p "$PORT:80" --add-host feeds.shelf.test:127.0.0.1 -e SSRF_REQUEST_FILTER_WHITELIST=feeds.shelf.test   -e HTTPS_PROXY=http://127.0.0.1:8098 "$IMAGE" >/dev/null

# Sine-tone audio, a few seconds per file: a series, a standalone book and a podcast.
docker exec "$NAME" sh -c '
set -e
mk() { d="$1"; mkdir -p "$d"; i=1; for f in $2; do ffmpeg -loglevel error -f lavfi -i "sine=frequency=$f:duration=40" -b:a 32k "$d/$(printf %02d $i).mp3"; i=$((i+1)); done; }
mk "/audiobooks/Jane Writer/The Lantern Cycle/1 - The First Lantern" "300 350 400"
mk "/audiobooks/Jane Writer/The Lantern Cycle/2 - The Second Lantern" "320 380"
mk "/audiobooks/Jane Writer/A Standalone Tale" "440 480"
mk "/audiobooks/Sam Author/Quiet Rivers" "260 290"
mkdir -p "/podcasts/The Test Show"
for n in 1 2 3; do ffmpeg -loglevel error -f lavfi -i "sine=frequency=$((200+n*50)):duration=30" -b:a 32k -metadata title="Episode $n" "/podcasts/The Test Show/Episode $n.mp3"; done
'

# Two ebook-only books: an EPUB and a PDF.
EBOOKS=$(mktemp -d)
node "$(dirname "$0")/make-ebooks.mjs" "$EBOOKS" >/dev/null
docker exec "$NAME" mkdir -p "/audiobooks/Sam Author/The Paper Garden" "/audiobooks/Jane Writer/Field Notes"
docker cp "$EBOOKS/paper-garden.epub" "$NAME:/audiobooks/Sam Author/The Paper Garden/The Paper Garden.epub"
docker cp "$EBOOKS/field-notes.pdf" "$NAME:/audiobooks/Jane Writer/Field Notes/Field Notes.pdf"
rm -rf "$EBOOKS"

node "$(dirname "$0")/setup-abs.mjs" "http://localhost:$PORT"

# The server caches each library's genre/narrator lists for 30 minutes from the first scan, before the
# sample metadata existed. Restarting clears that in-memory cache.
docker restart "$NAME" >/dev/null
for i in $(seq 60); do curl -sf "http://localhost:$PORT/status" >/dev/null && break; sleep 1; done
echo "Restarted; filter data will include the sample genres and narrators."
