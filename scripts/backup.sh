#!/bin/sh
# Online SQLite backup of taskboard.db into backups/taskboard-YYYYmmdd-HHMMSS.db.gz.
# Uses the sqlite3 CLI when available, otherwise runs the server's own backup command inside
# the container (node /app/backup.mjs). Optionally copies the newest file to $BACKUP_REMOTE.
# Env: DATA_DIR, BACKUP_DIR, BACKUP_KEEP (default 30), BACKUP_REMOTE,
#      TASKBOARD_CONTAINER (overrides `docker compose exec taskboard`), COMPOSE_FILE.
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DATA_DIR=${DATA_DIR:-"$ROOT_DIR/data"}
BACKUP_DIR=${BACKUP_DIR:-"$ROOT_DIR/backups"}
KEEP=${BACKUP_KEEP:-30}
CONTAINER=${TASKBOARD_CONTAINER:-}
COMPOSE_FILE=${COMPOSE_FILE:-"$ROOT_DIR/compose.yaml"}

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "error: $*"; exit 1; }

umask 077

case "$KEEP" in
  ''|*[!0-9]*) die "BACKUP_KEEP must be a positive integer" ;;
esac
[ "$KEEP" -ge 1 ] || die "BACKUP_KEEP must be at least 1"

mkdir -p "$BACKUP_DIR"
STAMP=$(date -u +%Y%m%d-%H%M%S)
OUT="$BACKUP_DIR/taskboard-$STAMP.db.gz"
TMP_DB="$BACKUP_DIR/.taskboard-$STAMP.$$.db"
TMP_GZ="$OUT.tmp-$$"
HOST_TMP="$DATA_DIR/.taskboard-backup-$$.db"
DB_HOST="$DATA_DIR/taskboard.db"

cleanup() {
  rm -f "$TMP_DB" "$TMP_GZ" "$HOST_TMP"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [ -f "$DB_HOST" ] && command -v sqlite3 >/dev/null 2>&1; then
  log "backing up with sqlite3 CLI: $DB_HOST"
  SQL_PATH=$(printf "%s" "$TMP_DB" | sed "s/'/''/g")
  printf ".timeout 5000\n.backup '%s'\n" "$SQL_PATH" | sqlite3 "$DB_HOST" >/dev/null
elif command -v docker >/dev/null 2>&1; then
  log "backing up with the server runtime in the container"
  if [ -n "$CONTAINER" ]; then
    docker exec "$CONTAINER" node /app/backup.mjs "/data/.taskboard-backup-$$.db" >/dev/null
  else
    docker compose -f "$COMPOSE_FILE" exec -T taskboard \
      node /app/backup.mjs "/data/.taskboard-backup-$$.db" >/dev/null
  fi
  [ -f "$HOST_TMP" ] || die "container backup did not appear at $HOST_TMP (is DATA_DIR the host side of /data?)"
  mv "$HOST_TMP" "$TMP_DB"
else
  die "no sqlite3 CLI and no docker available to back up $DB_HOST"
fi

[ -s "$TMP_DB" ] || die "backup produced an empty database"

gzip -9 -c "$TMP_DB" > "$TMP_GZ"
chmod 600 "$TMP_GZ"
# Flush the file to disk before it appears under its real name (GNU sync accepts a file; fall back
# to a system sync where it does not).
sync "$TMP_GZ" 2>/dev/null || sync 2>/dev/null || true
mv "$TMP_GZ" "$OUT"
log "wrote $OUT"

# Keep the newest BACKUP_KEEP real files (names sort chronologically; exact
# taskboard-YYYYmmdd-HHMMSS pattern only, so unrelated files are never deleted). Future-stamped
# files (clock skew) are never deleted and never count against KEEP.
LC_ALL=C
NOW_STAMP=$(date -u +%Y%m%d-%H%M%S)
NOW_NUM=${NOW_STAMP%%-*}${NOW_STAMP#*-}
set --
for candidate in "$BACKUP_DIR"/taskboard-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9].db.gz; do
  [ -e "$candidate" ] || continue
  name=${candidate##*/}
  stamp=${name#taskboard-}
  stamp=${stamp%.db.gz}
  stamp_num=${stamp%%-*}${stamp#*-}
  if [ "$stamp_num" -gt "$NOW_NUM" ]; then
    log "warning: skipping future-dated backup during retention: $candidate"
    continue
  fi
  set -- "$@" "$candidate"
done
COUNT=$#
while [ "$COUNT" -gt "$KEEP" ]; do
  old=$1
  shift
  if [ "$old" != "$OUT" ]; then
    rm -f "$old"
  fi
  COUNT=$((COUNT - 1))
done

if [ -n "${BACKUP_REMOTE:-}" ]; then
  log "uploading $OUT to $BACKUP_REMOTE"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a "$OUT" "$BACKUP_REMOTE"
  elif command -v scp >/dev/null 2>&1; then
    scp -q "$OUT" "$BACKUP_REMOTE"
  else
    die "BACKUP_REMOTE is set but neither rsync nor scp is installed"
  fi
fi
