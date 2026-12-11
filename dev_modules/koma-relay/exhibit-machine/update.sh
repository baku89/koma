#!/bin/sh
# Update the exhibit machine from the development machine, in one go:
#
#   sh update.sh [--force] [ssh host]
#
# Over ssh, on the exhibit machine: git pull, yarn install, yarn build, then
# the exhibit screens are reloaded (the relay and the kiosk are restarted only
# when their own code changed). Nothing happens when there is nothing to pull,
# unless --force.
#
# The exhibit machine needs no internet connection of its own: its downloads
# go through this machine (update-proxy.mjs, handed over through the ssh
# connection), so a LAN cable between the two is enough. It needs Remote Login
# switched on (System Settings > General > Sharing).
#
#   ssh host                  default $KOMA_EXHIBIT_HOST, else "koma-exhibit"
#                             (a Host entry in ~/.ssh/config)
#   KOMA_UPDATE_PROXY_PORT    port used on both machines (default 18473)
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"

FORCE=""
HOST="${KOMA_EXHIBIT_HOST:-koma-exhibit}"
for arg in "$@"; do
	case "$arg" in
		--force) FORCE=force ;;
		-*) echo "usage: sh update.sh [--force] [ssh host]" >&2; exit 2 ;;
		*) HOST="$arg" ;;
	esac
done
PORT="${KOMA_UPDATE_PROXY_PORT:-18473}"

node "$HERE/update-proxy.mjs" "$PORT" &
PROXY_PID=$!
trap 'kill "$PROXY_PID" 2>/dev/null || true' EXIT
n=0
until nc -z 127.0.0.1 "$PORT" 2>/dev/null; do
	n=$((n + 1))
	if [ "$n" -gt 50 ] || ! kill -0 "$PROXY_PID" 2>/dev/null; then
		echo "the proxy did not start on port $PORT" >&2
		exit 1
	fi
	sleep 0.1
done

ssh -o ExitOnForwardFailure=yes -R "$PORT:127.0.0.1:$PORT" "$HOST" \
	sh -s -- "$PORT" "$FORCE" <"$HERE/update-on-machine.sh"
