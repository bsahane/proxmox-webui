#!/bin/bash

echo "Opening PostgreSQL shell..."
echo "Type '\q' to exit"
echo ""
docker compose exec postgres psql -U proxmox -d proxmox_web

