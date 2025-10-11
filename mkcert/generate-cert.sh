#!/bin/bash
set -e

# Generate certificates using containerized mkcert

DOMAIN="${DOMAIN_NAME:-localhost}"
ADDITIONAL="${ADDITIONAL_DOMAINS:-}"

echo "========================================="
echo "Containerized mkcert Certificate Generation"
echo "========================================="
echo ""

# Check if CA exists
if [ ! -f "/root/.local/share/mkcert/rootCA.pem" ]; then
    echo "Error: mkcert CA not found!"
    echo "Please run './scripts/setup-mkcert-ca.sh' first"
    exit 1
fi

echo "Using CA: $(mkcert -CAROOT)"
echo ""

# Build domains list
DOMAINS="$DOMAIN"
if [ -n "$ADDITIONAL" ]; then
    DOMAINS="$DOMAINS $ADDITIONAL"
fi

echo "Generating certificate for:"
for d in $DOMAINS; do
    echo "  - $d"
done
echo ""

# Generate certificate
mkcert -cert-file /certs/fullchain.pem -key-file /certs/privkey.pem $DOMAINS

echo ""
echo "✓ Certificate generated successfully!"
echo ""
echo "Certificate details:"
openssl x509 -in /certs/fullchain.pem -noout -subject -issuer -dates
echo ""
echo "Files created:"
echo "  Certificate: /certs/fullchain.pem"
echo "  Private Key: /certs/privkey.pem"
echo ""
echo "✓ Certificates are ready to use!"

