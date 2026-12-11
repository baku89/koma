#!/bin/sh
# The exhibit machine's half of update.sh (sent over ssh, not run by hand):
# pull, install, build, then put the new build on the screens.
#   $1  port of the tunnelled proxy on localhost
#   $2  "force": build and reload even when there is nothing new
set -eu

# The script itself arrives on stdin: read all of it before running anything,
# and keep the commands from reading it.
main() {
PORT="$1"
FORCE="${2:-}"
# The clone: ~/Sites/koma, or ~/koma (where the first setup put it).
if [ -n "${KOMA_EXHIBIT_REPO:-}" ]; then
	REPO="$KOMA_EXHIBIT_REPO"
elif [ -d "$HOME/Sites/koma/.git" ]; then
	REPO="$HOME/Sites/koma"
else
	REPO="$HOME/koma"
fi
RELAY_PORT="${KOMA_RELAY_PORT:-7777}"
DEBUG_PORT="${KOMA_EXHIBIT_DEBUG_PORT:-9333}"

# Node from the nodejs.org .pkg / Homebrew / nvm; ssh has a bare PATH.
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.nvm/versions/node/current/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ] && ! command -v node >/dev/null 2>&1; then
	# shellcheck disable=SC1091
	. "$HOME/.nvm/nvm.sh"
fi

# Everything that downloads goes through the development machine.
export HTTP_PROXY="http://127.0.0.1:$PORT" HTTPS_PROXY="http://127.0.0.1:$PORT"
export http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY"
export NO_PROXY="localhost,127.0.0.1" no_proxy="localhost,127.0.0.1"
export ELECTRON_GET_USE_PROXY=1

step() { printf '\n== %s\n' "$*"; }

cd "$REPO"
before="$(git rev-parse HEAD)"
step "git pull ($(git rev-parse --abbrev-ref HEAD))"
git pull --ff-only
git submodule update --init --recursive
after="$(git rev-parse HEAD)"
changed="$(git diff --name-only "$before" "$after")"

if [ "$before" = "$after" ] && [ "$FORCE" != force ]; then
	step "already up to date ($(git rev-parse --short HEAD)): nothing built, screens left alone"
	exit 0
fi

step "yarn install"
yarn install
step "yarn build"
yarn build

agent() { launchctl kickstart -k "gui/$(id -u)/$1"; }

# The relay only has to restart when its own code changed (dist/ is served from disk).
if printf '%s\n' "$changed" | grep -Eq '^(dev_modules/koma-relay/(index\.js|package\.json|exhibit-machine/start\.sh)|yarn\.lock)$'; then
	step "restarting the relay"
	agent com.baku89.koma-relay
	n=0
	until curl -fs -o /dev/null "http://localhost:$RELAY_PORT/exhibit.html"; do
		n=$((n + 1))
		[ "$n" -gt 30 ] && { echo "the relay did not come back: see ~/Library/Logs/koma-relay.log" >&2; exit 1; }
		sleep 1
	done
fi

# A changed kiosk script needs Chrome started again; otherwise the pages are
# reloaded where they are (the windows stay on their displays).
restart_kiosk() {
	step "restarting the kiosk (Chrome)"
	agent com.baku89.koma-exhibit-kiosk
}
if printf '%s\n' "$changed" | grep -Eq '^dev_modules/koma-relay/exhibit-machine/kiosk\.(mjs|sh)$'; then
	restart_kiosk
else
	step "reloading the exhibit screens"
	node --input-type=module - "$DEBUG_PORT" <<'JS' || restart_kiosk
const port = process.argv[2]
const {webSocketDebuggerUrl} = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
const ws = new WebSocket(webSocketDebuggerUrl)
await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('cannot connect to Chrome')))))
const pending = new Map()
let id = 0
ws.onmessage = ev => {
	const msg = JSON.parse(ev.data)
	const p = pending.get(msg.id)
	if (!p) return
	pending.delete(msg.id)
	msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result)
}
const send = (method, params = {}, sessionId) =>
	new Promise((res, rej) => {
		pending.set(++id, {res, rej})
		ws.send(JSON.stringify({id, method, params, sessionId}))
		setTimeout(() => rej(new Error(`${method}: no answer`)), 10_000)
	})
const {targetInfos} = await send('Target.getTargets')
const pages = targetInfos.filter(t => t.type === 'page' && new URL(t.url).pathname.endsWith('/exhibit.html'))
if (pages.length === 0) throw new Error('no exhibit page is open')
let cleared = false
for (const t of pages) {
	const {sessionId} = await send('Target.attachToTarget', {targetId: t.targetId, flatten: true})
	if (!cleared) {
		// The build before this one must not come back out of a cache.
		await send(
			'Storage.clearDataForOrigin',
			{origin: new URL(t.url).origin, storageTypes: 'service_workers,cache_storage'},
			sessionId
		)
		cleared = true
	}
	await send('Page.reload', {ignoreCache: true}, sessionId)
	console.log(`reloaded ${t.url}`)
}
ws.close()
process.exit(0)
JS
fi

step "done: $(git rev-parse --short HEAD) $(git log -1 --format=%s)"
}
main "$@" </dev/null
