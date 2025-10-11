#!/bin/bash
set -e

echo "Nginx custom entrypoint starting..."

# Check if SSL certificates exist
if [ ! -f "/etc/nginx/ssl/privkey.pem" ] || [ ! -f "/etc/nginx/ssl/fullchain.pem" ]; then
    echo "ERROR: SSL certificates not found in /etc/nginx/ssl/"
    echo "Please run the certbot service first to generate certificates."
    echo ""
    echo "Run: docker compose --profile setup run certbot"
    exit 1
fi

echo "SSL certificates found. Proceeding with nginx startup..."

# Verify certificates
openssl x509 -in /etc/nginx/ssl/fullchain.pem -noout -text > /dev/null 2>&1
if [ $? -ne 0 ]; then
    echo "ERROR: Invalid SSL certificate"
    exit 1
fi

echo "SSL certificate validation passed."

# Set default values if not provided
export PROXMOX_HOST=${PROXMOX_HOST:-localhost}
export PROXMOX_PORT=${PROXMOX_PORT:-8006}
export BACKEND_HOST=${BACKEND_HOST:-backend}
export BACKEND_PORT=${BACKEND_PORT:-3000}

echo "Configuration:"
echo "  Proxmox: ${PROXMOX_HOST}:${PROXMOX_PORT}"
echo "  Backend: ${BACKEND_HOST}:${BACKEND_PORT}"

# Test nginx configuration
nginx -t

echo "Nginx configuration test passed. Starting nginx..."

