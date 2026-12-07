#!/usr/bin/env bash
# Docker smoke test, run by hand before a release (not in CI). Needs Docker with Compose and Bun.
# Builds the image through docker-compose.yml with throwaway secrets, waits for `healthy`, posts one
# generic event, reads the public WebSocket snapshot, checks login inside the container, tears down.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BUN="${BUN:-bun}"
PROJECT=ngantor-smoke
HUB=http://127.0.0.1:8787
HEALTH_TIMEOUT_S=60
AGENT_ID="smoke-$RANDOM$RANDOM"
DETAIL_MARKER="smoke-detail-$RANDOM$RANDOM"
ADMIN_USER=smoke

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ngantor-smoke.XXXXXX")"
ENV_FILE="$TMP/.env"
OVERRIDE="$TMP/compose.smoke.yml"
compose() {
  docker compose -p "$PROJECT" -f "$ROOT/docker-compose.yml" -f "$OVERRIDE" --env-file "$ENV_FILE" "$@"
}
cleanup() {
  local code=$?
  if [ "$code" -ne 0 ]; then compose logs --no-color 2>/dev/null | tail -n 40 >&2 || true; fi
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$TMP"
  exit "$code"
}
trap cleanup EXIT
fail() {
  echo "smoke: FAIL: $*" >&2
  exit 1
}

if (exec 3<>/dev/tcp/127.0.0.1/8787) 2>/dev/null; then
  fail "127.0.0.1:8787 is already in use; stop whatever listens there first"
fi

# Secrets come from the real helper scripts, so the smoke also covers their --format env output
# (single-quoted `$` values) being read literally by Compose.
TOKEN_LOG="$TMP/token.log"
"$BUN" "$ROOT/packages/hub/scripts/token.ts" --format env >"$ENV_FILE" 2>"$TOKEN_LOG"
TOKEN="$(grep -o 'ngt_live_[A-Za-z0-9_-]*' "$TOKEN_LOG" | head -n 1)"
[ -n "$TOKEN" ] || fail "token script printed no token"
PASSWORD="$("$BUN" -e 'console.log(crypto.randomUUID())')"
printf %s "$PASSWORD" |
  "$BUN" "$ROOT/packages/hub/scripts/login-secrets.ts" --user "$ADMIN_USER" --format env >>"$ENV_FILE"
echo "NGANTOR_HERMES_SECRET=$("$BUN" -e 'console.log(crypto.randomUUID().replaceAll("-", ""))')" >>"$ENV_FILE"
chmod 600 "$ENV_FILE"

# The repo's docker-compose.yml reads ./.env; point the service at the temporary file instead.
cat >"$OVERRIDE" <<YAML
services:
  ngantor:
    env_file: !override
      - $ENV_FILE
YAML

echo "smoke: building and starting $PROJECT"
compose up -d --build --quiet-pull >/dev/null

CONTAINER="$(compose ps -q ngantor)"
[ -n "$CONTAINER" ] || fail "no container for service ngantor"
status=starting
for _ in $(seq "$HEALTH_TIMEOUT_S"); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER")"
  [ "$status" = healthy ] && break
  sleep 1
done
[ "$status" = healthy ] || fail "container not healthy after ${HEALTH_TIMEOUT_S}s (status: $status)"
echo "smoke: container healthy"

user="$(docker inspect -f '{{.Config.User}}' "$CONTAINER")"
[ "$user" = bun ] || fail "container runs as '$user', expected bun"

EVENT="$(
  printf '{"v":1,"agentId":"%s","parentId":null,"kind":"session.start","label":{"name":"Smoke"},"ts":"%s","detail":{"command":"%s"}}' \
    "$AGENT_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$DETAIL_MARKER"
)"
code="$(
  "$BUN" -e '
    const [url, token, body] = process.argv.slice(1);
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body,
    });
    console.log(res.status);
  ' "$HUB/ingest/generic" "$TOKEN" "$EVENT"
)"
[ "$code" = 202 ] || fail "POST /ingest/generic answered $code, expected 202"
echo "smoke: ingest 202"

"$BUN" -e '
  const [url, agentId, marker] = process.argv.slice(1);
  const ws = new WebSocket(url);
  const timer = setTimeout(() => { console.error("no snapshot within 5s"); process.exit(1); }, 5000);
  ws.onerror = () => { console.error("websocket error"); process.exit(1); };
  ws.onmessage = (e) => {
    clearTimeout(timer);
    const text = String(e.data);
    const msg = JSON.parse(text);
    if (msg.type !== "snapshot" || msg.mode !== "public") {
      console.error(`first frame is not a public snapshot: ${text.slice(0, 200)}`);
      process.exit(1);
    }
    if (!text.includes(agentId)) { console.error("snapshot lacks the smoke agent"); process.exit(1); }
    if (text.includes(marker)) { console.error("detail reached the public snapshot"); process.exit(1); }
    process.exit(0);
  };
' "${HUB/http/ws}/ws" "$AGENT_ID" "$DETAIL_MARKER" || fail "public snapshot check"
echo "smoke: public snapshot has the agent and no detail"

# Login over http is only allowed from loopback, so it runs inside the container. A 204 proves the
# PBKDF2 hash (with its `$` signs) reached the hub intact through the env_file.
login="$(
  printf %s "$PASSWORD" | compose exec -T ngantor bun -e '
    const password = await Bun.stdin.text();
    const res = await fetch("http://127.0.0.1:8787/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: process.argv[1], password }),
    });
    console.log(res.status);
  ' "$ADMIN_USER"
)"
[ "$login" = 204 ] || fail "login inside the container answered $login, expected 204"
echo "smoke: login 204"

echo "smoke: OK"
