#!/bin/bash

# View logs for all services or specific service
if [ -z "$1" ]; then
    echo "Following logs for all services (Ctrl+C to stop)..."
    docker compose logs -f
else
    echo "Following logs for $1 (Ctrl+C to stop)..."
    docker compose logs -f "$1"
fi

