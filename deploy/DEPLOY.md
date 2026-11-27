# Deploying the sync server

The reference setup runs on a Linux machine as a systemd **user** service and needs no sudo. Below, `<HOST>` is the address in `HOST=` of the env file: `127.0.0.1` behind a TLS proxy, or the machine's private VPN address (for example its Tailscale IP from `tailscale ip -4`).

| What | Where |
|---|---|
| App (build copy + production `node_modules`) | `~/.local/share/meeting-composer-server` |
| Config (mode 600) | `~/.config/meeting-composer-server/env` |
| Data: SQLite, markdown mirror, `jwt-secret` | `~/meeting-composer-data` (mode 700) |
| Backups (nightly, 14 days) | `~/meeting-composer-data/backups/meeting-composer-YYYYmmdd-HHMMSS.tar.gz` |
| Units | `~/.config/systemd/user/meeting-composer-server.service`, `meeting-composer-backup.{service,timer}` |
| Address | `http://<HOST>:8787`: only the address set in `HOST=` |

## Install / update

```bash
cd /path/to/Meeting_Card_Collab_Server
git pull                          # or check out the branch you want to deploy
deploy/install.sh                 # build, copy to ~/.local/share/..., npm ci --omit=dev, restart
```

`install.sh` is safe to run again. It never overwrites the env file or the data. Node 20 is taken from `PATH`, or you can pass `NODE_BIN=/path/to/node`. The service keeps running from the installed copy, so checking out another branch in the repo doesn't break it.

The first time, the script creates the env file from `.env.example`. That file includes a random **`SETUP_CODE`**: enter it in the plugin's *Invite code* field when you create the very first (admin) account. Everyone else joins with an invite code from a workspace owner.

## Everyday commands

```bash
systemctl --user status meeting-composer-server
journalctl --user -u meeting-composer-server -f        # logs
systemctl --user restart meeting-composer-server
curl http://<HOST>:8787/health
systemctl --user list-timers meeting-composer-backup.timer
systemctl --user start meeting-composer-backup.service  # backup now
```

To keep it running after a reboot without anyone logged in, enable lingering (`loginctl enable-linger $USER`, check with `loginctl show-user $USER -p Linger`). If `HOST` is a VPN address, the service retries every 5 s at boot until that interface has its IP.

## Backups and restore

`deploy/backup.sh` makes an online `sqlite3 .backup` and checks the copy with `PRAGMA integrity_check`. It also tars the rest of the data dir (the mirror and `jwt-secret`), and deletes archives older than 14 days (`BACKUP_KEEP_DAYS`). Backups stay on the same disk, so copy them elsewhere from time to time (NAS, Nextcloud, USB).

Restore (this replaces the current data):

```bash
systemctl --user stop meeting-composer-server
mv ~/meeting-composer-data ~/meeting-composer-data.old
mkdir -m 700 ~/meeting-composer-data && cd ~/meeting-composer-data
tar -xzf ~/meeting-composer-data.old/backups/meeting-composer-YYYYmmdd-HHMMSS.tar.gz
tar -xf data.tar && rm data.tar
mkdir -p backups && cp ~/meeting-composer-data.old/backups/* backups/
systemctl --user start meeting-composer-server
```

The markdown mirror is rebuilt from the database at start-up. If it ever comes to that, the notes are plain files under `workspaces/<id>/files/`.

## Docker (later)

Docker needs your user in the `docker` group. After `sudo usermod -aG docker $USER` and a re-login:

```bash
systemctl --user disable --now meeting-composer-server
docker compose up -d --build
```

The container uses the same `~/meeting-composer-data`. It publishes only on `<HOST>:8787`, with a read-only root filesystem and all capabilities dropped.

## Going public (needs your decision)

Inside the tailnet, traffic is already encrypted by WireGuard. **Before exposing the server outside the tailnet, TLS is required**. The server prints a warning if it listens on a non-tailnet address without an `https://` `PUBLIC_URL`. There are two options:

1. **Tailscale Funnel.** Set `HOST=127.0.0.1`, then run `tailscale serve --bg --https=443 http://127.0.0.1:8787` and `tailscale funnel --bg 443`. You get `https://<machine>.<tailnet>.ts.net` with automatic TLS. There's no router change, but Funnel needs to be enabled in the tailnet admin console.
2. **Caddy on a domain.** Set `HOST=127.0.0.1`, and put Caddy (with an automatic Let's Encrypt certificate) in front, using `reverse_proxy 127.0.0.1:8787`. This needs a domain, ports 80/443 forwarded on the router, and sudo to install Caddy.

Either way, set `PUBLIC_URL=https://…` and use `https://…` as the server URL in the plugin. The server trusts `X-Forwarded-For` only from loopback, so the REST rate limits still see the real client IP. The WebSocket limit counts per socket address, so behind a proxy it becomes one shared limit (120 a minute).

## Hardening in place

- Passwords use argon2id. Access JWTs last 15 minutes. Refresh tokens rotate, and only their hashes are stored.
- Auth routes allow 20 requests a minute per IP. An account locks for 15 minutes after 5 failed logins. WebSocket upgrades allow 120 a minute per IP.
- JSON bodies are capped at 64 kB, WebSocket messages at 8 MB, and mirrored documents at 5 MB.
- CORS is off unless `CORS_ORIGINS` is set. The responses carry a CSP and the `nosniff`, `DENY` frame and `no-referrer` headers.
- Viewers get read-only collaboration connections, and membership is checked for every document.
- The unit sets `UMask=0077`, `NoNewPrivileges`, and a memory cap (512 MB high, 768 MB max).
- Logs go to journald. `/health` is for monitoring.
