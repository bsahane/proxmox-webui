#!/bin/bash

echo "Service Status:"
echo "==============="
docker compose ps
echo ""
echo "Health Checks:"
echo "=============="

# Check each service
echo -n "Database: "
if docker compose exec -T postgres pg_isready -U proxmox > /dev/null 2>&1; then
    echo "✓ Healthy"
else
    echo "✗ Unhealthy"
fi

echo -n "Backend:  "
if curl -sf http://localhost:3000/health > /dev/null 2>&1; then
    echo "✓ Healthy"
else
    echo "✗ Unhealthy"
fi

echo -n "Backup:   "
if docker compose exec -T backup sh -c "find /backups -name 'examlab-*.dump' -mmin -2160 | grep -q ." > /dev/null 2>&1; then
    echo "✓ Newest is under 36 hours old"
else
    echo "✗ None in the last 36 hours (see ./logs.sh backup)"
fi

echo -n "Nginx:    "
if curl -skf https://localhost/health > /dev/null 2>&1; then
    echo "✓ Healthy"
else
    echo "✗ Unhealthy"
fi

