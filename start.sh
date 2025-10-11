#!/bin/bash

echo "Starting all services..."
docker compose up -d
echo "✓ All services started"
echo ""
echo "Run './logs.sh' to view logs"
echo "Run './status.sh' to check status"

