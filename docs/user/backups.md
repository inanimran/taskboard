# Backup and restore

taskboard makes a backup every day in `data/backups` and keeps the last 30. If the machine was off, it catches up after
the next start. `BACKUP_INTERVAL_HOURS` and `BACKUP_KEEP` in `.env` change that.

These backups are on the same disk as your tasks. **Copy the folder to another machine now and then.** Backups contain
all your tasks and are not encrypted.

## Scripts

To make an extra backup or to restore one, get the two scripts. Run this in the folder with `compose.yaml`:

```bash
mkdir -p scripts
for file in backup.sh restore.sh; do
  curl -fsSL -o scripts/$file https://raw.githubusercontent.com/inanimran/taskboard/main/scripts/$file
done
chmod +x scripts/*.sh
```

```bash
./scripts/backup.sh                                          # into ./backups
BACKUP_REMOTE=user@other-machine:backups/ ./scripts/backup.sh   # and a copy on another machine
./scripts/restore.sh data/backups/<file>.db.gz
```

Restoring checks the backup first and stops taskboard while it swaps the database. The database you had stays next to
it as `taskboard.db.pre-restore-...`.

## Power cuts

A change is on disk before taskboard confirms it, so a power cut does not damage the database or lose confirmed
changes. taskboard checks the database at every start. If it finds damage, it changes nothing, and the log names the
newest backup and the command to restore it.
