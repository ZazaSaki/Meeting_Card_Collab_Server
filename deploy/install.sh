#!/usr/bin/env bash
# Builds the server and installs it as a systemd USER service on this PC (no sudo).
#   deploy/install.sh                   build + install/update + (re)start
# App:    ~/.local/share/meeting-composer-server   (copy of dist/, web/dist/, production node_modules)
# Config: ~/.config/meeting-composer-server/env    (created once from .env.example, mode 600)
# Data:   DATA_DIR from the env file (default ~/meeting-composer-data)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP="${APP_DIR:-$HOME/.local/share/meeting-composer-server}"
CONF_DIR="$HOME/.config/meeting-composer-server"
UNIT_DIR="$HOME/.config/systemd/user"
NODE="${NODE_BIN:-$(command -v node)}"
NPM_CLI="$(dirname "$NODE")/../lib/node_modules/npm/bin/npm-cli.js"
"$NODE" -e 'if (+process.versions.node.split(".")[0] < 20) { console.error("Node 20+ needed, got " + process.version); process.exit(1) }'

echo "== build ($HERE)"
(cd "$HERE" && "$NODE" "$NPM_CLI" run build)

echo "== install app to $APP"
mkdir -p "$APP"
rm -rf "$APP/dist" "$APP/web" "$APP/deploy"
mkdir -p "$APP/web"
cp -r "$HERE/dist" "$APP/dist"
cp -r "$HERE/web/dist" "$APP/web/dist"
cp -r "$HERE/deploy" "$APP/deploy"
cp "$HERE/package.json" "$HERE/package-lock.json" "$HERE/README.md" "$HERE/.env.example" "$APP/"
(cd "$APP" && "$NODE" "$NPM_CLI" ci --omit=dev --no-audit --no-fund --loglevel=error)

echo "== config $CONF_DIR/env"
mkdir -p "$CONF_DIR" && chmod 700 "$CONF_DIR"
if [[ ! -f "$CONF_DIR/env" ]]; then
	SETUP="$("$NODE" -e 'const a="ABCDEFGHJKLMNPQRSTUVWXYZ23456789",c=require("crypto");let s="";for(let i=0;i<12;i++)s+=a[c.randomInt(a.length)];console.log(s.slice(0,4)+"-"+s.slice(4,8)+"-"+s.slice(8))')"
	sed -e "s|^JWT_SECRET=.*|JWT_SECRET=|" -e "s|^SETUP_CODE=.*|SETUP_CODE=$SETUP|" "$HERE/.env.example" > "$CONF_DIR/env"
	chmod 600 "$CONF_DIR/env"
	echo "   created from .env.example (HOST/PORT/DATA_DIR/PUBLIC_URL) — review it"
	echo "   first-account setup code: $SETUP (also in $CONF_DIR/env)"
fi

echo "== systemd user units"
mkdir -p "$UNIT_DIR"
for u in meeting-composer-server.service meeting-composer-backup.service meeting-composer-backup.timer; do
	sed -e "s|@NODE@|$NODE|g" -e "s|@APP@|$APP|g" "$HERE/deploy/$u" > "$UNIT_DIR/$u"
done
systemctl --user daemon-reload
systemctl --user enable meeting-composer-server.service meeting-composer-backup.timer >/dev/null
systemctl --user restart meeting-composer-server.service
systemctl --user start meeting-composer-backup.timer

if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]]; then
	echo "!! lingering is off: the service stops when you log out. Run once: sudo loginctl enable-linger $USER"
fi
set -a; . "$CONF_DIR/env"; set +a
for i in $(seq 1 20); do
	if curl -fsS "http://${HOST}:${PORT}/health" >/dev/null 2>&1; then break; fi
	sleep 0.5
done
echo "== health: $(curl -fsS "http://${HOST}:${PORT}/health" || echo 'NOT RESPONDING — journalctl --user -u meeting-composer-server')"
