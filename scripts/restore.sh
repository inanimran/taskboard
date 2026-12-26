#!/bin/sh
# Restore a gzipped SQLite backup into DATA_DIR/taskboard.db.
# Verifies PRAGMA integrity_check and the taskboard tables first, stops the container, keeps the
# previous database as taskboard.db.pre-restore-YYYYmmdd-HHMMSS, swaps the verified file in, then
# starts the container again.
# Env: DATA_DIR, TASKBOARD_CONTAINER (overrides `docker compose ... taskboard`), COMPOSE_FILE.
set -eu
umask 077

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DATA_DIR=${DATA_DIR:-"$ROOT_DIR/data"}
CONTAINER=${TASKBOARD_CONTAINER:-}
COMPOSE_FILE=${COMPOSE_FILE:-"$ROOT_DIR/compose.yaml"}
DB="$DATA_DIR/taskboard.db"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "error: $*"; exit 1; }

[ $# -eq 1 ] || { echo "Usage: $0 <backup.db.gz>" >&2; exit 1; }
BACKUP=$1
[ -f "$BACKUP" ] || die "backup not found: $BACKUP"
command -v gzip >/dev/null 2>&1 || die "gzip is required"

mkdir -p "$DATA_DIR"
DATA_ABS=$(CDPATH= cd -- "$DATA_DIR" && pwd)
TMP_NAME=".restore-$$.db"
TMP="$DATA_DIR/$TMP_NAME"
PRE_RESTORE=""
SERVICE_STOPPED=0
RESTART_DONE=0
OLD_DB_MOVED=0
OLD_WAL_MOVED=0
OLD_SHM_MOVED=0
NEW_DB_IN_PLACE=0

start_service() {
  if [ -n "$CONTAINER" ]; then
    docker start "$CONTAINER" >/dev/null
  else
    docker compose -f "$COMPOSE_FILE" start taskboard >/dev/null
  fi
}

cleanup_files() { rm -f "$TMP" "$TMP-wal" "$TMP-shm"; }

put_old_files_back() {
  if [ "$OLD_DB_MOVED" = 1 ] && [ -e "$PRE_RESTORE" ]; then
    if mv -f "$PRE_RESTORE" "$DB"; then
      OLD_DB_MOVED=0
      log "put previous database back at $DB"
    else
      log "error: could not put previous database back from $PRE_RESTORE to $DB"
    fi
  fi
  if [ "$OLD_WAL_MOVED" = 1 ] && [ -e "$PRE_RESTORE-wal" ]; then
    if mv -f "$PRE_RESTORE-wal" "$DB-wal"; then
      OLD_WAL_MOVED=0
      log "put previous database -wal back at $DB-wal"
    else
      log "error: could not put previous database -wal back from $PRE_RESTORE-wal to $DB-wal"
    fi
  fi
  if [ "$OLD_SHM_MOVED" = 1 ] && [ -e "$PRE_RESTORE-shm" ]; then
    if mv -f "$PRE_RESTORE-shm" "$DB-shm"; then
      OLD_SHM_MOVED=0
      log "put previous database -shm back at $DB-shm"
    else
      log "error: could not put previous database -shm back from $PRE_RESTORE-shm to $DB-shm"
    fi
  fi
}

on_exit() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  if [ "$SERVICE_STOPPED" = 1 ] && [ "$RESTART_DONE" = 0 ]; then
    RESTART_DONE=1
    if [ "$NEW_DB_IN_PLACE" = 0 ]; then
      if [ "$OLD_DB_MOVED" = 1 ] || [ "$OLD_WAL_MOVED" = 1 ] || [ "$OLD_SHM_MOVED" = 1 ]; then
        log "restore failed before the restored database was in place; putting the previous database files back"
        put_old_files_back
      else
        log "restore failed before the restored database was in place; the previous database is unchanged"
      fi
    else
      log "restore failed after the restored database was in place; keeping the restored database"
    fi
    log "starting taskboard again because this restore stopped it"
    if start_service; then
      log "taskboard started again"
    else
      log "error: could not start taskboard automatically; start it manually"
    fi
  fi
  cleanup_files
  return "$status"
}
trap on_exit EXIT
trap 'exit 1' HUP INT TERM

log "unpacking $BACKUP"
gzip -dc "$BACKUP" > "$TMP" || die "could not decompress $BACKUP"
[ -s "$TMP" ] || die "backup is empty: $BACKUP"

# Main tables from packages/database/src/schema.ts.
SCHEMA_TABLES="boards board_stages labels tasks task_labels task_comments task_activity task_batches retired_board_keys settings users sessions api_tokens"

