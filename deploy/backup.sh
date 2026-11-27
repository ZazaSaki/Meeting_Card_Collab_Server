#!/usr/bin/env bash
# Consistent online backup of the sync server: SQLite .backup (safe while running, WAL) plus a tar of
# the data dir (markdown mirror + jwt-secret). Keeps 14 days. Restore: see deploy/DEPLOY.md.
set -euo pipefail
umask 077
DATA_DIR="${DATA_DIR:-$HOME/meeting-composer-data}"
DATA_DIR="${DATA_DIR/#\~/$HOME}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
DEST="${BACKUP_DIR:-$DATA_DIR/backups}"
DEST="${DEST/#\~/$HOME}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DEST"
DB="$DATA_DIR/meeting-composer.sqlite"
if [[ ! -f "$DB" ]]; then echo "no database at $DB" >&2; exit 1; fi

TMP="$(mktemp -d "$DEST/.tmp-XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
sqlite3 "$DB" ".backup '$TMP/meeting-composer.sqlite'"
sqlite3 "$TMP/meeting-composer.sqlite" "PRAGMA integrity_check;" | grep -qx ok
tar -C "$DATA_DIR" --exclude=./backups --exclude='./meeting-composer.sqlite*' -cf "$TMP/data.tar" .
tar -C "$TMP" -czf "$DEST/meeting-composer-$STAMP.tar.gz" meeting-composer.sqlite data.tar
find "$DEST" -maxdepth 1 -name 'meeting-composer-*.tar.gz' -mtime +"$KEEP_DAYS" -delete
echo "backup written: $DEST/meeting-composer-$STAMP.tar.gz ($(du -h "$DEST/meeting-composer-$STAMP.tar.gz" | cut -f1))"
