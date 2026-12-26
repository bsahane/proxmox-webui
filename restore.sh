#!/bin/bash
# Put a backup back:  ./restore.sh FILE     List them:  ./restore.sh
set -e
cd "$(dirname "$0")"

if [ -z "$1" ]; then
    echo "Backups, newest last:"
    docker compose run --rm -T --entrypoint sh backup -c 'cd /backups && { ls -1tr | grep "\.dump$" || echo "  none yet"; }'
    echo ""
    echo "To restore one: ./restore.sh FILE"
    exit 0
fi

echo "This puts the app back to how it was in $1."
echo "Everything entered since then, fees included, leaves the app. The current database is kept under another name."
echo "WhatsApp messages that were still waiting in the backup are cancelled, not sent."
echo "Lab machines on Proxmox don't change."
read -p "Type RESTORE to continue: " -r
[ "$REPLY" = "RESTORE" ] || { echo "Cancelled"; exit 0; }

# The app comes back up whether or not the restore worked.
trap 'docker compose start backend' EXIT
docker compose stop backend
docker compose run --rm -T backup restore "$1"
