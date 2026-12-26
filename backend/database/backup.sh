#!/bin/sh
# Runs inside the "backup" container (docker-compose.yml). From the host use ./backup.sh and ./restore.sh.
#   loop            one backup a night, caught up later in the day if the machine was off
#   save NAME       back up now, then prove it by restoring it into a scratch database
#   restore FILE    swap a backup in; the database it replaces is renamed and kept
set -eu
umask 077
export PGHOST PGPORT PGUSER PGPASSWORD PGOPTIONS="-c client_min_messages=warning"
DB="$POSTGRES_DB"
DIR=/backups
sql() { psql -v ON_ERROR_STOP=1 -qAtX -d "$1" -c "$2"; }

case "${1:-}" in
  loop)
    trap 'exit 0' TERM INT
    wait_for() { sleep "$1" & wait $!; }
    wait_for 60 # on a first start, let the backend create its tables
    while :; do
      file="examlab-$(date +%F)-nightly"
      if [ "$(date +%H)" -ge "$BACKUP_HOUR" ] && [ ! -e "$DIR/$file.dump" ]; then
        # Its own process, so a failure is logged and tried again instead of stopping the loop.
        sh "$0" save "$file" || echo "BACKUP FAILED, trying again in 10 minutes"
      fi
      wait_for 600
    done
    ;;

  save)
    out="$DIR/$2.dump"
    check="${DB}_backup_check"
    # A first deploy that stopped halfway leaves an empty database, and must not block the next deploy.
    if [ -z "$(sql "$DB" "SELECT to_regclass('app_settings')")" ]; then
      echo "NOT BACKED UP: the database has no app tables yet, so there is nothing to save."
      exit 0
    fi
    trap 'rm -f "$out.part"; sql postgres "DROP DATABASE IF EXISTS \"$check\"" || true' EXIT
    pg_dump -Fc -d "$DB" -f "$out.part"
    sql postgres "DROP DATABASE IF EXISTS \"$check\""
    sql postgres "CREATE DATABASE \"$check\" TEMPLATE template0"
    pg_restore --exit-on-error --no-owner -d "$check" "$out.part"
    [ "$(sql "$check" 'SELECT count(*) FROM app_settings')" -ge 0 ]
    # Owned like the folder, so whoever set it up can copy the files elsewhere.
    chown "$(stat -c %u:%g "$DIR")" "$out.part" || true
    mv "$out.part" "$out"
    echo "Backed up and test-restored: $2.dump ($(du -h "$out" | cut -f1))"
    sql "$DB" "INSERT INTO last_backup (id, at) VALUES (1, now()) ON CONFLICT (id) DO UPDATE SET at = now()" ||
      echo "The backup is fine, but the Fees page won't show it until the app is updated."
    # Only after a good backup, so a run of failures never eats the old ones.
    find "$DIR" -name 'examlab-*.dump' -mtime "+$BACKUP_KEEP_DAYS" -delete
    ;;

  restore)
    file="$DIR/$(basename "$2")"
    [ -f "$file" ] || { echo "No such backup: $2" >&2; exit 1; }
    new="${DB}_restoring"
    old="${DB}_replaced_$(date +%Y%m%d_%H%M%S)"
    sql postgres "DROP DATABASE IF EXISTS \"$new\""
    sql postgres "CREATE DATABASE \"$new\" TEMPLATE template0"
    # The live database isn't touched until the whole backup has loaded.
    pg_restore --exit-on-error --no-owner -d "$new" "$file"
    # Messages that were waiting when the backup was made have since gone out, or are out of date.
    psql -v ON_ERROR_STOP=1 -qX -d "$new" <<'SQL'
DO $$ BEGIN
  IF to_regclass('wa_messages') IS NOT NULL THEN
    UPDATE wa_messages SET status = 'cancelled', error = 'Was waiting when this backup was made.', done_at = NOW() WHERE status = 'queued';
  END IF;
END $$;
SQL
    sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB'" >/dev/null
    psql -v ON_ERROR_STOP=1 -qX -d postgres <<SQL
BEGIN;
ALTER DATABASE "$DB" RENAME TO "$old";
ALTER DATABASE "$new" RENAME TO "$DB";
COMMIT;
SQL
    echo "Restored $(basename "$file"). The database it replaced is kept as $old."
    ;;

  *) echo "Usage: backup.sh loop | save NAME | restore FILE" >&2; exit 2 ;;
esac