if command -v sqlite3 >/dev/null 2>&1; then
  CHECK=$(sqlite3 "$TMP" "PRAGMA integrity_check;" 2>&1) || die "integrity_check failed: $CHECK"
  [ "$CHECK" = "ok" ] || die "integrity_check returned: $CHECK"
  log "integrity_check ok"
  MISSING=""
  for TABLE in $SCHEMA_TABLES; do
    FOUND=$(sqlite3 "$TMP" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='$TABLE';" 2>&1) \
      || die "could not check table $TABLE: $FOUND"
    [ "$FOUND" = "1" ] || MISSING="$MISSING $TABLE"
  done
  [ -z "$MISSING" ] || die "not a taskboard database: missing tables:$MISSING"
  log "taskboard tables ok"
else
  # Use better-sqlite3 from the image to check the staged file at /data/$TMP_NAME.
  # The staged copy is disposable, so open it read-write: SQLite needs to create -wal/-shm beside a
  # WAL-mode database and cannot open one on a read-only mount. The backup archive is never touched.
  JS="const Database=require('/app/node_modules/better-sqlite3');const db=new Database(process.argv[1]);const r=db.pragma('integrity_check',{simple:true});if(r!=='ok'){db.close();console.log(r);process.exit(1);}const tables=['boards','board_stages','labels','tasks','task_labels','task_comments','task_activity','task_batches','retired_board_keys','settings','users','sessions','api_tokens'];const have=new Set(db.prepare('select name from sqlite_master where type = ?').all('table').map((row)=>row.name));const missing=tables.filter((name)=>!have.has(name));db.close();if(missing.length){console.log('not a taskboard database: missing tables: '+missing.join(', '));process.exit(2);}console.log('ok');"
  if [ -n "$CONTAINER" ]; then
    RUNNING=$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)
    if [ "$RUNNING" = "true" ]; then
      CHECK=$(docker exec "$CONTAINER" node -e "$JS" "/data/$TMP_NAME") \
        || die "backup check failed: $CHECK"
    else
      IMAGE=$(docker inspect -f '{{.Config.Image}}' "$CONTAINER" 2>/dev/null || true)
      [ -n "$IMAGE" ] || die "container $CONTAINER is not running and its image could not be determined"
      CHECK=$(docker run --rm --entrypoint node -v "$DATA_ABS:/data:rw" "$IMAGE" \
        -e "$JS" "/data/$TMP_NAME") || die "backup check failed: $CHECK"
    fi
  else
    CHECK=$(docker compose -f "$COMPOSE_FILE" run --rm --no-deps -T taskboard \
      node -e "$JS" "/data/$TMP_NAME") || die "backup check failed: $CHECK"
  fi
  [ "$CHECK" = "ok" ] || die "backup check returned: $CHECK"
  log "integrity_check and taskboard tables ok"
fi

STAMP=$(date -u +%Y%m%d-%H%M%S)
PRE_RESTORE="$DB.pre-restore-$STAMP"
for existing in "$PRE_RESTORE" "$PRE_RESTORE-wal" "$PRE_RESTORE-shm"; do
  [ ! -e "$existing" ] || die "pre-restore copy already exists: $existing"
done

log "stopping taskboard"
if [ -n "$CONTAINER" ]; then
  docker stop "$CONTAINER" >/dev/null
else
  docker compose -f "$COMPOSE_FILE" stop taskboard >/dev/null
fi
SERVICE_STOPPED=1

for suffix in -wal -shm; do
  if [ -f "$DB$suffix" ]; then
    mv "$DB$suffix" "$PRE_RESTORE$suffix"
    chmod 600 "$PRE_RESTORE$suffix" 2>/dev/null || true
    case "$suffix" in
      -wal) OLD_WAL_MOVED=1 ;;
      -shm) OLD_SHM_MOVED=1 ;;
    esac
  fi
done
if [ -f "$DB" ]; then
  if ! chown --reference="$DB" "$TMP" 2>/dev/null; then
    log "warning: could not match owner of $DB on $TMP; run with sudo/root if the container cannot read it"
  fi
  chmod 600 "$TMP" 2>/dev/null || true
  mv "$DB" "$PRE_RESTORE"
  chmod 600 "$PRE_RESTORE" 2>/dev/null || true
  OLD_DB_MOVED=1
else
  if ! chown 1000:1000 "$TMP" 2>/dev/null; then
    log "warning: could not chown $TMP to 1000:1000; run with sudo/root if the container cannot read it"
  fi
  chmod 600 "$TMP" 2>/dev/null || true
fi
sync "$TMP" 2>/dev/null || sync 2>/dev/null || true
mv "$TMP" "$DB"
sync "$DB" 2>/dev/null || sync 2>/dev/null || true
sync "$DATA_DIR" 2>/dev/null || true
NEW_DB_IN_PLACE=1
log "restored database (previous file kept as $PRE_RESTORE)"

log "starting taskboard"
if start_service; then
  SERVICE_STOPPED=0
else
  die "could not start taskboard"
fi
log "done"
