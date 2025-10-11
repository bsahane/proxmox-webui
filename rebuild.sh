#!/bin/bash

echo "Rebuilding all services from scratch..."
echo ""
echo "This will:"
echo "  1. Stop all containers"
echo "  2. Remove old images"
echo "  3. Build new images without cache"
echo "  4. Start all services"
echo ""
read -p "Continue? (y/N) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Cancelled"
    exit 0
fi

./stop.sh
docker compose build --no-cache
./deploy.sh

