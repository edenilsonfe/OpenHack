#!/bin/sh
set -eu

# Allow running arbitrary OpenHack CLI subcommands via
#   docker compose run --rm openhack <command> [...]
if [ "$#" -gt 0 ]; then
  exec openhack "$@"
fi

PORT="${OPENHACK_PORT:-6969}"
PROXY_PORT="${OPENHACK_PROXY_PORT:-16969}"
HOME_DIR="${OPENHACK_HOME:-/data}"

if [ "$PORT" = "$PROXY_PORT" ]; then
  echo "Error: OPENHACK_PORT and OPENHACK_PROXY_PORT cannot be the same (${PORT})." >&2
  exit 1
fi

mkdir -p "$HOME_DIR"
chmod 700 "$HOME_DIR" 2>/dev/null || true

# OpenHack binds to 127.0.0.1 inside the container and validates Host/Origin
# against localhost:<PORT>. Docker's port mapping connects to the container's
# external interface, so socat forwards from there to the loopback listener
# without changing HTTP Host headers or OpenHack's security model.
socat "TCP-LISTEN:${PROXY_PORT},bind=0.0.0.0,fork,reuseaddr" "TCP:127.0.0.1:${PORT}" &
SOCAT_PID=$!

openhack dashboard --port "$PORT" --home "$HOME_DIR" --no-open &
OPENHACK_PID=$!

shutdown() {
  kill -TERM "$OPENHACK_PID" 2>/dev/null || true
  wait "$OPENHACK_PID" 2>/dev/null || true
  kill -TERM "$SOCAT_PID" 2>/dev/null || true
  wait "$SOCAT_PID" 2>/dev/null || true
  exit 0
}

trap shutdown INT TERM

set +e
wait "$OPENHACK_PID"
EXIT_CODE=$?
kill -TERM "$SOCAT_PID" 2>/dev/null || true
wait "$SOCAT_PID" 2>/dev/null || true
exit "$EXIT_CODE"
