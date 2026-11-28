#!/bin/sh
# End-to-end smoke test against a throwaway container.
set -eu

CONTAINER="${CONTAINER:?set CONTAINER}"
IMAGE="${IMAGE:-tabfeed:latest}"
NAME="tabfeed-smoke-$$"
PORT="${SMOKE_PORT:-18787}"
TOKEN="smoke-$$"
BASE="http://127.0.0.1:$PORT"

cleanup() { "$CONTAINER" rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

fail() { echo "FAIL: $1"; exit 1; }

"$CONTAINER" run -d --name "$NAME" -p "127.0.0.1:$PORT:8787" -e TABFEED_TOKEN="$TOKEN" "$IMAGE" >/dev/null

i=0
until curl -fs "$BASE/" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 30 ] && fail "server did not come up"; sleep 1
done
echo "ok: server is up"

[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/feed.xml")" = "403" ] || fail "feed readable without token"
echo "ok: token required"

curl -fs -X POST -H 'Content-Type: text/plain' "$BASE/push?token=$TOKEN" \
  -d '{"tabs":[{"title":"Alpha","url":"https://example.org/a","group":"Research","category":"Docs"},{"title":"Beta","url":"https://example.org/b","group":"","category":"Other"}]}' >/dev/null
FEED=$(curl -fs "$BASE/feed.xml?token=$TOKEN")
echo "$FEED" | grep -q '<title>Alpha</title>' || fail "Alpha missing from feed"
echo "$FEED" | grep -q '<title>Beta</title>'  || fail "Beta missing from feed"
echo "ok: pushed tabs appear in feed"

curl -fs "$BASE/feed/research.xml?token=$TOKEN" | grep -q '<title>Beta</title>' && fail "group feed leaked Beta"
echo "ok: per-group feed filters"

curl -fs -X POST -H 'Content-Type: text/plain' "$BASE/push?token=$TOKEN" \
  -d '{"tabs":[{"title":"Beta","url":"https://example.org/b","group":"","category":"Other"}]}' >/dev/null
curl -fs "$BASE/feed.xml?token=$TOKEN" | grep -q '<title>Alpha</title>' || fail "closed tab missing from archive"
echo "ok: closed tab retained"

curl -fs "$BASE/queue?token=$TOKEN" | grep -q 'Alpha' || fail "closed tab missing from queue"
curl -fs -L --data-urlencode 'url=https://example.org/a' "$BASE/read?token=$TOKEN" >/dev/null
curl -fs "$BASE/feed.xml?token=$TOKEN" | grep -q '<title>Alpha</title>' && fail "read tab still in feed"
curl -fs -X POST -H 'Content-Type: text/plain' "$BASE/push?token=$TOKEN" \
  -d '{"tabs":[{"title":"Alpha","url":"https://example.org/a","group":"Research"}]}' >/dev/null
curl -fs "$BASE/queue?token=$TOKEN" | grep -q 'Alpha' && fail "read tab resurrected"
echo "ok: read state survives synchronization"

echo "smoke test passed"
